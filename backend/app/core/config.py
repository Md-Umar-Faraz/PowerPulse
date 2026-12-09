"""Application settings loaded from environment variables."""

from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


# PowerPulse/backend/app/core/config.py -> parents[3] is PowerPulse/
PROJECT_ROOT = Path(__file__).resolve().parents[3]


class Settings(BaseSettings):
    """Runtime settings for the PowerPulse backend."""

    model_config = SettingsConfigDict(
        env_file=(".env", str(PROJECT_ROOT / "config" / ".env")),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    APP_NAME: str = "PowerPulse API"
    APP_VERSION: str = "0.1.0"
    API_V1_PREFIX: str = "/api/v1"

    DATABASE_URL: str = "postgresql+psycopg://powerpulse:powerpulse@localhost:5432/powerpulse"

    DATA_PROCESSED_DIR: Path = PROJECT_ROOT / "data" / "processed"
    ML_MODELS_DIR: Path = PROJECT_ROOT / "ml" / "models"

    DEFAULT_MODEL: Literal["auto", "GradientBoosting", "RandomForest"] = "auto"
    PRELOAD_GRADIENT_BOOSTING: bool = True
    RF_CACHE_MAX_SIZE: int = Field(default=3, ge=1, le=24)

    CORS_ORIGINS: list[str] = [
        "http://localhost:5173",
        "http://localhost:3000",
        "http://localhost:8080",
    ]
    LOG_LEVEL: str = "INFO"

    @field_validator("DATA_PROCESSED_DIR", "ML_MODELS_DIR", mode="before")
    @classmethod
    def _resolve_path(cls, value: str | Path) -> Path:
        path = Path(value)
        if not path.is_absolute():
            path = (PROJECT_ROOT / path).resolve()
        return path


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Return cached application settings."""
    return Settings()
