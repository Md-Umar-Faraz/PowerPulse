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


def test_gb_only_mode_validates_all_48_metadata_without_rf_binaries(
    ml_models_dir: Path,
    tmp_path: Path,
) -> None:
    import shutil
    import pytest
    from app.core.config import Settings
    from app.core.exceptions import InvalidModelError

    for h in HORIZONS:
        shutil.copy2(ml_models_dir / f"GradientBoosting_horizon_{h}h.joblib", tmp_path)
        shutil.copy2(ml_models_dir / f"GradientBoosting_horizon_{h}h_meta.json", tmp_path)
        shutil.copy2(ml_models_dir / f"RandomForest_horizon_{h}h_meta.json", tmp_path)

    registry = ModelRegistry(
        tmp_path,
        preload_gb=True,
        rf_cache_max_size=3,
        enabled_models=["GradientBoosting"],
    )
    assert registry.validate_all_artifacts() == {"validated_artifacts": 48}

    status = registry.status()
    assert status["supported_models"] == ["GradientBoosting"]
    assert status["gb_loaded_count"] == 24
    assert status["rf_cached_count"] == 0
    assert registry.get_metadata("RandomForest", 1)["model_name"] == "RandomForest"
    assert registry.get_model("GradientBoosting", 1).metadata["horizon"] == "1h"

    with pytest.raises(InvalidModelError, match="disabled"):
        registry.get_model("RandomForest", 1)

    settings_csv = Settings(_env_file=None, ENABLED_FORECAST_MODELS="GradientBoosting")
    assert settings_csv.ENABLED_FORECAST_MODELS == ["GradientBoosting"]

    with pytest.raises(ValueError, match="must be enabled"):
        Settings(_env_file=None, ENABLED_FORECAST_MODELS=["GradientBoosting"], DEFAULT_MODEL="RandomForest")


def test_enabled_forecast_models_env_parsing_and_rf_only_registry(
    ml_models_dir: Path,
    tmp_path: Path,
    monkeypatch,
) -> None:
    """Verify real EnvSettingsSource parsing for single, CSV, JSON, invalid, and RF-only configs."""
    import shutil
    import pytest
    from pydantic import ValidationError
    from app.core.config import Settings
    from app.core.exceptions import InvalidModelError

    monkeypatch.delenv("ENABLED_FORECAST_MODELS", raising=False)
    monkeypatch.delenv("DEFAULT_MODEL", raising=False)
    assert Settings(_env_file=None).ENABLED_FORECAST_MODELS == ["GradientBoosting", "RandomForest"]

    for raw_val, expected in (
        ("GradientBoosting", ["GradientBoosting"]),
        ("GradientBoosting,RandomForest", ["GradientBoosting", "RandomForest"]),
        ('["GradientBoosting"]', ["GradientBoosting"]),
        ('["GradientBoosting","RandomForest"]', ["GradientBoosting", "RandomForest"]),
        ("GradientBoosting,GradientBoosting", ["GradientBoosting"]),
        ('["RandomForest", "GradientBoosting", "RandomForest"]', ["RandomForest", "GradientBoosting"]),
    ):
        monkeypatch.setenv("ENABLED_FORECAST_MODELS", raw_val)
        parsed = Settings(_env_file=None)
        assert parsed.ENABLED_FORECAST_MODELS == expected

    # With env_ignore_empty=True, empty env var falls back cleanly to the both-model default,
    # whereas whitespace-only or explicit empty strings/arrays are rejected cleanly.
    monkeypatch.setenv("ENABLED_FORECAST_MODELS", "")
    assert Settings(_env_file=None).ENABLED_FORECAST_MODELS == ["GradientBoosting", "RandomForest"]

    with pytest.raises(ValidationError, match="at least one model family"):
        Settings(_env_file=None, ENABLED_FORECAST_MODELS="")

    for invalid_env, pattern in (
        ("   ", "at least one model family"),
        ("[]", "at least one model family"),
        ("[not-valid-json", "valid JSON list"),
        ('["GradientBoosting"', "valid JSON list"),
        ("XGBoost", "Unsupported model"),
        ("GradientBoosting,XGBoost", "Unsupported model"),
    ):
        monkeypatch.setenv("ENABLED_FORECAST_MODELS", invalid_env)
        with pytest.raises(ValidationError, match=pattern):
            Settings(_env_file=None)

    monkeypatch.setenv("ENABLED_FORECAST_MODELS", "RandomForest")
    rf_settings = Settings(_env_file=None)
    assert rf_settings.ENABLED_FORECAST_MODELS == ["RandomForest"]
    assert rf_settings.DEFAULT_MODEL == "auto"

    monkeypatch.setenv("DEFAULT_MODEL", "GradientBoosting")
    with pytest.raises(ValidationError, match="must be enabled"):
        Settings(_env_file=None)
    monkeypatch.delenv("DEFAULT_MODEL", raising=False)

    rf_only_dir = tmp_path / "rf_only_models"
    rf_only_dir.mkdir()
    for h in HORIZONS:
        shutil.copy2(ml_models_dir / f"RandomForest_horizon_{h}h.joblib", rf_only_dir)
        shutil.copy2(ml_models_dir / f"RandomForest_horizon_{h}h_meta.json", rf_only_dir)
        shutil.copy2(ml_models_dir / f"GradientBoosting_horizon_{h}h_meta.json", rf_only_dir)

    registry = ModelRegistry(
        rf_only_dir,
        preload_gb=True,
        rf_cache_max_size=2,
        enabled_models=rf_settings.ENABLED_FORECAST_MODELS,
    )
    assert registry.validate_all_artifacts() == {"validated_artifacts": 48}
    status = registry.status()
    assert status["supported_models"] == ["RandomForest"]
    assert status["gb_loaded_count"] == 0
    assert registry.get_model("RandomForest", 1).metadata["model_name"] == "RandomForest"
    with pytest.raises(InvalidModelError, match="disabled"):
        registry.get_model("GradientBoosting", 1)
