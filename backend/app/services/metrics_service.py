"""Service for model metadata and evaluation metrics."""

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.exceptions import InvalidModelError, ModelArtifactError
from app.db.models import EvaluationSummary, ModelEvaluation
from app.ml.model_registry import HORIZONS, SUPPORTED_MODELS, ModelRegistry
from app.schemas.models import (
    EvaluationSummaryItem,
    HorizonMetadata,
    ModelEvaluationItem,
    ModelEvaluationsResponse,
    ModelFamilyInfo,
    ModelsInfoResponse,
)


def get_selected_model_name(db: Session) -> str:
    """Resolve the selected model family from evaluation_summaries."""
    selected = db.scalar(
        select(EvaluationSummary.model_name).where(EvaluationSummary.is_selected.is_(True))
    )
    if selected is None or selected not in SUPPORTED_MODELS:
        raise ModelArtifactError(
            "No valid selected model found in evaluation_summaries. Ensure database is seeded."
        )
    return selected


def get_models_info(db: Session, registry: ModelRegistry) -> ModelsInfoResponse:
    """Return available model families, supported horizons, and sanitized metadata."""
    selected_model = get_selected_model_name(db)

    families: list[ModelFamilyInfo] = []
    for model_name in SUPPORTED_MODELS:
        meta = registry.get_metadata(model_name, 1)
        families.append(
            ModelFamilyInfo(
                model_name=model_name,
                is_selected=(model_name == selected_model),
                supported_horizons=list(HORIZONS),
                sample_horizon_metadata=HorizonMetadata(
                    horizon_hours=1,
                    horizon=str(meta["horizon"]),
                    model_type=str(meta["model_type"]),
                    feature_names=list(meta["feature_names"]),
                    val_mae=float(meta["val_mae"]),
                    val_rmse=float(meta["val_rmse"]),
                    test_mae=float(meta["test_mae"]),
                    test_rmse=float(meta["test_rmse"]),
                    hyperparameters=dict(meta.get("hyperparameters", {})),
                ),
            )
        )

    return ModelsInfoResponse(
        selected_model=selected_model,
        supported_models=list(registry.enabled_models),
        supported_horizons=list(HORIZONS),
        models=families,
    )


def get_model_evaluations(
    db: Session,
    *,
    model_name: str | None = None,
) -> ModelEvaluationsResponse:
    """Return evaluation summaries and per-horizon metrics from PostgreSQL."""
    if model_name is not None and model_name not in SUPPORTED_MODELS:
        raise InvalidModelError(
            f"Unsupported model '{model_name}'. Expected one of {SUPPORTED_MODELS}."
        )

    selected_model = get_selected_model_name(db)

    summary_stmt = select(EvaluationSummary).order_by(EvaluationSummary.is_selected.desc())
    eval_stmt = select(ModelEvaluation).order_by(
        ModelEvaluation.model_name.asc(),
        ModelEvaluation.horizon_hours.asc(),
    )
    if model_name is not None:
        summary_stmt = summary_stmt.where(EvaluationSummary.model_name == model_name)
        eval_stmt = eval_stmt.where(ModelEvaluation.model_name == model_name)

    summaries = [EvaluationSummaryItem.model_validate(s) for s in db.scalars(summary_stmt).all()]
    evaluations = [ModelEvaluationItem.model_validate(e) for e in db.scalars(eval_stmt).all()]

    return ModelEvaluationsResponse(
        selected_model=selected_model,
        summaries=summaries,
        evaluations=evaluations,
    )
