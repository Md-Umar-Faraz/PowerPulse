"""FastAPI dependency injection helpers."""

import uuid

from fastapi import Depends, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.orm import Session

from app.core.config import Settings, get_settings
from app.core.exceptions import (
    AuthenticationError,
    AuthorizationError,
    ModelArtifactError,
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
