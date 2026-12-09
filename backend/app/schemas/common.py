"""Common health and error response schemas."""

from typing import Any

from pydantic import BaseModel, Field


class ErrorDetail(BaseModel):
    code: str
    message: str
    details: dict[str, Any] = Field(default_factory=dict)


class ErrorResponse(BaseModel):
    error: ErrorDetail


class LiveHealthResponse(BaseModel):
    status: str = "ok"
    app_name: str
    version: str


class ReadyHealthResponse(BaseModel):
    status: str
    database_connected: bool
    models_ready: bool
    gb_loaded_count: int
    rf_cached_count: int
    rf_cache_max_size: int
    supported_models: list[str]
