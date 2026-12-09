"""FastAPI dependency injection helpers."""

from fastapi import Request

from app.core.exceptions import ModelArtifactError
from app.ml.model_registry import ModelRegistry


def get_model_registry(request: Request) -> ModelRegistry:
    """Retrieve the initialized ModelRegistry from application state."""
    registry = getattr(request.app.state, "model_registry", None)
    if registry is None:
        raise ModelArtifactError("ML model registry is not initialized.")
    return registry
