"""Schemas for model metadata and evaluation metrics."""

from typing import Any

from pydantic import BaseModel, ConfigDict


class HorizonMetadata(BaseModel):
    horizon_hours: int
    horizon: str
    model_type: str
    feature_names: list[str]
    val_mae: float
    val_rmse: float
    test_mae: float
    test_rmse: float
    hyperparameters: dict[str, Any]


class ModelFamilyInfo(BaseModel):
    model_name: str
    is_selected: bool
    supported_horizons: list[int]
    sample_horizon_metadata: HorizonMetadata


class ModelsInfoResponse(BaseModel):
    selected_model: str
    supported_models: list[str]
    supported_horizons: list[int]
    models: list[ModelFamilyInfo]


class ModelEvaluationItem(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    model_name: str
    horizon_hours: int
    val_mae: float
    val_rmse: float
    val_samples: int
    test_mae: float
    test_rmse: float
    test_samples: int
    peak_mae: float
    peak_rmse: float
    peak_samples: int
    baseline_test_mae: float
    baseline_test_rmse: float
    improvement_mae_pct: float
    improvement_rmse_pct: float


class EvaluationSummaryItem(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    model_name: str
    overall_test_mae: float
    overall_test_rmse: float
    overall_val_mae: float
    overall_val_rmse: float
    peak_test_mae: float
    peak_test_rmse: float
    avg_improvement_mae_pct: float
    avg_improvement_rmse_pct: float
    is_selected: bool
    selection_criteria: str


class ModelEvaluationsResponse(BaseModel):
    selected_model: str
    summaries: list[EvaluationSummaryItem]
    evaluations: list[ModelEvaluationItem]
