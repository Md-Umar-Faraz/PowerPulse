"""Authentication endpoints: register, login, refresh rotation, logout, and current user."""

from fastapi import APIRouter, Depends, Request, Response, status
from fastapi.responses import JSONResponse
from sqlalchemy.orm import Session

from app.api.dependencies import (
    get_app_settings,
    get_current_user,
    rate_limit_login,
    rate_limit_login_account,
    rate_limit_refresh,
    rate_limit_register,
    verify_csrf_origin,
)
from app.core.config import Settings
from app.core.exceptions import AuthenticationError
from app.core.rate_limit import get_preserved_rate_limit_headers
from app.db.models import User
from app.db.session import get_db
from app.schemas.auth import (
    AuthTokenResponse,
    LogoutResponse,
    UserLoginRequest,
    UserRegisterRequest,
    UserResponse,
)
from app.services.auth_service import (
    authenticate_user,
    issue_session_tokens,
    register_user,
    revoke_refresh_session,
    rotate_refresh_session,
)


router = APIRouter(prefix="/auth", tags=["Authentication"])

REFRESH_COOKIE_PATH = "/api/v1/auth"


def _set_refresh_cookie(response: Response, raw_token: str, settings: Settings) -> None:
    response.set_cookie(
        key=settings.REFRESH_COOKIE_NAME,
        value=raw_token,
        httponly=True,
        secure=settings.COOKIE_SECURE,
        samesite=settings.COOKIE_SAMESITE,
        max_age=settings.REFRESH_TOKEN_EXPIRE_DAYS * 24 * 60 * 60,
        path=REFRESH_COOKIE_PATH,
    )


def _clear_refresh_cookie(response: Response, settings: Settings) -> None:
    response.delete_cookie(
        key=settings.REFRESH_COOKIE_NAME,
        path=REFRESH_COOKIE_PATH,
        httponly=True,
        secure=settings.COOKIE_SECURE,
        samesite=settings.COOKIE_SAMESITE,
    )


@router.post("/register", response_model=AuthTokenResponse, status_code=status.HTTP_201_CREATED)
def register(
    payload: UserRegisterRequest,
    response: Response,
    _rl: None = Depends(rate_limit_register),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
) -> AuthTokenResponse:
    """Register a new normal user account (role is always enforced as 'user')."""
    user = register_user(
        db,
        email=payload.email,
        full_name=payload.full_name,
        password=payload.password,
    )
    token_resp, raw_refresh = issue_session_tokens(db, user, settings)
    _set_refresh_cookie(response, raw_refresh, settings)
    return token_resp


@router.post("/login", response_model=AuthTokenResponse)
def login(
    payload: UserLoginRequest,
    response: Response,
    _rl: None = Depends(rate_limit_login),
    _rl_account: None = Depends(rate_limit_login_account),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
) -> AuthTokenResponse:
    """Authenticate user credentials and issue access token + HttpOnly refresh cookie."""
    user = authenticate_user(db, email=payload.email, password=payload.password)
    token_resp, raw_refresh = issue_session_tokens(db, user, settings)
    _set_refresh_cookie(response, raw_refresh, settings)
    return token_resp


@router.post("/refresh", response_model=AuthTokenResponse)
def refresh(
    request: Request,
    response: Response,
    _csrf: None = Depends(verify_csrf_origin),
    _rl: None = Depends(rate_limit_refresh),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
) -> AuthTokenResponse:
    """Rotate HttpOnly refresh cookie and issue a fresh JWT access token."""
    raw_cookie = request.cookies.get(settings.REFRESH_COOKIE_NAME)
    try:
        token_resp, new_raw_refresh = rotate_refresh_session(db, raw_cookie, settings)
    except AuthenticationError as exc:
        err_headers = get_preserved_rate_limit_headers(request)
        err_headers["WWW-Authenticate"] = "Bearer"
        err_response = JSONResponse(
            status_code=exc.status_code,
            headers=err_headers,
            content={
                "error": {
                    "code": exc.code,
                    "message": exc.message,
                    "details": exc.details,
                }
            },
        )
        _clear_refresh_cookie(err_response, settings)
        return err_response

    _set_refresh_cookie(response, new_raw_refresh, settings)
    return token_resp


@router.post("/logout", response_model=LogoutResponse)
def logout(
    request: Request,
    response: Response,
    _csrf: None = Depends(verify_csrf_origin),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
) -> LogoutResponse:
    """Revoke active refresh token family and clear HttpOnly refresh cookie."""
    raw_cookie = request.cookies.get(settings.REFRESH_COOKIE_NAME)
    revoke_refresh_session(db, raw_cookie)
    _clear_refresh_cookie(response, settings)
    return LogoutResponse(status="logged_out")


@router.get("/me", response_model=UserResponse)
def get_me(current_user: User = Depends(get_current_user)) -> UserResponse:
    """Return the authenticated user's profile."""
    return UserResponse.model_validate(current_user)
