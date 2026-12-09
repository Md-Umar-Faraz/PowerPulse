"""24-hour forecast generation and forecast history endpoints."""

import uuid

from fastapi import APIRouter, Depends, Query, status
from sqlalchemy.orm import Session

from app.api.dependencies import get_model_registry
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
    db: Session = Depends(get_db),
    registry: ModelRegistry = Depends(get_model_registry),
) -> ForecastRunResponse:
    """Generate and atomically persist a 24-hour forecast from a valid historical origin."""
    return generate_forecast(
        db,
        registry,
        forecast_origin=payload.forecast_origin,
        requested_model=payload.model,
    )


@router.get("", response_model=ForecastRunListResponse)
def get_forecast_history(
    model: str | None = Query(default=None, description="Filter by model family."),
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    db: Session = Depends(get_db),
) -> ForecastRunListResponse:
    """Retrieve persisted forecast runs with pagination."""
    return list_forecast_runs(db, model_name=model, limit=limit, offset=offset)


@router.get("/{forecast_run_id}", response_model=ForecastRunResponse)
def get_forecast_by_id(
    forecast_run_id: uuid.UUID,
    db: Session = Depends(get_db),
) -> ForecastRunResponse:
    """Retrieve a persisted forecast run and all 24 horizon predictions."""
    return get_forecast_run(db, forecast_run_id)
