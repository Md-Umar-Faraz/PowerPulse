"""Historical electricity consumption endpoints."""

from datetime import datetime

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.db.session import get_db
from app.schemas.consumption import ConsumptionListResponse, ConsumptionRecord
from app.services.consumption_service import (
    get_consumption_history,
    get_latest_valid_observation,
)


router = APIRouter(prefix="/consumption", tags=["Consumption"])


@router.get("", response_model=ConsumptionListResponse)
def list_consumption(
    start: datetime | None = Query(
        default=None,
        description="Inclusive naive start timestamp (YYYY-MM-DDTHH:MM:SS).",
    ),
    end: datetime | None = Query(
        default=None,
        description="Inclusive naive end timestamp (YYYY-MM-DDTHH:MM:SS).",
    ),
    include_invalid: bool = Query(
        default=False,
        description="Include hours marked invalid (<90% minute coverage, energy_kwh is null).",
    ),
    limit: int = Query(default=168, ge=1, le=2000),
    offset: int = Query(default=0, ge=0),
    db: Session = Depends(get_db),
) -> ConsumptionListResponse:
    """Retrieve historical hourly consumption records with date filtering and pagination."""
    total, rows = get_consumption_history(
        db,
        start=start,
        end=end,
        include_invalid=include_invalid,
        limit=limit,
        offset=offset,
    )
    return ConsumptionListResponse(
        total=total,
        limit=limit,
        offset=offset,
        start=start,
        end=end,
        items=[ConsumptionRecord.model_validate(r) for r in rows],
    )


@router.get("/latest", response_model=ConsumptionRecord)
def latest_consumption(db: Session = Depends(get_db)) -> ConsumptionRecord:
    """Return the latest available valid historical observation."""
    record = get_latest_valid_observation(db)
    return ConsumptionRecord.model_validate(record)
