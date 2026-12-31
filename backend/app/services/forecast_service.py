"""Service for 24-hour forecast generation and forecast history retrieval."""

import logging
import math
import time
import uuid
from collections.abc import Callable
from datetime import datetime, timedelta

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session, selectinload

from app.core.exceptions import (
    AuthorizationError,
    ClientDisconnectedError,
    InvalidModelError,
    ModelArtifactError,
    RunNotFoundError,
)
from app.db.models import ForecastPoint, ForecastRun, User
from app.ml.feature_builder import build_all_horizon_features_from_db
from app.ml.model_registry import HORIZONS, SUPPORTED_MODELS, ModelRegistry
from app.schemas.forecast import (
    ForecastPointResponse,
    ForecastRunListResponse,
    ForecastRunResponse,
    ForecastRunSummary,
)
from app.services.consumption_service import get_latest_valid_observation
from app.services.forecast_control import ForecastCoordinator, ForecastExecution
from app.services.metrics_service import get_selected_model_name


logger = logging.getLogger("powerpulse.forecast")


def _to_run_response(run: ForecastRun, selected_model: str) -> ForecastRunResponse:
    return ForecastRunResponse(
        run_id=run.id,
        user_id=run.user_id,
        model_name=run.model_name,
        is_selected_default=(run.model_name == selected_model),
        forecast_origin=run.forecast_origin,
        horizon_count=run.horizon_count,
        inference_time_ms=run.inference_time_ms,
        source=run.source,
        created_at=run.created_at,
        points=[
            ForecastPointResponse(
                horizon_hours=pt.horizon_hours,
                horizon=f"{pt.horizon_hours}h",
                target_hour=pt.target_hour,
                predicted_energy_kwh=pt.predicted_energy_kwh,
            )
            for pt in run.points
        ],
    )


def generate_forecast(
    db: Session,
    registry: ModelRegistry,
    *,
    forecast_origin: datetime | None = None,
    requested_model: str = "auto",
    user_id: uuid.UUID | None = None,
    cancel_check: Callable[[], bool] | None = None,
    coordinator: ForecastCoordinator | None = None,
    execution: ForecastExecution | None = None,
) -> ForecastRunResponse:
    """Build features, run 24-horizon inference, and atomically persist the forecast run."""
    selected_model = get_selected_model_name(db)
    if requested_model == "auto":
        model_name = (
            selected_model
            if selected_model in registry.enabled_models
            else registry.enabled_models[0]
        )
    elif requested_model in SUPPORTED_MODELS:
        model_name = requested_model
    else:
        raise InvalidModelError(
            f"Unsupported model '{requested_model}'. Expected 'auto' or one of {SUPPORTED_MODELS}."
        )

    if model_name not in registry.enabled_models:
        raise InvalidModelError(
            f"Model '{model_name}' is disabled in this deployment. "
            f"Enabled models: {', '.join(registry.enabled_models)}."
        )

    if execution is not None and execution.is_cancel_requested():
        raise ClientDisconnectedError("Forecast request was cancelled before feature construction.")

    origin = forecast_origin or get_latest_valid_observation(db).timestamp
    origin = origin.replace(tzinfo=None)

    # Validate history window and construct all 24 horizon feature frames before any DB write
    horizon_frames = build_all_horizon_features_from_db(db, origin)

    # End the read transaction so a pooled DB connection is not held idle during ML inference
    try:
        db.rollback()
    except Exception as exc:
        logger.warning(
            "Pre-inference read rollback failed (%s); continuing with DB session.",
            type(exc).__name__,
        )

    if execution is not None and execution.is_cancel_requested():
        raise ClientDisconnectedError("Forecast request was cancelled before inference.")

    # Skip cross-thread HTTP disconnect polling on sub-100ms GradientBoosting runs, while always
    # honoring explicit lock-free server-side cancellation events.
    if model_name == "RandomForest":
        def effective_cancel_check() -> bool:
            if execution is not None and execution.is_cancel_requested():
                return True
            return bool(cancel_check is not None and cancel_check())
    elif execution is not None:
        effective_cancel_check = execution.is_cancel_requested
    else:
        effective_cancel_check = None

    def _run_24h_inference() -> tuple[list[tuple[int, datetime, float]], float]:
        start_perf = time.perf_counter()
        results: list[tuple[int, datetime, float]] = []

        for h in HORIZONS:
            if effective_cancel_check is not None and effective_cancel_check():
                raise ClientDisconnectedError("Forecast request was cancelled by the client.")

            entry = registry.get_model(model_name, h)
            X_df = horizon_frames[h]

            expected_cols = entry.metadata.get("feature_names")
            if list(X_df.columns) != expected_cols:
                del entry
                raise ModelArtifactError(
                    f"Feature ordering mismatch for {model_name} horizon {h}h."
                )

            pred = float(entry.model.predict(X_df)[0])
            # Release local reference immediately so LRU eviction drops refcount to zero
            del entry

            if not math.isfinite(pred) or pred < 0.0:
                raise ModelArtifactError(
                    f"Invalid prediction produced by {model_name} horizon {h}h: {pred}"
                )

            target_hour = origin + timedelta(hours=h)
            results.append((h, target_hour, pred))

        return results, (time.perf_counter() - start_perf) * 1000.0

    if model_name == "RandomForest":
        with registry.rf_execution_slot(cancel_check=effective_cancel_check):
            predictions, elapsed_ms = _run_24h_inference()
    else:
        predictions, elapsed_ms = _run_24h_inference()

    client_disconnected = bool(effective_cancel_check()) if effective_cancel_check is not None else False
    if coordinator is not None and execution is not None:
        if not coordinator.begin_commit(execution, client_disconnected=client_disconnected):
            raise ClientDisconnectedError("Forecast request was cancelled by the client.")
    elif client_disconnected:
        raise ClientDisconnectedError("Forecast request was cancelled by the client.")

    # Persist run + 24 points atomically in a single transaction
    run = ForecastRun(
        user_id=user_id,
        model_name=model_name,
        forecast_origin=origin,
        horizon_count=len(predictions),
        inference_time_ms=round(elapsed_ms, 3),
        source="api",
    )
    for h, target_hour, pred in predictions:
        run.points.append(
            ForecastPoint(
                horizon_hours=h,
                target_hour=target_hour,
                predicted_energy_kwh=pred,
            )
        )

    try:
        db.add(run)
        db.commit()
        db.refresh(run)
        response = _to_run_response(run, selected_model)
        if coordinator is not None and execution is not None:
            coordinator.mark_completed(execution, response)
        return response
    except Exception:
        db.rollback()
        if coordinator is not None and execution is not None:
            coordinator.mark_failed(execution)
        raise


def list_forecast_runs(
    db: Session,
    *,
    current_user: User | None = None,
    model_name: str | None = None,
    limit: int = 20,
    offset: int = 0,
) -> ForecastRunListResponse:
    """List persisted forecast runs scoped by user role and ownership."""
    if model_name is not None and model_name not in SUPPORTED_MODELS:
        raise InvalidModelError(
            f"Unsupported model '{model_name}'. Expected one of {SUPPORTED_MODELS}."
        )

    filters = []
    if current_user is not None and current_user.role != "admin":
        filters.append(
            or_(
                ForecastRun.user_id == current_user.id,
                (ForecastRun.user_id.is_(None) & (ForecastRun.source == "seeded")),
            )
        )
    if model_name is not None:
        filters.append(ForecastRun.model_name == model_name)

    total = db.scalar(
        select(func.count()).select_from(ForecastRun).where(*filters)
    ) or 0

    runs = db.scalars(
        select(ForecastRun)
        .where(*filters)
        .order_by(ForecastRun.created_at.desc(), ForecastRun.forecast_origin.desc())
        .offset(offset)
        .limit(limit)
    ).all()

    return ForecastRunListResponse(
        total=int(total),
        limit=limit,
        offset=offset,
        items=[
            ForecastRunSummary(
                run_id=r.id,
                user_id=r.user_id,
                model_name=r.model_name,
                forecast_origin=r.forecast_origin,
                horizon_count=r.horizon_count,
                inference_time_ms=r.inference_time_ms,
                source=r.source,
                created_at=r.created_at,
            )
            for r in runs
        ],
    )


def get_forecast_run(
    db: Session,
    run_id: uuid.UUID,
    *,
    current_user: User | None = None,
) -> ForecastRunResponse:
    """Retrieve a single persisted forecast run, enforcing ownership for non-admin users."""
    run = db.scalar(
        select(ForecastRun)
        .options(selectinload(ForecastRun.points))
        .where(ForecastRun.id == run_id)
    )
    if run is None:
        raise RunNotFoundError(f"Forecast run '{run_id}' was not found.")

    if current_user is not None and current_user.role != "admin":
        is_owner = run.user_id == current_user.id
        is_public_seeded = run.user_id is None and run.source == "seeded"
        if not (is_owner or is_public_seeded):
            raise AuthorizationError("You do not have permission to access this forecast run.")

    selected_model = get_selected_model_name(db)
    return _to_run_response(run, selected_model)
