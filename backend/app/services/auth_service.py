"""Authentication, refresh token rotation, and user administration service."""

from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone

from sqlalchemy import func, select, update
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.exceptions import (
    AuthenticationError,
    AuthorizationError,
    ConflictError,
    UserNotFoundError,
)
from app.core.security import (
    create_access_token,
    generate_refresh_token,
    hash_password,
    hash_refresh_token,
    verify_password,
)
from app.db.models import RefreshToken, User
from app.schemas.auth import AuthTokenResponse, UserListResponse, UserResponse


# Pre-computed dummy Argon2id hash to equalize timing when email does not exist
_DUMMY_HASH = hash_password("DummyPasswordForTiming123")


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _as_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def register_user(
    db: Session,
    *,
    email: str,
    full_name: str,
    password: str,
) -> User:
    """Register a new standard user (always assigns role='user')."""
    existing = db.scalar(select(User).where(User.email == email))
    if existing is not None:
        raise ConflictError("An account with this email address already exists.", code="email_exists")

    user = User(
        email=email,
        full_name=full_name,
        hashed_password=hash_password(password),
        role="user",
        is_active=True,
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    return user


def authenticate_user(db: Session, *, email: str, password: str) -> User:
    """Verify credentials and return active user or raise 401."""
    user = db.scalar(select(User).where(User.email == email))
    if user is None:
        verify_password(password, _DUMMY_HASH)
        raise AuthenticationError("Invalid email or password.")

    if not verify_password(password, user.hashed_password):
        raise AuthenticationError("Invalid email or password.")

    if not user.is_active:
        raise AuthenticationError("This account has been deactivated.", code="account_inactive")

    return user


def issue_session_tokens(
    db: Session,
    user: User,
    settings: Settings,
) -> tuple[AuthTokenResponse, str]:
    """Create a JWT access token and a persistent rotating refresh token."""
    raw_refresh = generate_refresh_token()
    token_hash = hash_refresh_token(raw_refresh)
    now = _utcnow()
    expires_at = now + timedelta(days=settings.REFRESH_TOKEN_EXPIRE_DAYS)

    refresh_row = RefreshToken(
        user_id=user.id,
        token_hash=token_hash,
        family_id=uuid.uuid4(),
        expires_at=expires_at,
    )
    db.add(refresh_row)
    db.commit()

    access_token, expires_in = create_access_token(
        user_id=user.id,
        email=user.email,
        role=user.role,
        settings=settings,
    )
    return (
        AuthTokenResponse(
            access_token=access_token,
            expires_in=expires_in,
            user=UserResponse.model_validate(user),
        ),
        raw_refresh,
    )


def rotate_refresh_session(
    db: Session,
    raw_refresh_token: str | None,
    settings: Settings,
) -> tuple[AuthTokenResponse, str]:
    """Rotate a refresh token, detecting token reuse and revoking compromised families."""
    if not raw_refresh_token:
        raise AuthenticationError("Refresh token cookie is missing.", code="missing_refresh_token")

    token_hash = hash_refresh_token(raw_refresh_token)
    is_postgresql = db.bind is not None and db.bind.dialect.name == "postgresql"
    stmt = select(RefreshToken).where(RefreshToken.token_hash == token_hash)
    if is_postgresql:
        # Non-blocking row lock guarantees concurrent duplicate requests do not race
        # and accidentally trip sequential replay detection against the newly rotated token.
        stmt = stmt.with_for_update(nowait=True)
    try:
        token_row = db.scalar(stmt)
    except OperationalError as exc:
        sqlstate = getattr(exc.orig, "sqlstate", None)
        if sqlstate == "55P03" or "could not obtain lock" in str(exc).lower():
            db.rollback()
            raise ConflictError(
                "Session refresh is already in progress. Please retry.",
                code="refresh_in_progress",
            ) from exc
        raise
    if token_row is None:
        raise AuthenticationError("Invalid refresh token.", code="invalid_refresh_token")

    now = _utcnow()

    # Reuse detection: if an already-revoked token is replayed, revoke entire token family
    if token_row.revoked_at is not None:
        db.execute(
            update(RefreshToken)
            .where(
                RefreshToken.family_id == token_row.family_id,
                RefreshToken.revoked_at.is_(None),
            )
            .values(revoked_at=now)
        )
        db.commit()
        raise AuthenticationError(
            "Refresh token reuse detected. Session has been revoked.",
            code="token_reuse_detected",
        )

    if _as_utc(token_row.expires_at) <= now:
        token_row.revoked_at = now
        db.commit()
        raise AuthenticationError("Refresh token has expired.", code="refresh_token_expired")

    user = db.get(User, token_row.user_id)
    if user is None or not user.is_active:
        token_row.revoked_at = now
        db.commit()
        raise AuthenticationError("User account is inactive.", code="account_inactive")

    # Issue rotated replacement token in the same family
    new_raw = generate_refresh_token()
    new_row = RefreshToken(
        id=uuid.uuid4(),
        user_id=user.id,
        token_hash=hash_refresh_token(new_raw),
        family_id=token_row.family_id,
        expires_at=now + timedelta(days=settings.REFRESH_TOKEN_EXPIRE_DAYS),
    )
    db.add(new_row)
    db.flush()

    token_row.revoked_at = now
    token_row.replaced_by_id = new_row.id

    access_token, expires_in = create_access_token(
        user_id=user.id,
        email=user.email,
        role=user.role,
        settings=settings,
    )
    db.commit()
    return (
        AuthTokenResponse(
            access_token=access_token,
            expires_in=expires_in,
            user=UserResponse.model_validate(user),
        ),
        new_raw,
    )


def revoke_refresh_session(db: Session, raw_refresh_token: str | None) -> None:
    """Revoke the refresh token family on logout."""
    if not raw_refresh_token:
        return
    token_hash = hash_refresh_token(raw_refresh_token)
    token_row = db.scalar(select(RefreshToken).where(RefreshToken.token_hash == token_hash))
    if token_row is None:
        return

    now = _utcnow()
    db.execute(
        update(RefreshToken)
        .where(
            RefreshToken.family_id == token_row.family_id,
            RefreshToken.revoked_at.is_(None),
        )
        .values(revoked_at=now)
    )
    db.commit()


def list_users(db: Session, *, limit: int = 50, offset: int = 0) -> UserListResponse:
    """List all users for administration."""
    total = db.scalar(select(func.count()).select_from(User)) or 0
    users = db.scalars(
        select(User).order_by(User.created_at.desc()).offset(offset).limit(limit)
    ).all()
    return UserListResponse(
        total=int(total),
        items=[UserResponse.model_validate(u) for u in users],
    )


def update_user_role(
    db: Session,
    *,
    target_user_id: uuid.UUID,
    role: str,
    is_active: bool | None,
    acting_admin: User,
) -> User:
    """Update a user's role or active state (admin only)."""
    user = db.get(User, target_user_id)
    if user is None:
        raise UserNotFoundError(f"User '{target_user_id}' was not found.")

    if user.id == acting_admin.id and (role != "admin" or is_active is False):
        raise AuthorizationError("Administrators cannot demote or deactivate their own account.")

    user.role = role
    if is_active is not None:
        user.is_active = is_active
        if is_active is False:
            db.execute(
                update(RefreshToken)
                .where(
                    RefreshToken.user_id == user.id,
                    RefreshToken.revoked_at.is_(None),
                )
                .values(revoked_at=_utcnow())
            )
    db.commit()
    db.refresh(user)
    return user
