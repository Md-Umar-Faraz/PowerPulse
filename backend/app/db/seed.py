"""Explicit, idempotent database seeding CLI for PowerPulse.

Reads existing processed CSV/JSON artifacts in read-only mode and populates
PostgreSQL tables without modifying or regenerating any ML/data artifacts.

Usage:
    python -m app.db.seed [--force]
"""

from __future__ import annotations

import argparse
import json
import math
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any

import pandas as pd
from sqlalchemy import Engine, func, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.db.models import (
    EvaluationSummary,
    ForecastPoint,
    ForecastRun,
    HourlyConsumption,
    ModelEvaluation,
)
from app.db.session import create_db_engine, init_db


@dataclass
class SeedSummary:
    """Counts recorded after an idempotent seeding run."""

    hourly_consumption_total: int
    hourly_consumption_inserted_or_updated: int
    model_evaluations_total: int
    evaluation_summaries_total: int
    forecast_runs_total: int
    forecast_points_total: int


def _parse_horizon_int(horizon_str: str) -> int:
    return int(str(horizon_str).strip().rstrip("h"))


def _classify_split(ts: datetime, train_end: datetime, val_end: datetime) -> str:
    if ts <= train_end:
        return "train"
    if ts <= val_end:
        return "val"
    return "test"


def _upsert_rows(
    session: Session,
    table: Any,
    rows: list[dict[str, Any]],
    conflict_cols: list[str],
    update_cols: list[str],
    chunk_size: int = 500,
) -> None:
    """Perform dialect-aware idempotent upsert for PostgreSQL and SQLite."""
    if not rows:
        return

    dialect_name = session.bind.dialect.name if session.bind is not None else "postgresql"
    for idx in range(0, len(rows), chunk_size):
        batch = rows[idx : idx + chunk_size]
        if dialect_name == "postgresql":
            stmt = pg_insert(table).values(batch)
            set_map = {col: getattr(stmt.excluded, col) for col in update_cols}
            stmt = stmt.on_conflict_do_update(index_elements=conflict_cols, set_=set_map)
            session.execute(stmt)
        elif dialect_name == "sqlite":
            stmt = sqlite_insert(table).values(batch)
            set_map = {col: getattr(stmt.excluded, col) for col in update_cols}
            stmt = stmt.on_conflict_do_update(index_elements=conflict_cols, set_=set_map)
            session.execute(stmt)
        else:
            raise NotImplementedError(f"Unsupported SQL dialect for upsert: {dialect_name}")


def seed_hourly_consumption(
    session: Session,
    data_dir: Path,
    *,
    force: bool = False,
) -> int:
    """Seed hourly_consumption from hourly_energy.csv + split_metadata.json."""
    csv_path = data_dir / "hourly_energy.csv"
    split_path = data_dir / "split_metadata.json"

    with open(split_path, "r", encoding="utf-8") as f:
        split_meta = json.load(f)

    train_end = datetime.fromisoformat(split_meta["boundaries"]["train_end"])
    val_end = datetime.fromisoformat(split_meta["boundaries"]["val_end"])

    df = pd.read_csv(csv_path)
    expected_rows = len(df)
    existing_count = session.scalar(select(func.count()).select_from(HourlyConsumption)) or 0
    if not force and existing_count == expected_rows:
        return 0

    rows: list[dict[str, Any]] = []
    for rec in df.to_dict(orient="records"):
        # Preserve original naive dataset timestamp with zero timezone conversion
        ts = datetime.fromisoformat(str(rec["datetime"]))
        raw_energy = rec["energy_kwh"]
        energy_val = None if (raw_energy is None or (isinstance(raw_energy, float) and math.isnan(raw_energy))) else float(raw_energy)
        rows.append(
            {
                "timestamp": ts,
                "energy_kwh": energy_val,
                "valid_minutes": int(rec["valid_minutes"]),
                "expected_minutes": int(rec["expected_minutes"]),
                "coverage_pct": float(rec["coverage_pct"]),
                "is_valid": bool(rec["is_valid"]),
                "data_split": _classify_split(ts, train_end, val_end),
            }
        )

    _upsert_rows(
        session,
        HourlyConsumption.__table__,
        rows,
        conflict_cols=["timestamp"],
        update_cols=[
            "energy_kwh",
            "valid_minutes",
            "expected_minutes",
            "coverage_pct",
            "is_valid",
            "data_split",
        ],
        chunk_size=500,
    )
    return len(rows)


def seed_evaluations(session: Session, data_dir: Path) -> None:
    """Seed model_evaluations and evaluation_summaries idempotently."""
    comp_df = pd.read_csv(data_dir / "model_comparison.csv")
    with open(data_dir / "evaluation_report.json", "r", encoding="utf-8") as f:
        eval_report = json.load(f)
    with open(data_dir / "split_metadata.json", "r", encoding="utf-8") as f:
        split_meta = json.load(f)

    eval_rows: list[dict[str, Any]] = []
    for rec in comp_df.to_dict(orient="records"):
        eval_rows.append(
            {
                "model_name": str(rec["model"]),
                "horizon_hours": _parse_horizon_int(rec["horizon"]),
                "val_mae": float(rec["val_mae"]),
                "val_rmse": float(rec["val_rmse"]),
                "val_samples": int(rec["val_samples"]),
                "test_mae": float(rec["test_mae"]),
                "test_rmse": float(rec["test_rmse"]),
                "test_samples": int(rec["test_samples"]),
                "peak_mae": float(rec["peak_mae"]),
                "peak_rmse": float(rec["peak_rmse"]),
                "peak_samples": int(rec["peak_samples"]),
                "baseline_test_mae": float(rec["baseline_test_mae"]),
                "baseline_test_rmse": float(rec["baseline_test_rmse"]),
                "improvement_mae_pct": float(rec["improvement_mae_pct"]),
                "improvement_rmse_pct": float(rec["improvement_rmse_pct"]),
            }
        )

    _upsert_rows(
        session,
        ModelEvaluation.__table__,
        eval_rows,
        conflict_cols=["model_name", "horizon_hours"],
        update_cols=[
            "val_mae",
            "val_rmse",
            "val_samples",
            "test_mae",
            "test_rmse",
            "test_samples",
            "peak_mae",
            "peak_rmse",
            "peak_samples",
            "baseline_test_mae",
            "baseline_test_rmse",
            "improvement_mae_pct",
            "improvement_rmse_pct",
        ],
        chunk_size=100,
    )

    selected_model = eval_report["selected_model"]
    selection_criteria = eval_report["selection_criteria"]
    summary_rows: list[dict[str, Any]] = []
    for model_name, stats in eval_report["summary"].items():
        summary_rows.append(
            {
                "model_name": model_name,
                "overall_test_mae": float(stats["overall_test_mae"]),
                "overall_test_rmse": float(stats["overall_test_rmse"]),
                "overall_val_mae": float(stats["overall_val_mae"]),
                "overall_val_rmse": float(stats["overall_val_rmse"]),
                "peak_test_mae": float(stats["peak_test_mae"]),
                "peak_test_rmse": float(stats["peak_test_rmse"]),
                "avg_improvement_mae_pct": float(stats["avg_improvement_mae_pct"]),
                "avg_improvement_rmse_pct": float(stats["avg_improvement_rmse_pct"]),
                "is_selected": model_name == selected_model,
                "selection_criteria": selection_criteria,
                "split_metadata": split_meta,
            }
        )

    _upsert_rows(
        session,
        EvaluationSummary.__table__,
        summary_rows,
        conflict_cols=["model_name"],
        update_cols=[
            "overall_test_mae",
            "overall_test_rmse",
            "overall_val_mae",
            "overall_val_rmse",
            "peak_test_mae",
            "peak_test_rmse",
            "avg_improvement_mae_pct",
            "avg_improvement_rmse_pct",
            "is_selected",
            "selection_criteria",
            "split_metadata",
        ],
        chunk_size=10,
    )


def seed_initial_forecast(session: Session, data_dir: Path, *, force: bool = False) -> None:
    """Seed the pre-generated forecast_24h.csv run idempotently."""
    forecast_df = pd.read_csv(data_dir / "forecast_24h.csv")
    if forecast_df.empty:
        return

    origin_ts = datetime.fromisoformat(str(forecast_df["forecast_origin"].iloc[0]))
    model_name = str(forecast_df["model"].iloc[0])

    existing_run = session.scalar(
        select(ForecastRun).where(
            ForecastRun.source == "seeded",
            ForecastRun.model_name == model_name,
            ForecastRun.forecast_origin == origin_ts,
        )
    )
    if existing_run is not None:
        if not force:
            return
        session.delete(existing_run)
        session.flush()

    run = ForecastRun(
        model_name=model_name,
        forecast_origin=origin_ts,
        horizon_count=len(forecast_df),
        inference_time_ms=0.0,
        source="seeded",
    )
    for rec in forecast_df.to_dict(orient="records"):
        run.points.append(
            ForecastPoint(
                horizon_hours=_parse_horizon_int(rec["horizon"]),
                target_hour=datetime.fromisoformat(str(rec["target_hour"])),
                predicted_energy_kwh=float(rec["predicted_energy_kwh"]),
            )
        )
    session.add(run)


def seed_database(
    target_engine: Engine | None = None,
    data_dir: Path | None = None,
    *,
    force: bool = False,
) -> SeedSummary:
    """Initialize schema and idempotently seed all processed artifacts."""
    settings = get_settings()
    resolved_engine = target_engine or create_db_engine(settings.DATABASE_URL)
    resolved_data_dir = data_dir or settings.DATA_PROCESSED_DIR

    init_db(resolved_engine)

    with Session(resolved_engine) as session:
        upserted_consumption = seed_hourly_consumption(session, resolved_data_dir, force=force)
        seed_evaluations(session, resolved_data_dir)
        seed_initial_forecast(session, resolved_data_dir, force=force)
        session.commit()

        return SeedSummary(
            hourly_consumption_total=session.scalar(select(func.count()).select_from(HourlyConsumption)) or 0,
            hourly_consumption_inserted_or_updated=upserted_consumption,
            model_evaluations_total=session.scalar(select(func.count()).select_from(ModelEvaluation)) or 0,
            evaluation_summaries_total=session.scalar(select(func.count()).select_from(EvaluationSummary)) or 0,
            forecast_runs_total=session.scalar(select(func.count()).select_from(ForecastRun)) or 0,
            forecast_points_total=session.scalar(select(func.count()).select_from(ForecastPoint)) or 0,
        )


def main() -> None:
    parser = argparse.ArgumentParser(description="Idempotently seed PowerPulse PostgreSQL database.")
    parser.add_argument(
        "--force",
        action="store_true",
        help="Re-upsert hourly consumption rows and replace existing seeded forecast run.",
    )
    args = parser.parse_args()

    summary = seed_database(force=args.force)
    print("PowerPulse database seeding complete:")
    print(f"  hourly_consumption:   {summary.hourly_consumption_total:,} rows (upserted: {summary.hourly_consumption_inserted_or_updated:,})")
    print(f"  model_evaluations:    {summary.model_evaluations_total:,} rows")
    print(f"  evaluation_summaries: {summary.evaluation_summaries_total:,} rows")
    print(f"  forecast_runs:        {summary.forecast_runs_total:,} rows")
    print(f"  forecast_points:      {summary.forecast_points_total:,} rows")


if __name__ == "__main__":
    main()
