"""SQLAlchemy ORM models for PowerPulse PostgreSQL persistence."""

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    JSON,
    Boolean,
    CheckConstraint,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    SmallInteger,
    String,
    UniqueConstraint,
    Uuid,
    func,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base


class HourlyConsumption(Base):
    """Hourly aggregated electricity consumption from UCI household dataset.

    Timestamps are stored as naive TIMESTAMP WITHOUT TIME ZONE to preserve
    the exact original dataset timestamp semantics with zero timezone conversion.
    """

    __tablename__ = "hourly_consumption"
    __table_args__ = (
        Index("ix_hourly_consumption_valid_ts", "is_valid", "timestamp"),
        CheckConstraint("valid_minutes >= 0 AND valid_minutes <= 60", name="valid_minutes_range"),
        CheckConstraint("expected_minutes = 60", name="expected_minutes_60"),
        CheckConstraint("coverage_pct >= 0.0 AND coverage_pct <= 100.0", name="coverage_pct_range"),
        CheckConstraint("energy_kwh IS NULL OR energy_kwh >= 0.0", name="energy_non_negative"),
    )

    timestamp: Mapped[datetime] = mapped_column(DateTime(timezone=False), primary_key=True)
    energy_kwh: Mapped[float | None] = mapped_column(Float, nullable=True)
    valid_minutes: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    expected_minutes: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    coverage_pct: Mapped[float] = mapped_column(Float, nullable=False)
    is_valid: Mapped[bool] = mapped_column(Boolean, nullable=False)
    data_split: Mapped[str] = mapped_column(String(10), nullable=False)


class ModelEvaluation(Base):
    """Per-horizon evaluation metrics for RandomForest and GradientBoosting."""

    __tablename__ = "model_evaluations"
    __table_args__ = (
        UniqueConstraint("model_name", "horizon_hours", name="uq_model_evaluations_model_horizon"),
        CheckConstraint("horizon_hours >= 1 AND horizon_hours <= 24", name="horizon_range"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    model_name: Mapped[str] = mapped_column(String(32), nullable=False)
    horizon_hours: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    val_mae: Mapped[float] = mapped_column(Float, nullable=False)
    val_rmse: Mapped[float] = mapped_column(Float, nullable=False)
    val_samples: Mapped[int] = mapped_column(Integer, nullable=False)
    test_mae: Mapped[float] = mapped_column(Float, nullable=False)
    test_rmse: Mapped[float] = mapped_column(Float, nullable=False)
    test_samples: Mapped[int] = mapped_column(Integer, nullable=False)
    peak_mae: Mapped[float] = mapped_column(Float, nullable=False)
    peak_rmse: Mapped[float] = mapped_column(Float, nullable=False)
    peak_samples: Mapped[int] = mapped_column(Integer, nullable=False)
    baseline_test_mae: Mapped[float] = mapped_column(Float, nullable=False)
    baseline_test_rmse: Mapped[float] = mapped_column(Float, nullable=False)
    improvement_mae_pct: Mapped[float] = mapped_column(Float, nullable=False)
    improvement_rmse_pct: Mapped[float] = mapped_column(Float, nullable=False)


class EvaluationSummary(Base):
    """Overall model evaluation summary, model selection flag, and split metadata."""

    __tablename__ = "evaluation_summaries"

    model_name: Mapped[str] = mapped_column(String(32), primary_key=True)
    overall_test_mae: Mapped[float] = mapped_column(Float, nullable=False)
    overall_test_rmse: Mapped[float] = mapped_column(Float, nullable=False)
    overall_val_mae: Mapped[float] = mapped_column(Float, nullable=False)
    overall_val_rmse: Mapped[float] = mapped_column(Float, nullable=False)
    peak_test_mae: Mapped[float] = mapped_column(Float, nullable=False)
    peak_test_rmse: Mapped[float] = mapped_column(Float, nullable=False)
    avg_improvement_mae_pct: Mapped[float] = mapped_column(Float, nullable=False)
    avg_improvement_rmse_pct: Mapped[float] = mapped_column(Float, nullable=False)
    is_selected: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    selection_criteria: Mapped[str] = mapped_column(String(128), nullable=False)
    split_metadata: Mapped[dict[str, Any]] = mapped_column(
        JSON().with_variant(JSONB(), "postgresql"),
        nullable=False,
    )


class ForecastRun(Base):
    """Header record for a generated or seeded 24-hour forecast."""

    __tablename__ = "forecast_runs"

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    model_name: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    forecast_origin: Mapped[datetime] = mapped_column(DateTime(timezone=False), nullable=False, index=True)
    horizon_count: Mapped[int] = mapped_column(SmallInteger, nullable=False, default=24)
    inference_time_ms: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    source: Mapped[str] = mapped_column(String(32), nullable=False, default="api")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )

    points: Mapped[list["ForecastPoint"]] = relationship(
        back_populates="run",
        cascade="all, delete-orphan",
        order_by="ForecastPoint.horizon_hours",
    )


class ForecastPoint(Base):
    """Individual hourly horizon prediction belonging to a ForecastRun."""

    __tablename__ = "forecast_points"
    __table_args__ = (
        UniqueConstraint("run_id", "horizon_hours", name="uq_forecast_points_run_horizon"),
        CheckConstraint("horizon_hours >= 1 AND horizon_hours <= 24", name="point_horizon_range"),
        CheckConstraint("predicted_energy_kwh >= 0.0", name="predicted_energy_non_negative"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    run_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("forecast_runs.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    horizon_hours: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    target_hour: Mapped[datetime] = mapped_column(DateTime(timezone=False), nullable=False)
    predicted_energy_kwh: Mapped[float] = mapped_column(Float, nullable=False)

    run: Mapped["ForecastRun"] = relationship(back_populates="points")
