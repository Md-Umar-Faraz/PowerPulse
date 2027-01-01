"""FastAPI dependency injection helpers for auth, ML registry, rate limiting, and CSRF."""

import uuid
from urllib.parse import urlsplit

from fastapi import Depends, Request, Response
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.orm import Session

from app.core.config import Settings, get_settings
from app.core.exceptions import (
    AuthenticationError,
    AuthorizationError,
    CsrfError,
    ModelArtifactError,
)
from app.core.rate_limit import (
    SlidingWindowRateLimiter,
    apply_rate_limit_headers,
    compute_login_account_bucket_key,
    get_trusted_client_ip,
)
from app.core.security import decode_access_token
from app.db.models import User
from app.db.session import get_db
from app.ml.model_registry import ModelRegistry
from app.schemas.auth import UserLoginRequest
from app.services.forecast_control import ForecastCoordinator


bearer_scheme = HTTPBearer(auto_error=False)


def get_app_settings(request: Request) -> Settings:
    """Retrieve application settings from app.state or fallback to get_settings()."""
    return getattr(request.app.state, "settings", None) or get_settings()


def get_model_registry(request: Request) -> ModelRegistry:
    """Retrieve the initialized ModelRegistry from application state."""
    registry = getattr(request.app.state, "model_registry", None)
    if registry is None:
        raise ModelArtifactError("ML model registry is not initialized.")
    return registry


def get_rate_limiter(request: Request) -> SlidingWindowRateLimiter:
    """Retrieve the application SlidingWindowRateLimiter."""
    limiter = getattr(request.app.state, "rate_limiter", None)
    if limiter is None:
        limiter = SlidingWindowRateLimiter()
        request.app.state.rate_limiter = limiter
    return limiter


def get_forecast_coordinator(request: Request) -> ForecastCoordinator:
    """Retrieve the application ForecastCoordinator."""
    coordinator = getattr(request.app.state, "forecast_coordinator", None)
    if coordinator is None:
        coordinator = ForecastCoordinator()
        request.app.state.forecast_coordinator = coordinator
    return coordinator


def get_current_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
) -> User:
    """Authenticate the current user from a Bearer JWT access token."""
    if credentials is None or credentials.scheme.lower() != "bearer":
        raise AuthenticationError("Authentication credentials were not provided.")

    payload = decode_access_token(credentials.credentials, settings)
    try:
        user_id = uuid.UUID(str(payload["sub"]))
    except ValueError as exc:
        raise AuthenticationError("Invalid access token subject.", code="invalid_token") from exc

    user = db.get(User, user_id)
    if user is None:
        raise AuthenticationError("User account not found.", code="invalid_token")
    if not user.is_active:
        raise AuthenticationError("User account is inactive.", code="account_inactive")
    return user


def require_admin(current_user: User = Depends(get_current_user)) -> User:
    """Require the authenticated user to hold the 'admin' role."""
    if current_user.role != "admin":
        raise AuthorizationError("Administrator privileges are required for this action.")
    return current_user


def _normalize_origin(raw: str, *, allow_path: bool = False) -> str | None:
    """Canonicalize an origin (scheme + lowercased host + optional port)."""
    cleaned = raw.strip()
    if not cleaned:
        return None
    try:
        parsed = urlsplit(cleaned)
        port = parsed.port
    except ValueError:
        return None

    scheme = parsed.scheme.lower()
    if scheme not in {"http", "https"} or not parsed.hostname:
        return None
    if parsed.username is not None or parsed.password is not None:
        return None
    if not allow_path and (
        parsed.path not in {"", "/"} or parsed.query or parsed.fragment or "?" in cleaned or "#" in cleaned
    ):
        return None

    host = parsed.hostname.lower()
    if ":" in host:
        host = f"[{host}]"
    port_part = f":{port}" if port is not None else ""
    return f"{scheme}://{host}{port_part}"


def verify_csrf_origin(
    request: Request,
    settings: Settings = Depends(get_app_settings),
) -> None:
    """Validate normalized Origin / Referer for cookie-authenticated auth requests."""
    raw_allowed = settings.CSRF_TRUSTED_ORIGINS or settings.CORS_ORIGINS
    normalized_allowed = {
        norm for raw in raw_allowed if (norm := _normalize_origin(raw, allow_path=False)) is not None
    }

    origin = request.headers.get("origin")
    referer = request.headers.get("referer")

    candidate_origin: str | None = None
    if origin is not None:
        candidate_origin = _normalize_origin(origin, allow_path=False)
        if candidate_origin is None:
            raise CsrfError("Malformed or empty Origin header rejected.")
    elif referer is not None:
        candidate_origin = _normalize_origin(referer, allow_path=True)
        if candidate_origin is None:
            raise CsrfError("Malformed Referer header rejected.")

    if candidate_origin is None:
        if settings.ENVIRONMENT == "production":
            raise CsrfError("Origin or Referer header is required for this request.")
        return

    if candidate_origin not in normalized_allowed:
        raise CsrfError("Cross-origin cookie request rejected.")


def _enforce_ip_rate_limit(
    *,
    scope: str,
    max_requests: int,
    window_seconds: int,
    request: Request,
    response: Response,
    settings: Settings,
    limiter: SlidingWindowRateLimiter,
) -> None:
    if not settings.RATE_LIMIT_ENABLED:
        return
    client_ip = get_trusted_client_ip(request, settings)
    remaining, reset_sec = limiter.check_and_record(
        scope=scope,
        key=client_ip,
        max_requests=max_requests,
        window_seconds=window_seconds,
    )
    apply_rate_limit_headers(
        response,
        limit=max_requests,
        remaining=remaining,
        reset_seconds=reset_sec,
        request=request,
    )


def rate_limit_register(
    request: Request,
    response: Response,
    settings: Settings = Depends(get_app_settings),
    limiter: SlidingWindowRateLimiter = Depends(get_rate_limiter),
) -> None:
    _enforce_ip_rate_limit(
        scope="auth_register",
        max_requests=settings.RATE_LIMIT_REGISTER_MAX,
        window_seconds=settings.RATE_LIMIT_AUTH_WINDOW_SECONDS,
        request=request,
        response=response,
        settings=settings,
        limiter=limiter,
    )


def rate_limit_login(
    request: Request,
    response: Response,
    settings: Settings = Depends(get_app_settings),
    limiter: SlidingWindowRateLimiter = Depends(get_rate_limiter),
) -> None:
    _enforce_ip_rate_limit(
        scope="auth_login",
        max_requests=settings.RATE_LIMIT_LOGIN_MAX,
        window_seconds=settings.RATE_LIMIT_AUTH_WINDOW_SECONDS,
        request=request,
        response=response,
        settings=settings,
        limiter=limiter,
    )


def rate_limit_login_account(
    payload: UserLoginRequest,
    request: Request,
    response: Response,
    settings: Settings = Depends(get_app_settings),
    limiter: SlidingWindowRateLimiter = Depends(get_rate_limiter),
) -> None:
    """Enforce per-account login throttling identically for existing and nonexistent emails."""
    if not settings.RATE_LIMIT_ENABLED:
        return
    account_key = compute_login_account_bucket_key(
        payload.email,
        settings.LOGIN_THROTTLE_SECRET,
    )
    remaining, reset_sec = limiter.check_and_record(
        scope="auth_login_account",
        key=account_key,
        max_requests=settings.RATE_LIMIT_LOGIN_ACCOUNT_MAX,
        window_seconds=settings.RATE_LIMIT_LOGIN_ACCOUNT_WINDOW_SECONDS,
    )
    apply_rate_limit_headers(
        response,
        limit=settings.RATE_LIMIT_LOGIN_ACCOUNT_MAX,
        remaining=remaining,
        reset_seconds=reset_sec,
        request=request,
    )


def rate_limit_refresh(
    request: Request,
    response: Response,
    settings: Settings = Depends(get_app_settings),
    limiter: SlidingWindowRateLimiter = Depends(get_rate_limiter),
) -> None:
    _enforce_ip_rate_limit(
        scope="auth_refresh",
        max_requests=settings.RATE_LIMIT_REFRESH_MAX,
        window_seconds=settings.RATE_LIMIT_AUTH_WINDOW_SECONDS,
        request=request,
        response=response,
        settings=settings,
        limiter=limiter,
    )


def rate_limit_forecast(
    request: Request,
    response: Response,
    current_user: User = Depends(get_current_user),
    settings: Settings = Depends(get_app_settings),
    limiter: SlidingWindowRateLimiter = Depends(get_rate_limiter),
) -> None:
    if not settings.RATE_LIMIT_ENABLED:
        return
    remaining, reset_sec = limiter.check_and_record(
        scope="forecast_generate",
        key=f"user:{current_user.id}",
        max_requests=settings.RATE_LIMIT_FORECAST_MAX,
        window_seconds=settings.RATE_LIMIT_FORECAST_WINDOW_SECONDS,
    )
    apply_rate_limit_headers(
        response,
        limit=settings.RATE_LIMIT_FORECAST_MAX,
        remaining=remaining,
        reset_seconds=reset_sec,
        request=request,
    )


def rate_limit_forecast_cancel(
    request: Request,
    response: Response,
    current_user: User = Depends(get_current_user),
    settings: Settings = Depends(get_app_settings),
    limiter: SlidingWindowRateLimiter = Depends(get_rate_limiter),
) -> None:
    """Enforce an independent per-user sliding-window limit on forecast cancel requests."""
    if not settings.RATE_LIMIT_ENABLED:
        return
    remaining, reset_sec = limiter.check_and_record(
        scope="forecast_cancel",
        key=f"user:{current_user.id}",
        max_requests=settings.RATE_LIMIT_FORECAST_CANCEL_MAX,
        window_seconds=settings.RATE_LIMIT_FORECAST_CANCEL_WINDOW_SECONDS,
    )
    apply_rate_limit_headers(
        response,
        limit=settings.RATE_LIMIT_FORECAST_CANCEL_MAX,
        remaining=remaining,
        reset_seconds=reset_sec,
        request=request,
    )
