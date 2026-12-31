"""Thread-safe, memory-bounded ML model registry for PowerPulse.

- Preloads all 24 GradientBoosting models (~9.8 MB total on disk).
- Loads RandomForest models (~769.5 MB total across 24 horizons) lazily into
  a bounded LRU cache (default max size: 3) to keep backend memory footprint low.
- Never modifies or retrains any model files.
"""

from __future__ import annotations

import ctypes
import json
import threading
import time
from collections import OrderedDict
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import joblib

from app.core.exceptions import (
    ClientDisconnectedError,
    InvalidModelError,
    ModelArtifactError,
    ModelBusyError,
)


SUPPORTED_MODELS = ("GradientBoosting", "RandomForest")
HORIZONS = tuple(range(1, 25))


def _load_malloc_trim() -> Callable[[int], int] | None:
    """Return Linux/glibc malloc_trim(0) handle when available, else None."""
    try:
        libc = ctypes.CDLL("libc.so.6")
        fn = libc.malloc_trim
        fn.argtypes = [ctypes.c_size_t]
        fn.restype = ctypes.c_int
        return fn
    except Exception:
        return None


_MALLOC_TRIM = _load_malloc_trim()


@dataclass(frozen=True)
class LoadedModelEntry:
    """Loaded sklearn regressor paired with its metadata."""

    model: Any
    metadata: dict[str, Any]


class ModelRegistry:
    """Manages read-only access to the 48 serialized horizon models."""

    def __init__(
        self,
        models_dir: Path,
        *,
        preload_gb: bool = True,
        rf_cache_max_size: int = 3,
        enabled_models: tuple[str, ...] | list[str] | None = None,
        rf_max_concurrent: int = 1,
        rf_max_queued: int = 1,
        rf_memory_trim_interval: int = 4,
        rf_queue_wait_timeout_seconds: float = 45.0,
    ) -> None:
        if not 1 <= rf_cache_max_size <= 24:
            raise ValueError("rf_cache_max_size must be between 1 and 24")
        if rf_max_concurrent < 1:
            raise ValueError("rf_max_concurrent must be at least 1")
        if rf_max_queued < 0:
            raise ValueError("rf_max_queued must be non-negative")
        if rf_memory_trim_interval < 0:
            raise ValueError("rf_memory_trim_interval must be non-negative")
        if rf_queue_wait_timeout_seconds <= 0:
            raise ValueError("rf_queue_wait_timeout_seconds must be positive")

        if enabled_models is None:
            resolved_enabled = SUPPORTED_MODELS
        else:
            deduped: list[str] = []
            for name in enabled_models:
                if name not in SUPPORTED_MODELS:
                    raise InvalidModelError(
                        f"Unsupported model '{name}'. Expected one of {SUPPORTED_MODELS}."
                    )
                if name not in deduped:
                    deduped.append(name)
            if not deduped:
                raise ValueError("enabled_models must contain at least one model family")
            resolved_enabled = tuple(deduped)

        self.models_dir = Path(models_dir)
        self.preload_gb = preload_gb
        self.rf_cache_max_size = rf_cache_max_size
        self.enabled_models: tuple[str, ...] = resolved_enabled
        self.rf_max_concurrent = rf_max_concurrent
        self.rf_max_queued = rf_max_queued
        self.rf_memory_trim_interval = rf_memory_trim_interval
        self.rf_queue_wait_timeout_seconds = rf_queue_wait_timeout_seconds

        # Lock hierarchy: _rf_exec_semaphore -> _rf_load_lock -> _lock.
        # _rf_queue_lock is a leaf lock protecting _rf_in_flight only.
        self._lock = threading.RLock()
        self._rf_load_lock = threading.Lock()
        self._rf_queue_lock = threading.Lock()
        self._rf_exec_semaphore = threading.BoundedSemaphore(rf_max_concurrent)
        self._rf_in_flight = 0
        self._rf_max_in_flight = rf_max_concurrent + rf_max_queued
        self._rf_eviction_count = 0

        self._gb_models: dict[int, LoadedModelEntry] = {}
        self._rf_cache: OrderedDict[int, LoadedModelEntry] = OrderedDict()
        self._metadata_cache: dict[tuple[str, int], dict[str, Any]] = {}

        if preload_gb and "GradientBoosting" in self.enabled_models:
            self.preload_gradient_boosting()

    @staticmethod
    def trim_memory() -> bool:
        """Ask glibc to release free heap arenas back to the OS on Linux."""
        if _MALLOC_TRIM is None:
            return False
        try:
            return bool(_MALLOC_TRIM(0))
        except Exception:
            return False

    @contextmanager
    def rf_execution_slot(
        self,
        *,
        cancel_check: Callable[[], bool] | None = None,
    ) -> Iterator[None]:
        """Bound concurrent and queued RandomForest forecast runs without blocking GradientBoosting."""
        if cancel_check is not None and cancel_check():
            raise ClientDisconnectedError("Forecast request was cancelled by the client.")

        with self._rf_queue_lock:
            if self._rf_in_flight >= self._rf_max_in_flight:
                raise ModelBusyError(
                    "RandomForest forecasting is currently at capacity. Please retry shortly or select GradientBoosting.",
                    details={
                        "retry_after_seconds": 15,
                        "max_concurrent": self.rf_max_concurrent,
                        "max_queued": self.rf_max_queued,
                    },
                )
            self._rf_in_flight += 1

        acquired = False
        try:
            deadline = time.monotonic() + self.rf_queue_wait_timeout_seconds
            while not self._rf_exec_semaphore.acquire(timeout=0.25):
                if cancel_check is not None and cancel_check():
                    raise ClientDisconnectedError("Forecast request was cancelled by the client.")
                if time.monotonic() >= deadline:
                    raise ModelBusyError(
                        "RandomForest forecasting queue wait timed out. Please retry shortly or select GradientBoosting.",
                        details={
                            "retry_after_seconds": 15,
                            "max_concurrent": self.rf_max_concurrent,
                            "max_queued": self.rf_max_queued,
                        },
                    )
            acquired = True
            if cancel_check is not None and cancel_check():
                raise ClientDisconnectedError("Forecast request was cancelled by the client.")
            yield
        finally:
            if acquired:
                self._rf_exec_semaphore.release()
                if self.rf_memory_trim_interval > 0:
                    self.trim_memory()
            with self._rf_queue_lock:
                self._rf_in_flight -= 1

    def _artifact_paths(self, model_name: str, horizon: int) -> tuple[Path, Path]:
        if model_name not in SUPPORTED_MODELS:
            raise InvalidModelError(
                f"Unsupported model '{model_name}'. Expected one of {SUPPORTED_MODELS}."
            )
        if horizon not in HORIZONS:
            raise ValueError(f"Horizon must be between 1 and 24, got {horizon}.")

        model_path = self.models_dir / f"{model_name}_horizon_{horizon}h.joblib"
        meta_path = self.models_dir / f"{model_name}_horizon_{horizon}h_meta.json"
        return model_path, meta_path

    def get_metadata(self, model_name: str, horizon: int) -> dict[str, Any]:
        """Load and cache model metadata JSON without loading the .joblib binary."""
        key = (model_name, horizon)
        with self._lock:
            if key in self._metadata_cache:
                return self._metadata_cache[key]

        _, meta_path = self._artifact_paths(model_name, horizon)
        if not meta_path.exists():
            raise ModelArtifactError(f"Missing model metadata file: {meta_path}")

        with open(meta_path, "r", encoding="utf-8") as f:
            meta = json.load(f)

        if "feature_names" not in meta or not meta["feature_names"]:
            raise ModelArtifactError(f"Invalid metadata (missing feature_names): {meta_path}")

        with self._lock:
            self._metadata_cache[key] = meta
        return meta

    def _load_entry(self, model_name: str, horizon: int) -> LoadedModelEntry:
        model_path, _ = self._artifact_paths(model_name, horizon)
        if not model_path.exists():
            raise ModelArtifactError(f"Missing model artifact: {model_path}")

        meta = self.get_metadata(model_name, horizon)
        model = joblib.load(model_path)
        return LoadedModelEntry(model=model, metadata=meta)

    def preload_gradient_boosting(self) -> int:
        """Eagerly load all 24 GradientBoosting models into memory when enabled."""
        if "GradientBoosting" not in self.enabled_models:
            return 0
        with self._lock:
            for h in HORIZONS:
                if h not in self._gb_models:
                    self._gb_models[h] = self._load_entry("GradientBoosting", h)
            return len(self._gb_models)

    def get_model(self, model_name: str, horizon: int) -> LoadedModelEntry:
        """Retrieve a model and metadata; GradientBoosting is preloaded, RandomForest is LRU-cached."""
        if model_name not in SUPPORTED_MODELS:
            raise InvalidModelError(
                f"Unsupported model '{model_name}'. Expected one of {SUPPORTED_MODELS}."
            )
        if model_name not in self.enabled_models:
            raise InvalidModelError(
                f"Model '{model_name}' is disabled in this deployment. "
                f"Enabled models: {', '.join(self.enabled_models)}."
            )
        if horizon not in HORIZONS:
            raise ValueError(f"Horizon must be between 1 and 24, got {horizon}.")

        if model_name == "GradientBoosting":
            with self._lock:
                if horizon not in self._gb_models:
                    self._gb_models[horizon] = self._load_entry("GradientBoosting", horizon)
                return self._gb_models[horizon]

        # RandomForest: bounded LRU cache with serialized miss loading and evict-before-load
        with self._lock:
            if horizon in self._rf_cache:
                self._rf_cache.move_to_end(horizon)
                return self._rf_cache[horizon]

        with self._rf_load_lock:
            evicted_entries: list[LoadedModelEntry] = []
            with self._lock:
                if horizon in self._rf_cache:
                    self._rf_cache.move_to_end(horizon)
                    return self._rf_cache[horizon]
                while len(self._rf_cache) >= self.rf_cache_max_size:
                    _, old_entry = self._rf_cache.popitem(last=False)
                    evicted_entries.append(old_entry)

            had_eviction = bool(evicted_entries)
            evicted_entries.clear()
            del evicted_entries
            if had_eviction and self.rf_memory_trim_interval > 0:
                self._rf_eviction_count += 1
                if self._rf_eviction_count % self.rf_memory_trim_interval == 0:
                    self.trim_memory()

            entry = self._load_entry("RandomForest", horizon)
            with self._lock:
                while len(self._rf_cache) >= self.rf_cache_max_size:
                    self._rf_cache.popitem(last=False)
                self._rf_cache[horizon] = entry
                return entry

    def validate_all_artifacts(self) -> dict[str, int]:
        """Validate metadata for all 48 horizons and .joblib binaries for enabled model families.

        Does NOT load RandomForest .joblib binaries into memory (preserves lazy LRU cache
        and allows GradientBoosting-only operation without RandomForest binaries on disk).
        """
        from app.ml.feature_builder import get_feature_cols_for_horizon

        validated = 0
        for model_name in SUPPORTED_MODELS:
            require_binary = model_name in self.enabled_models
            for h in HORIZONS:
                model_path, _ = self._artifact_paths(model_name, h)
                if require_binary and not model_path.exists():
                    raise ModelArtifactError(f"Missing model artifact: {model_path.name}")
                meta = self.get_metadata(model_name, h)
                expected_cols = get_feature_cols_for_horizon(h)
                if meta.get("feature_names") != expected_cols:
                    raise ModelArtifactError(
                        f"Feature schema mismatch in {model_name} horizon {h}h metadata."
                    )
                validated += 1
        return {"validated_artifacts": validated}

    def status(self) -> dict[str, Any]:
        """Return loaded model counts and cache configuration."""
        with self._lock:
            return {
                "models_dir": str(self.models_dir),
                "supported_models": list(self.enabled_models),
                "gb_loaded_count": len(self._gb_models),
                "rf_cached_count": len(self._rf_cache),
                "rf_cached_horizons": list(self._rf_cache.keys()),
                "rf_cache_max_size": self.rf_cache_max_size,
            }
