"""24-hour forecast generation and forecast history endpoints (authenticated)."""

import uuid

import anyio
from fastapi import APIRouter, Depends, Query, Request, status
from sqlalchemy.orm import Session

from app.api.dependencies import (
    get_current_user,
    get_forecast_coordinator,
    get_model_registry,
    rate_limit_forecast,
    rate_limit_forecast_cancel,
)
from app.core.exceptions import ClientDisconnectedError
from app.db.models import User
from app.db.session import get_db
from app.ml.model_registry import ModelRegistry
from app.schemas.forecast import (
    ForecastCancelResponse,
    ForecastGenerateRequest,
    ForecastRunListResponse,
    ForecastRunResponse,
)
from app.services.forecast_control import ForecastCoordinator, normalize_control_identifier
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
async def create_forecast(
    request: Request,
    payload: ForecastGenerateRequest,
    _rl: None = Depends(rate_limit_forecast),
    db: Session = Depends(get_db),
    registry: ModelRegistry = Depends(get_model_registry),
    coordinator: ForecastCoordinator = Depends(get_forecast_coordinator),
    current_user: User = Depends(get_current_user),
) -> ForecastRunResponse:
    """Generate and atomically persist a 24-hour forecast owned by the authenticated user."""
    raw_request_id = payload.request_id or getattr(request.state, "request_id", None) or str(uuid.uuid4())
    resolved_request_id = normalize_control_identifier(str(raw_request_id), field_name="request_id")

    raw_idem_key = request.headers.get("idempotency-key")
    resolved_idem_key = (
        normalize_control_identifier(raw_idem_key, field_name="Idempotency-Key")
        if raw_idem_key is not None
        else None
    )

    fingerprint = (
        payload.forecast_origin.isoformat() if payload.forecast_origin is not None else None,
        payload.model,
    )
    execution, replay_response = coordinator.register_or_replay(
        user_id=current_user.id,
        request_id=resolved_request_id,
        idempotency_key=resolved_idem_key,
        request_fingerprint=fingerprint,
    )
    if replay_response is not None:
        return replay_response
    assert execution is not None

    def _is_client_disconnected() -> bool:
        try:
            return bool(anyio.from_thread.run(request.is_disconnected))
        except Exception:
            return False

    def _execute() -> ForecastRunResponse:
        return generate_forecast(
            db,
            registry,
            forecast_origin=payload.forecast_origin,
            requested_model=payload.model,
            user_id=current_user.id,
            cancel_check=_is_client_disconnected,
            coordinator=coordinator,
            execution=execution,
        )

    try:
        return await anyio.to_thread.run_sync(_execute, abandon_on_cancel=False)
    except ClientDisconnectedError:
        coordinator.mark_cancelled(execution)
        raise
    except BaseException:
        coordinator.mark_failed(execution)
        raise


@router.post("/{request_id}/cancel", response_model=ForecastCancelResponse)
def cancel_forecast(
    request_id: str,
    _rl: None = Depends(rate_limit_forecast_cancel),
    coordinator: ForecastCoordinator = Depends(get_forecast_coordinator),
    current_user: User = Depends(get_current_user),
) -> ForecastCancelResponse:
    """Cooperatively cancel an active forecast execution owned by the authenticated user."""
    normalized_id = normalize_control_identifier(request_id, field_name="request_id")
    result = coordinator.request_cancel(user_id=current_user.id, request_id=normalized_id)
    return ForecastCancelResponse(
        request_id=result.request_id,
        status=result.status,
        cancelled=result.cancelled,
        message=result.message,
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
