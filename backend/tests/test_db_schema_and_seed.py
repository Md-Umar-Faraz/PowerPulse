"""Tests for PostgreSQL ORM schema, constraints, and idempotent seeding."""

from datetime import datetime
from pathlib import Path

import pandas as pd
import pytest
from sqlalchemy import func, inspect, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.db.models import (
    EvaluationSummary,
    ForecastPoint,
    ForecastRun,
    HourlyConsumption,
    ModelEvaluation,
)
from app.db.seed import seed_database
from app.db.session import create_db_engine


def test_schema_tables_created(seeded_engine) -> None:
    inspector = inspect(seeded_engine)
    table_names = set(inspector.get_table_names())
    expected = {
        "hourly_consumption",
        "model_evaluations",
        "evaluation_summaries",
        "forecast_runs",
        "forecast_points",
    }
    assert expected.issubset(table_names)


def test_seeded_record_counts_and_integrity(db_session: Session, data_processed_dir: Path) -> None:
    total_hours = db_session.scalar(select(func.count()).select_from(HourlyConsumption))
    valid_hours = db_session.scalar(
        select(func.count()).select_from(HourlyConsumption).where(HourlyConsumption.is_valid.is_(True))
    )
    invalid_hours = db_session.scalar(
        select(func.count()).select_from(HourlyConsumption).where(HourlyConsumption.is_valid.is_(False))
    )
    null_energy_invalid = db_session.scalar(
        select(func.count())
        .select_from(HourlyConsumption)
        .where(HourlyConsumption.is_valid.is_(False), HourlyConsumption.energy_kwh.is_(None))
    )

    assert total_hours == 34589
    assert valid_hours == 34143
    assert invalid_hours == 446
    assert null_energy_invalid == 446

    # Verify split counts match split_metadata.json
    train_count = db_session.scalar(
        select(func.count()).select_from(HourlyConsumption).where(HourlyConsumption.data_split == "train")
    )
    val_count = db_session.scalar(
        select(func.count()).select_from(HourlyConsumption).where(HourlyConsumption.data_split == "val")
    )
    test_count = db_session.scalar(
        select(func.count()).select_from(HourlyConsumption).where(HourlyConsumption.data_split == "test")
    )
    assert (train_count, val_count, test_count) == (24212, 5188, 5189)

    # Verify naive timestamp preservation (no timezone conversion)
    min_ts = db_session.scalar(select(func.min(HourlyConsumption.timestamp)))
    max_ts = db_session.scalar(select(func.max(HourlyConsumption.timestamp)))
    assert min_ts == datetime(2006, 12, 16, 17, 0, 0)
    assert max_ts == datetime(2010, 11, 26, 21, 0, 0)
    assert min_ts.tzinfo is None

    # Model evaluations: 24 horizons x 2 models = 48
    eval_count = db_session.scalar(select(func.count()).select_from(ModelEvaluation))
    assert eval_count == 48

    # Evaluation summaries: 2 models, GradientBoosting selected
    summaries = db_session.scalars(select(EvaluationSummary)).all()
    assert len(summaries) == 2
    selected = [s.model_name for s in summaries if s.is_selected]
    assert selected == ["GradientBoosting"]

    # Initial seeded forecast run + 24 points match forecast_24h.csv
    runs = db_session.scalars(select(ForecastRun)).all()
    assert len(runs) == 1
    assert runs[0].model_name == "GradientBoosting"
    assert runs[0].forecast_origin == datetime(2010, 11, 26, 20, 0, 0)
    assert len(runs[0].points) == 24

    csv_forecast = pd.read_csv(data_processed_dir / "forecast_24h.csv")
    for idx, pt in enumerate(runs[0].points):
        assert pt.horizon_hours == idx + 1
        assert pt.predicted_energy_kwh == pytest.approx(float(csv_forecast.loc[idx, "predicted_energy_kwh"]), abs=1e-9)


def test_seeding_is_idempotent(seeded_engine, data_processed_dir: Path) -> None:
    summary = seed_database(target_engine=seeded_engine, data_dir=data_processed_dir, force=False)
    assert summary.hourly_consumption_total == 34589
    assert summary.hourly_consumption_inserted_or_updated == 0
    assert summary.model_evaluations_total == 48
    assert summary.evaluation_summaries_total == 2
    assert summary.forecast_runs_total == 1
    assert summary.forecast_points_total == 24


def test_constraints_and_cascade_delete(tmp_path: Path) -> None:
    db_file = tmp_path / "constraints.sqlite3"
    engine = create_db_engine(f"sqlite+pysqlite:///{db_file}")
    from app.db.session import init_db

    init_db(engine)

    with Session(engine) as session:
        # Negative energy must fail check constraint
        session.add(
            HourlyConsumption(
                timestamp=datetime(2010, 1, 1, 0, 0, 0),
                energy_kwh=-1.0,
                valid_minutes=60,
                expected_minutes=60,
                coverage_pct=100.0,
                is_valid=True,
                data_split="val",
            )
        )
        with pytest.raises(IntegrityError):
            session.commit()
        session.rollback()

        # Cascade delete removes ForecastPoints when ForecastRun is deleted
        run = ForecastRun(
            model_name="GradientBoosting",
            forecast_origin=datetime(2010, 11, 26, 20, 0, 0),
            horizon_count=1,
            inference_time_ms=1.2,
            source="test",
        )
        run.points.append(
            ForecastPoint(
                horizon_hours=1,
                target_hour=datetime(2010, 11, 26, 21, 0, 0),
                predicted_energy_kwh=1.5,
            )
        )
        session.add(run)
        session.commit()
        run_id = run.id

        assert session.scalar(select(func.count()).select_from(ForecastPoint)) == 1
        session.delete(session.get(ForecastRun, run_id))
        session.commit()
        assert session.scalar(select(func.count()).select_from(ForecastPoint)) == 0

    engine.dispose()


def test_postgres_engine_pool_resilience_settings(monkeypatch: pytest.MonkeyPatch) -> None:
    pg_url = "postgresql+psycopg://powerpulse:secret@localhost:5432/powerpulse?sslmode=require"
    pg_engine = create_db_engine(pg_url)
    try:
        assert pg_engine.pool._pre_ping is True
        assert pg_engine.pool._recycle == 240
        assert pg_engine.pool._timeout == 15
        assert pg_engine.pool.size() == 5
        assert pg_engine.pool._max_overflow == 5
    finally:
        pg_engine.dispose()

    # Verify default leaves prepare_threshold unset, while DB_DISABLE_PREPARED_STATEMENTS sets None
    import app.db.session as session_mod
    from app.core.config import get_settings

    captured_calls: list[dict[str, object]] = []
    real_create_engine = session_mod.create_engine

    def _capturing_create_engine(url: str, **kwargs):
        captured_calls.append({"url": url, **kwargs})
        return real_create_engine(url, **kwargs)

    monkeypatch.setattr(session_mod, "create_engine", _capturing_create_engine)
    monkeypatch.delenv("DB_DISABLE_PREPARED_STATEMENTS", raising=False)
    get_settings.cache_clear()
    try:
        e_default = session_mod.create_db_engine(pg_url)
        e_default.dispose()
        assert "prepare_threshold" not in captured_calls[-1]["connect_args"]
        assert captured_calls[-1]["connect_args"]["connect_timeout"] == 10

        monkeypatch.setenv("DB_DISABLE_PREPARED_STATEMENTS", "true")
        get_settings.cache_clear()
        e_neon = session_mod.create_db_engine(pg_url)
        e_neon.dispose()
        assert captured_calls[-1]["connect_args"]["prepare_threshold"] is None
        assert captured_calls[-1]["connect_args"]["connect_timeout"] == 10
        assert captured_calls[-1]["pool_pre_ping"] is True
        assert captured_calls[-1]["pool_recycle"] == 240
        assert captured_calls[-1]["pool_size"] == 5
        assert captured_calls[-1]["max_overflow"] == 5
    finally:
        get_settings.cache_clear()
