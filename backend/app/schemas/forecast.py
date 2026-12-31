"""Schemas for 24-hour forecast generation and forecast history."""

import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.services.forecast_control import normalize_control_identifier


class ForecastGenerateRequest(BaseModel):
    forecast_origin: datetime | None = Field(
        default=None,
        description="Naive dataset timestamp (YYYY-MM-DDTHH:MM:SS) for forecast origin T. "
        "If omitted, uses the latest valid historical observation.",
    )
    model: Literal["auto", "GradientBoosting", "RandomForest"] = Field(
        default="auto",
        description="Model family to use. 'auto' resolves the selected default model.",
    )
    request_id: str | None = Field(
        default=None,
        max_length=64,
        description="Optional client-generated request identifier for server-side cancellation.",
    )

    @field_validator("forecast_origin")
    @classmethod
    def _ensure_naive_timestamp(cls, value: datetime | None) -> datetime | None:
        if value is not None and value.tzinfo is not None:
            raise ValueError("forecast_origin must be a naive timestamp without timezone offset.")
        return value

    @field_validator("request_id")
    @classmethod
    def _validate_request_id(cls, value: str | None) -> str | None:
        if value is None:
            return None
        try:
            return normalize_control_identifier(value, field_name="request_id")
        except Exception as exc:
            raise ValueError(
                "request_id must be 1-64 URL-safe characters without path traversal segments."
            ) from exc


class ForecastPointResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    horizon_hours: int
    horizon: str
    target_hour: datetime
    predicted_energy_kwh: float


class ForecastRunResponse(BaseModel):
    run_id: uuid.UUID
    user_id: uuid.UUID | None = None
    model_name: str
    is_selected_default: bool
    forecast_origin: datetime
    horizon_count: int
    inference_time_ms: float
    source: str
    created_at: datetime
    points: list[ForecastPointResponse]


class ForecastRunSummary(BaseModel):
    run_id: uuid.UUID
    user_id: uuid.UUID | None = None
    model_name: str
    forecast_origin: datetime
    horizon_count: int
    inference_time_ms: float
    source: str
    created_at: datetime


class ForecastRunListResponse(BaseModel):
    total: int
    limit: int
    offset: int
    items: list[ForecastRunSummary]


class ForecastCancelResponse(BaseModel):
    request_id: str
    status: Literal["accepted", "already_completed", "already_cancelled", "not_found"]
    cancelled: bool
    message: str
