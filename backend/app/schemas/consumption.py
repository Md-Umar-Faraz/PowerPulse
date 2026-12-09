"""Schemas for historical consumption endpoints."""

from datetime import datetime

from pydantic import BaseModel, ConfigDict


class ConsumptionRecord(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    timestamp: datetime
    energy_kwh: float | None
    valid_minutes: int
    expected_minutes: int
    coverage_pct: float
    is_valid: bool
    data_split: str


class ConsumptionListResponse(BaseModel):
    total: int
    limit: int
    offset: int
    start: datetime | None
    end: datetime | None
    items: list[ConsumptionRecord]
