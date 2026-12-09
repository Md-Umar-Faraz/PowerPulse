"""24-hour forecast generation and forecast history endpoints (authenticated)."""

import uuid

from fastapi import APIRouter, Depends, Query, status
from sqlalchemy.orm import Session

from app.api.dependencies import (
    get_current_user,
    get_model_registry,
    rate_limit_forecast,
)
from app.db.models import User
from app.db.session import get_db
from app.ml.model_registry import ModelRegistry
from app.schemas.forecast import (
    ForecastGenerateRequest,
    ForecastRunListResponse,
    ForecastRunResponse,
)
from app.services.forecast_service import (
    generate_forecast,
    get_forecast_run,
    list_forecast_runs,
)


router = APIRouter(prefix="/forecast", tags=["Forecasts"])


@router.post(
    "/generate",
    response_model=ForecastRunResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_forecast(
    payload: ForecastGenerateRequest,
    _rl: None = Depends(rate_limit_forecast),
    db: Session = Depends(get_db),
    registry: ModelRegistry = Depends(get_model_registry),
    current_user: User = Depends(get_current_user),
) -> ForecastRunResponse:
    """Generate and atomically persist a 24-hour forecast owned by the authenticated user."""
    return generate_forecast(
        db,
        registry,
        forecast_origin=payload.forecast_origin,
        requested_model=payload.model,
        user_id=current_user.id,
    )


@router.get("", response_model=ForecastRunListResponse)
def get_forecast_history(
    model: str | None = Query(default=None, description="Filter by model family."),
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> ForecastRunListResponse:
    """Retrieve forecast runs scoped to the requesting user (or all runs for admin)."""
    return list_forecast_runs(
        db,
        current_user=current_user,
        model_name=model,
        limit=limit,
        offset=offset,
    )


@router.get("/{forecast_run_id}", response_model=ForecastRunResponse)
def get_forecast_by_id(
    forecast_run_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> ForecastRunResponse:
    """Retrieve a persisted forecast run and all 24 horizon predictions."""
    return get_forecast_run(db, forecast_run_id, current_user=current_user)
