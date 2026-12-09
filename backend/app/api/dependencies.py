"""FastAPI dependency injection helpers for auth, ML registry, rate limiting, and CSRF."""

import uuid
from urllib.parse import urlparse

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
    get_trusted_client_ip,
)
from app.core.security import decode_access_token
from app.db.models import User
from app.db.session import get_db
from app.ml.model_registry import ModelRegistry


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


def verify_csrf_origin(
    request: Request,
    settings: Settings = Depends(get_app_settings),
) -> None:
    """Validate Origin / Referer for cookie-authenticated state-changing auth requests."""
    allowed_origins = set(settings.CSRF_TRUSTED_ORIGINS or settings.CORS_ORIGINS)
    normalized_allowed = {o.rstrip("/") for o in allowed_origins}

    origin = request.headers.get("origin")
    referer = request.headers.get("referer")

    candidate_origin: str | None = None
    if origin is not None:
        candidate_origin = origin.strip().rstrip("/")
        if not candidate_origin:
            raise CsrfError("Empty Origin header rejected.")
    elif referer is not None:
        parsed = urlparse(referer.strip())
        if not (parsed.scheme and parsed.netloc):
            raise CsrfError("Malformed Referer header rejected.")
        candidate_origin = f"{parsed.scheme}://{parsed.netloc}"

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
    )
