"""Tests for memory-bounded ModelRegistry."""

from pathlib import Path

from app.ml.feature_builder import get_feature_cols_for_horizon
from app.ml.model_registry import HORIZONS, SUPPORTED_MODELS, ModelRegistry


def test_preload_gb_and_lazy_bounded_rf_cache(ml_models_dir: Path) -> None:
    registry = ModelRegistry(ml_models_dir, preload_gb=True, rf_cache_max_size=3)
    status = registry.status()

    assert status["gb_loaded_count"] == 24
    assert status["rf_cached_count"] == 0
    assert status["rf_cache_max_size"] == 3

    # Lazy-load 4 RandomForest horizons and confirm LRU eviction caps cache at 3
    for h in (1, 6, 12, 24):
        entry = registry.get_model("RandomForest", h)
        assert entry.metadata["model_name"] == "RandomForest"
        assert entry.metadata["horizon"] == f"{h}h"

    post_status = registry.status()
    assert post_status["rf_cached_count"] == 3
    assert post_status["rf_cached_horizons"] == [6, 12, 24]


def test_all_48_model_metadata_feature_names_match(ml_models_dir: Path) -> None:
    registry = ModelRegistry(ml_models_dir, preload_gb=False, rf_cache_max_size=2)
    for model_name in SUPPORTED_MODELS:
        for h in HORIZONS:
            meta = registry.get_metadata(model_name, h)
            assert meta["feature_names"] == get_feature_cols_for_horizon(h)
