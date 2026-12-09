"""Feature parity tests comparing DB-backed feature_builder against hourly_features.csv."""

import warnings
from datetime import datetime
from pathlib import Path

import pandas as pd
import pytest
from sqlalchemy import delete
from sqlalchemy.orm import Session

from app.core.exceptions import InsufficientHistoryError, OriginNotFoundError
from app.db.models import HourlyConsumption
from app.ml.feature_builder import (
    build_all_horizon_features_from_db,
    get_feature_cols_for_horizon,
)
from app.ml.model_registry import ModelRegistry


@pytest.fixture(scope="module")
def reference_features_df(data_processed_dir: Path) -> pd.DataFrame:
    return pd.read_csv(data_processed_dir / "hourly_features.csv", index_col=0, parse_dates=True)


def test_feature_parity_with_hourly_features_csv(
    db_session: Session,
    reference_features_df: pd.DataFrame,
) -> None:
    """Verify computed 19 features across all 24 horizons match hourly_features.csv within 1e-9."""
    test_origins = [
        datetime(2006, 12, 23, 17, 0, 0),  # First valid 168h window in dataset (idx 168)
        datetime(2009, 9, 20, 12, 0, 0),   # Train split end
        datetime(2010, 4, 24, 16, 0, 0),   # Val split end
        datetime(2010, 11, 26, 20, 0, 0),  # Latest valid forecast origin
    ]

    for origin in test_origins:
        horizon_frames = build_all_horizon_features_from_db(db_session, origin)
        assert len(horizon_frames) == 24

        ref_row = reference_features_df.loc[pd.Timestamp(origin)]
        for h, X_df in horizon_frames.items():
            cols = get_feature_cols_for_horizon(h)
            assert list(X_df.columns) == cols
            assert X_df.shape == (1, 19)
            for col in cols:
                actual_val = float(X_df.iloc[0][col])
                expected_val = float(ref_row[col])
                assert actual_val == pytest.approx(expected_val, abs=1e-9), (
                    f"Mismatch at {origin} horizon {h}h col={col}: {actual_val} vs {expected_val}"
                )


def test_inference_parity_with_forecast_24h_csv(
    db_session: Session,
    data_processed_dir: Path,
    ml_models_dir: Path,
) -> None:
    """Verify GradientBoosting predictions from DB features match forecast_24h.csv with zero warnings."""
    origin = datetime(2010, 11, 26, 20, 0, 0)
    horizon_frames = build_all_horizon_features_from_db(db_session, origin)
    registry = ModelRegistry(ml_models_dir, preload_gb=True, rf_cache_max_size=2)
    expected_df = pd.read_csv(data_processed_dir / "forecast_24h.csv")

    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        for h in range(1, 25):
            entry = registry.get_model("GradientBoosting", h)
            pred = float(entry.model.predict(horizon_frames[h])[0])
            expected = float(expected_df.loc[h - 1, "predicted_energy_kwh"])
            assert pred == pytest.approx(expected, abs=1e-9)

    feature_name_warnings = [w for w in caught if "feature names" in str(w.message).lower()]
    assert feature_name_warnings == []


def test_insufficient_history_and_gap_detection(seeded_engine) -> None:
    """Ensure invalid hours, missing timestamps (gaps), and unknown origins fail explicitly."""
    with Session(seeded_engine) as session:
        # Unknown timestamp -> 404 OriginNotFoundError
        with pytest.raises(OriginNotFoundError):
            build_all_horizon_features_from_db(session, datetime(2020, 1, 1, 0, 0, 0))

        # Invalid hour (coverage 5%, energy_kwh IS NULL) -> 422 InsufficientHistoryError
        with pytest.raises(InsufficientHistoryError):
            build_all_horizon_features_from_db(session, datetime(2010, 11, 26, 21, 0, 0))

        # Too early in dataset (< 168 valid hours) -> 422 InsufficientHistoryError
        with pytest.raises(InsufficientHistoryError):
            build_all_horizon_features_from_db(session, datetime(2006, 12, 23, 16, 0, 0))

    # Simulate a missing timestamp row inside [T - 167h .. T] even though >168 earlier rows exist
    from app.db.session import create_db_engine
    from app.db.seed import seed_database
    import tempfile

    with tempfile.TemporaryDirectory() as tmpdir:
        db_path = Path(tmpdir) / "gap_test.sqlite3"
        gap_engine = create_db_engine(f"sqlite+pysqlite:///{db_path}")
        seed_database(target_engine=gap_engine)
        with Session(gap_engine) as session:
            # Delete a single hour 50 hours before 2010-11-26 20:00:00
            gap_ts = datetime(2010, 11, 24, 18, 0, 0)
            session.execute(delete(HourlyConsumption).where(HourlyConsumption.timestamp == gap_ts))
            session.commit()

            with pytest.raises(InsufficientHistoryError):
                build_all_horizon_features_from_db(session, datetime(2010, 11, 26, 20, 0, 0))
        gap_engine.dispose()
