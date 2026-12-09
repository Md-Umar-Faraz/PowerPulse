"""Administrator endpoints for user and role management."""

import uuid

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.api.dependencies import require_admin
from app.db.models import User
from app.db.session import get_db
from app.schemas.auth import UserListResponse, UserResponse, UserRoleUpdateRequest
from app.services.auth_service import list_users, update_user_role


router = APIRouter(prefix="/admin", tags=["Administration"])


@router.get("/users", response_model=UserListResponse)
def get_users(
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    db: Session = Depends(get_db),
    _admin: User = Depends(require_admin),
) -> UserListResponse:
    """List registered user accounts (admin only)."""
    return list_users(db, limit=limit, offset=offset)


@router.patch("/users/{user_id}", response_model=UserResponse)
def patch_user_role(
    user_id: uuid.UUID,
    payload: UserRoleUpdateRequest,
    db: Session = Depends(get_db),
    acting_admin: User = Depends(require_admin),
) -> UserResponse:
    """Update a user's role or active status (admin only)."""
    updated = update_user_role(
        db,
        target_user_id=user_id,
        role=payload.role,
        is_active=payload.is_active,
        acting_admin=acting_admin,
    )
    return UserResponse.model_validate(updated)
