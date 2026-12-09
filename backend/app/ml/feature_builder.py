"""Exact feature builder matching ml/feature_engineering.py for online inference.

Alignment specification (verified against ml/feature_engineering.py & hourly_features.csv):
- Forecast origin T corresponds to the last completed hour (energy_kwh during hour T).
- Horizon h (1..24) predicts target_energy_kwh_{h}h = energy_kwh at T + h hours.
- Base features at origin T use the contiguous 168-hour window [T - 167h .. T] inclusive:
  * lag_1h   = energy_kwh[T]            (shift(0))
  * lag_24h  = energy_kwh[T - 23h]      (shift(23))
  * lag_48h  = energy_kwh[T - 47h]      (shift(47))
  * lag_168h = energy_kwh[T - 167h]     (shift(167))
  * rolling_mean_24h  = mean(energy_kwh[T - 23h : T])   (24 observations)
  * rolling_mean_168h = mean(energy_kwh[T - 167h : T])  (168 observations)
  * rolling_std_24h   = std(energy_kwh[T - 23h : T], ddof=1)
  * rolling_std_168h  = std(energy_kwh[T - 167h : T], ddof=1)
- Note on lag_168h window:
  lag_168h requires T - 167h (168 contiguous hourly observations [T - 167h .. T]), NOT 169,
  because lag_168h is 168h prior to target hour T+1 (= T - 167h). However, SQL row counts
  alone cannot be trusted if timestamp gaps exist; therefore we always reindex onto an
  explicit contiguous hourly grid pd.date_range(T - 167h, T, freq="h") so missing rows
  become NaN and fail validation rather than shifting across gaps.
- Calendar features for horizon h describe naive target hour T + h.
"""

from __future__ import annotations

from datetime import datetime, timedelta

import numpy as np
import pandas as pd
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.exceptions import InsufficientHistoryError, OriginNotFoundError
from app.db.models import HourlyConsumption


BASE_FEATURE_COLS = [
    "lag_1h",
    "lag_24h",
    "lag_48h",
    "lag_168h",
    "rolling_mean_24h",
    "rolling_mean_168h",
    "rolling_std_24h",
    "rolling_std_168h",
]

CALENDAR_FEATURE_NAMES = [
    "hour",
    "day_of_week",
    "day_of_month",
    "month",
    "is_weekend",
    "hour_sin",
    "hour_cos",
    "dow_sin",
    "dow_cos",
    "month_sin",
    "month_cos",
]

REQUIRED_HISTORY_HOURS = 168  # [T - 167h .. T] inclusive


def get_calendar_feature_cols(horizon: int) -> list[str]:
    """Return horizon-suffixed calendar feature column names."""
    return [f"{name}_{horizon}h" for name in CALENDAR_FEATURE_NAMES]


def get_feature_cols_for_horizon(horizon: int) -> list[str]:
    """Return ordered list of all 19 features expected by a horizon model."""
    return BASE_FEATURE_COLS + get_calendar_feature_cols(horizon)


def compute_base_features(energy_by_hour: pd.Series, forecast_origin: datetime) -> dict[str, float]:
    """Compute the 8 base lag/rolling features at forecast_origin from an hourly energy Series.

    Reindexes explicitly onto the contiguous 168-hour grid [T - 167h .. T] so any missing
    timestamp or invalid (NaN) hour is detected reliably.
    """
    origin_ts = pd.Timestamp(forecast_origin).tz_localize(None)
    window_start = origin_ts - pd.Timedelta(hours=REQUIRED_HISTORY_HOURS - 1)  # T - 167h
    expected_index = pd.date_range(start=window_start, end=origin_ts, freq="h")

    # Normalize index to naive hourly timestamps
    clean_series = energy_by_hour.copy()
    clean_series.index = pd.to_datetime(clean_series.index).tz_localize(None)
    aligned = clean_series.reindex(expected_index).astype("float64")

    if aligned.isna().any():
        missing_ts = [str(ts) for ts in aligned.index[aligned.isna()]]
        raise InsufficientHistoryError(
            f"Cannot compute 168h lag/rolling features at origin {origin_ts}: "
            f"{len(missing_ts)} missing or invalid hour(s) in [{window_start}, {origin_ts}].",
            details={
                "forecast_origin": str(origin_ts),
                "window_start": str(window_start),
                "missing_count": len(missing_ts),
                "missing_timestamps_sample": missing_ts[:10],
            },
        )

    window_24 = aligned.iloc[-24:]
    window_168 = aligned  # exact 168 hours [T - 167h .. T]

    return {
        "lag_1h": float(aligned.loc[origin_ts]),
        "lag_24h": float(aligned.loc[origin_ts - pd.Timedelta(hours=23)]),
        "lag_48h": float(aligned.loc[origin_ts - pd.Timedelta(hours=47)]),
        "lag_168h": float(aligned.loc[origin_ts - pd.Timedelta(hours=167)]),
        "rolling_mean_24h": float(window_24.mean()),
        "rolling_mean_168h": float(window_168.mean()),
        # pandas rolling().std() uses ddof=1 (sample std)
        "rolling_std_24h": float(window_24.std(ddof=1)),
        "rolling_std_168h": float(window_168.std(ddof=1)),
    }


def compute_calendar_features(forecast_origin: datetime, horizon: int) -> dict[str, float | int]:
    """Compute the 11 horizon-specific calendar features for target hour T + h."""
    if not 1 <= horizon <= 24:
        raise ValueError(f"Horizon must be between 1 and 24, got {horizon}")

    target_ts = pd.Timestamp(forecast_origin).tz_localize(None) + pd.Timedelta(hours=horizon)
    hour = int(target_ts.hour)
    dow = int(target_ts.day_of_week)
    dom = int(target_ts.day)
    month = int(target_ts.month)
    is_weekend = int(dow >= 5)

    return {
        f"hour_{horizon}h": hour,
        f"day_of_week_{horizon}h": dow,
        f"day_of_month_{horizon}h": dom,
        f"month_{horizon}h": month,
        f"is_weekend_{horizon}h": is_weekend,
        f"hour_sin_{horizon}h": float(np.sin(2 * np.pi * hour / 24)),
        f"hour_cos_{horizon}h": float(np.cos(2 * np.pi * hour / 24)),
        f"dow_sin_{horizon}h": float(np.sin(2 * np.pi * dow / 7)),
        f"dow_cos_{horizon}h": float(np.cos(2 * np.pi * dow / 7)),
        f"month_sin_{horizon}h": float(np.sin(2 * np.pi * month / 12)),
        f"month_cos_{horizon}h": float(np.cos(2 * np.pi * month / 12)),
    }


def build_horizon_feature_frame(
    base_features: dict[str, float],
    forecast_origin: datetime,
    horizon: int,
    feature_names: list[str] | None = None,
) -> pd.DataFrame:
    """Build a single-row DataFrame with exact column names and ordering."""
    cal_features = compute_calendar_features(forecast_origin, horizon)
    combined = {**base_features, **cal_features}
    expected_cols = feature_names or get_feature_cols_for_horizon(horizon)
    return pd.DataFrame([[combined[col] for col in expected_cols]], columns=expected_cols)


def fetch_history_window_from_db(
    session: Session,
    forecast_origin: datetime,
) -> pd.Series:
    """Query the [T - 167h .. T] hourly consumption series from PostgreSQL."""
    origin_naive = forecast_origin.replace(tzinfo=None)
    origin_exists = session.scalar(
        select(HourlyConsumption.timestamp).where(HourlyConsumption.timestamp == origin_naive)
    )
    if origin_exists is None:
        raise OriginNotFoundError(
            f"Forecast origin {origin_naive.isoformat()} does not exist in hourly_consumption."
        )

    window_start = origin_naive - timedelta(hours=REQUIRED_HISTORY_HOURS - 1)
    rows = session.execute(
        select(HourlyConsumption.timestamp, HourlyConsumption.energy_kwh)
        .where(
            HourlyConsumption.timestamp >= window_start,
            HourlyConsumption.timestamp <= origin_naive,
        )
        .order_by(HourlyConsumption.timestamp.asc())
    ).all()

    return pd.Series(
        data=[np.nan if r.energy_kwh is None else float(r.energy_kwh) for r in rows],
        index=pd.DatetimeIndex([r.timestamp for r in rows]),
        dtype="float64",
    )


def build_all_horizon_features_from_db(
    session: Session,
    forecast_origin: datetime,
) -> dict[int, pd.DataFrame]:
    """Fetch 168h DB history and return horizon -> 1-row feature DataFrame mapping."""
    series = fetch_history_window_from_db(session, forecast_origin)
    base_features = compute_base_features(series, forecast_origin)
    return {
        h: build_horizon_feature_frame(base_features, forecast_origin, h)
        for h in range(1, 25)
    }
