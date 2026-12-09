"""Baseline schema matching existing PowerPulse 5 PostgreSQL tables.

Revision ID: 0001_baseline
Revises:
Create Date: 2026-12-09
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision: str = "0001_baseline"
down_revision: Union[str, Sequence[str], None] = None
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "hourly_consumption",
        sa.Column("timestamp", sa.DateTime(timezone=False), nullable=False),
        sa.Column("energy_kwh", sa.Float(), nullable=True),
        sa.Column("valid_minutes", sa.SmallInteger(), nullable=False),
        sa.Column("expected_minutes", sa.SmallInteger(), nullable=False),
        sa.Column("coverage_pct", sa.Float(), nullable=False),
        sa.Column("is_valid", sa.Boolean(), nullable=False),
        sa.Column("data_split", sa.String(length=10), nullable=False),
        sa.CheckConstraint("valid_minutes >= 0 AND valid_minutes <= 60", name="ck_hourly_consumption_valid_minutes_range"),
        sa.CheckConstraint("expected_minutes = 60", name="ck_hourly_consumption_expected_minutes_60"),
        sa.CheckConstraint("coverage_pct >= 0.0 AND coverage_pct <= 100.0", name="ck_hourly_consumption_coverage_pct_range"),
        sa.CheckConstraint("energy_kwh IS NULL OR energy_kwh >= 0.0", name="ck_hourly_consumption_energy_non_negative"),
        sa.PrimaryKeyConstraint("timestamp", name="pk_hourly_consumption"),
    )
    op.create_index("ix_hourly_consumption_valid_ts", "hourly_consumption", ["is_valid", "timestamp"], unique=False)

    op.create_table(
        "model_evaluations",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("model_name", sa.String(length=32), nullable=False),
        sa.Column("horizon_hours", sa.SmallInteger(), nullable=False),
        sa.Column("val_mae", sa.Float(), nullable=False),
        sa.Column("val_rmse", sa.Float(), nullable=False),
        sa.Column("val_samples", sa.Integer(), nullable=False),
        sa.Column("test_mae", sa.Float(), nullable=False),
        sa.Column("test_rmse", sa.Float(), nullable=False),
        sa.Column("test_samples", sa.Integer(), nullable=False),
        sa.Column("peak_mae", sa.Float(), nullable=False),
        sa.Column("peak_rmse", sa.Float(), nullable=False),
        sa.Column("peak_samples", sa.Integer(), nullable=False),
        sa.Column("baseline_test_mae", sa.Float(), nullable=False),
        sa.Column("baseline_test_rmse", sa.Float(), nullable=False),
        sa.Column("improvement_mae_pct", sa.Float(), nullable=False),
        sa.Column("improvement_rmse_pct", sa.Float(), nullable=False),
        sa.CheckConstraint("horizon_hours >= 1 AND horizon_hours <= 24", name="ck_model_evaluations_horizon_range"),
        sa.PrimaryKeyConstraint("id", name="pk_model_evaluations"),
        sa.UniqueConstraint("model_name", "horizon_hours", name="uq_model_evaluations_model_horizon"),
    )

    op.create_table(
        "evaluation_summaries",
        sa.Column("model_name", sa.String(length=32), nullable=False),
        sa.Column("overall_test_mae", sa.Float(), nullable=False),
        sa.Column("overall_test_rmse", sa.Float(), nullable=False),
        sa.Column("overall_val_mae", sa.Float(), nullable=False),
        sa.Column("overall_val_rmse", sa.Float(), nullable=False),
        sa.Column("peak_test_mae", sa.Float(), nullable=False),
        sa.Column("peak_test_rmse", sa.Float(), nullable=False),
        sa.Column("avg_improvement_mae_pct", sa.Float(), nullable=False),
        sa.Column("avg_improvement_rmse_pct", sa.Float(), nullable=False),
        sa.Column("is_selected", sa.Boolean(), nullable=False),
        sa.Column("selection_criteria", sa.String(length=128), nullable=False),
        sa.Column(
            "split_metadata",
            sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), "postgresql"),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("model_name", name="pk_evaluation_summaries"),
    )

    op.create_table(
        "forecast_runs",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("model_name", sa.String(length=32), nullable=False),
        sa.Column("forecast_origin", sa.DateTime(timezone=False), nullable=False),
        sa.Column("horizon_count", sa.SmallInteger(), nullable=False),
        sa.Column("inference_time_ms", sa.Float(), nullable=False),
        sa.Column("source", sa.String(length=32), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("CURRENT_TIMESTAMP"), nullable=False),
        sa.PrimaryKeyConstraint("id", name="pk_forecast_runs"),
    )
    op.create_index("ix_forecast_runs_forecast_origin", "forecast_runs", ["forecast_origin"], unique=False)
    op.create_index("ix_forecast_runs_model_name", "forecast_runs", ["model_name"], unique=False)

    op.create_table(
        "forecast_points",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("run_id", sa.Uuid(), nullable=False),
        sa.Column("horizon_hours", sa.SmallInteger(), nullable=False),
        sa.Column("target_hour", sa.DateTime(timezone=False), nullable=False),
        sa.Column("predicted_energy_kwh", sa.Float(), nullable=False),
        sa.CheckConstraint("horizon_hours >= 1 AND horizon_hours <= 24", name="ck_forecast_points_point_horizon_range"),
        sa.CheckConstraint("predicted_energy_kwh >= 0.0", name="ck_forecast_points_predicted_energy_non_negative"),
        sa.ForeignKeyConstraint(["run_id"], ["forecast_runs.id"], name="fk_forecast_points_run_id_forecast_runs", ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id", name="pk_forecast_points"),
        sa.UniqueConstraint("run_id", "horizon_hours", name="uq_forecast_points_run_horizon"),
    )
    op.create_index("ix_forecast_points_run_id", "forecast_points", ["run_id"], unique=False)


def downgrade() -> None:
    op.drop_index("ix_forecast_points_run_id", table_name="forecast_points")
    op.drop_table("forecast_points")
    op.drop_index("ix_forecast_runs_model_name", table_name="forecast_runs")
    op.drop_index("ix_forecast_runs_forecast_origin", table_name="forecast_runs")
    op.drop_table("forecast_runs")
    op.drop_table("evaluation_summaries")
    op.drop_table("model_evaluations")
    op.drop_index("ix_hourly_consumption_valid_ts", table_name="hourly_consumption")
    op.drop_table("hourly_consumption")
