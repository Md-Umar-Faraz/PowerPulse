"""Service for querying historical electricity consumption."""

from datetime import datetime

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.exceptions import InvalidDateRangeError, OriginNotFoundError
from app.db.models import HourlyConsumption


def _validate_naive_datetime(ts: datetime | None, field_name: str) -> None:
    if ts is not None and ts.tzinfo is not None:
        raise InvalidDateRangeError(
            f"'{field_name}' must be a naive timestamp without timezone offset."
        )


def get_consumption_history(
    db: Session,
    *,
    start: datetime | None = None,
    end: datetime | None = None,
    include_invalid: bool = False,
    limit: int = 168,
    offset: int = 0,
) -> tuple[int, list[HourlyConsumption]]:
    """Query historical hourly consumption with optional date filtering and pagination."""
    _validate_naive_datetime(start, "start")
    _validate_naive_datetime(end, "end")

    if start is not None and end is not None and start > end:
        raise InvalidDateRangeError("'start' timestamp must be less than or equal to 'end'.")

    filters = []
    if not include_invalid:
        filters.append(HourlyConsumption.is_valid.is_(True))
    if start is not None:
        filters.append(HourlyConsumption.timestamp >= start)
    if end is not None:
        filters.append(HourlyConsumption.timestamp <= end)

    total = db.scalar(
        select(func.count()).select_from(HourlyConsumption).where(*filters)
    ) or 0

    rows = list(
        db.scalars(
            select(HourlyConsumption)
            .where(*filters)
            .order_by(HourlyConsumption.timestamp.asc())
            .offset(offset)
            .limit(limit)
        ).all()
    )
    return int(total), rows


def get_latest_valid_observation(db: Session) -> HourlyConsumption:
    """Return the most recent valid historical observation."""
    record = db.scalar(
        select(HourlyConsumption)
        .where(
            HourlyConsumption.is_valid.is_(True),
            HourlyConsumption.energy_kwh.is_not(None),
        )
        .order_by(HourlyConsumption.timestamp.desc())
        .limit(1)
    )
    if record is None:
        raise OriginNotFoundError("No valid historical consumption observations found in database.")
    return record
