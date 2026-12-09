"""Health and readiness probe endpoints."""

from fastapi import APIRouter, Depends, Request, Response, status
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.db.session import get_db
from app.ml.model_registry import ModelRegistry
from app.schemas.common import LiveHealthResponse, ReadyHealthResponse


router = APIRouter(tags=["Health"])


@router.get("/health/live", response_model=LiveHealthResponse)
def health_live() -> LiveHealthResponse:
    """Liveness probe confirming the API process is running."""
    settings = get_settings()
    return LiveHealthResponse(
        status="ok",
        app_name=settings.APP_NAME,
        version=settings.APP_VERSION,
    )


@router.get("/health/ready", response_model=ReadyHealthResponse)
def health_ready(
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
) -> ReadyHealthResponse:
    """Readiness probe checking PostgreSQL connectivity and ML model availability."""
    db_ok = False
    try:
        db.execute(text("SELECT 1"))
        db_ok = True
    except Exception:
        db_ok = False

    registry: ModelRegistry | None = getattr(request.app.state, "model_registry", None)
    models_ok = False
    reg_status = {
        "gb_loaded_count": 0,
        "rf_cached_count": 0,
        "rf_cache_max_size": 0,
        "supported_models": [],
    }
    if registry is not None:
        try:
            registry.validate_all_artifacts()
            reg_status = registry.status()
            models_ok = True
        except Exception:
            models_ok = False

    is_ready = db_ok and models_ok
    if not is_ready:
        response.status_code = status.HTTP_503_SERVICE_UNAVAILABLE

    return ReadyHealthResponse(
        status="ready" if is_ready else "unavailable",
        database_connected=db_ok,
        models_ready=models_ok,
        gb_loaded_count=int(reg_status["gb_loaded_count"]),
        rf_cached_count=int(reg_status["rf_cached_count"]),
        rf_cache_max_size=int(reg_status["rf_cache_max_size"]),
        supported_models=list(reg_status["supported_models"]),
    )
