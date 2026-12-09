"""Model metadata and evaluation endpoints."""

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.api.dependencies import get_model_registry
from app.db.session import get_db
from app.ml.model_registry import ModelRegistry
from app.schemas.models import ModelEvaluationsResponse, ModelsInfoResponse
from app.services.metrics_service import get_model_evaluations, get_models_info


router = APIRouter(prefix="/models", tags=["Models"])


@router.get("", response_model=ModelsInfoResponse)
def get_models(
    db: Session = Depends(get_db),
    registry: ModelRegistry = Depends(get_model_registry),
) -> ModelsInfoResponse:
    """Return available model families, supported horizons, selected model, and metadata."""
    return get_models_info(db, registry)


@router.get("/evaluations", response_model=ModelEvaluationsResponse)
def get_evaluations(
    model: str | None = Query(default=None, description="Optional model family filter."),
    db: Session = Depends(get_db),
) -> ModelEvaluationsResponse:
    """Return persisted model evaluation summaries and per-horizon metrics."""
    return get_model_evaluations(db, model_name=model)
