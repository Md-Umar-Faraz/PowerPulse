"""Application settings loaded from environment variables."""

import hmac
import ipaddress
import json
import secrets
from functools import lru_cache
from pathlib import Path
from typing import Annotated, Literal
from urllib.parse import urlsplit

from pydantic import Field, field_validator, model_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict


# PowerPulse/backend/app/core/config.py -> parents[3] is PowerPulse/
PROJECT_ROOT = Path(__file__).resolve().parents[3]


def normalize_database_url(value: str, *, field_name: str = "DATABASE_URL") -> str:
    """Normalize PostgreSQL URLs to postgresql+psycopg:// without exposing credentials on error."""
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{field_name} must be a non-empty connection string.")

    raw = value.strip()
    if (
        raw.startswith("sqlite:///")
        or raw.startswith("sqlite:///:memory:")
        or raw == "sqlite://"
        or raw.startswith("sqlite+pysqlite:///")
        or raw.startswith("sqlite+pysqlite:///:memory:")
    ):
        return raw

    try:
        parsed = urlsplit(raw)
    except ValueError:
        raise ValueError(f"{field_name} is malformed.") from None

    if parsed.scheme in {"postgres", "postgresql"}:
        normalized = "postgresql+psycopg://" + raw.split("://", 1)[1]
    elif parsed.scheme == "postgresql+psycopg":
        normalized = raw
    else:
        raise ValueError(
            f"{field_name} must use 'postgres://', 'postgresql://', or 'postgresql+psycopg://' (or 'sqlite://' for tests)."
        )

    try:
        norm_parsed = urlsplit(normalized)
        _ = norm_parsed.port
    except ValueError:
        raise ValueError(f"{field_name} specifies an invalid port.") from None

    if not norm_parsed.hostname or not norm_parsed.path.strip("/"):
        raise ValueError(f"{field_name} must specify a valid PostgreSQL host and database name.")
    return normalized


class Settings(BaseSettings):
    """Runtime settings for the PowerPulse backend."""

    model_config = SettingsConfigDict(
        env_file=(".env", str(PROJECT_ROOT / "config" / ".env")),
        env_file_encoding="utf-8",
        env_ignore_empty=True,
        hide_input_in_errors=True,
        extra="ignore",
    )

    APP_NAME: str = "PowerPulse API"
    APP_VERSION: str = "0.2.0"
    API_V1_PREFIX: str = "/api/v1"
    ENVIRONMENT: Literal["development", "test", "production"] = "development"

    DATABASE_URL: str = "postgresql+psycopg://powerpulse:powerpulse@localhost:5432/powerpulse"
    DB_DISABLE_PREPARED_STATEMENTS: bool = False

    DATA_PROCESSED_DIR: Path = PROJECT_ROOT / "data" / "processed"
    ML_MODELS_DIR: Path = PROJECT_ROOT / "ml" / "models"
    SERVE_FRONTEND_DIST: bool = False
    FRONTEND_DIST_DIR: Path = PROJECT_ROOT / "frontend" / "dist"

    DEFAULT_MODEL: Literal["auto", "GradientBoosting", "RandomForest"] = "auto"
    ENABLED_FORECAST_MODELS: Annotated[list[str], NoDecode] = [
        "GradientBoosting",
        "RandomForest",
    ]
    PRELOAD_GRADIENT_BOOSTING: bool = True
    RF_CACHE_MAX_SIZE: int = Field(default=3, ge=1, le=24)
    RF_MAX_CONCURRENT_FORECASTS: int = Field(default=1, ge=1, le=4)
    RF_MAX_QUEUED_FORECASTS: int = Field(default=1, ge=0, le=16)
    RF_MEMORY_TRIM_INTERVAL: int = Field(default=4, ge=0, le=24)
    RF_QUEUE_WAIT_TIMEOUT_SECONDS: float = Field(default=45.0, ge=0.5, le=300.0)

    # Authentication & JWT Settings
    JWT_SECRET_KEY: str = ""
    LOGIN_THROTTLE_SECRET: str = ""
    JWT_ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = Field(default=15, ge=1, le=120)
    REFRESH_TOKEN_EXPIRE_DAYS: int = Field(default=7, ge=1, le=90)
    REFRESH_COOKIE_NAME: str = "powerpulse_refresh_token"
    COOKIE_SECURE: bool = False
    COOKIE_SAMESITE: Literal["lax", "strict", "none"] = "lax"

    # Rate Limiting (sliding window)
    RATE_LIMIT_ENABLED: bool = True
    RATE_LIMIT_AUTH_WINDOW_SECONDS: int = Field(default=60, ge=1, le=3600)
    RATE_LIMIT_REGISTER_MAX: int = Field(default=5, ge=1, le=1000)
    RATE_LIMIT_LOGIN_MAX: int = Field(default=10, ge=1, le=1000)
    RATE_LIMIT_LOGIN_ACCOUNT_WINDOW_SECONDS: int = Field(default=60, ge=1, le=3600)
    RATE_LIMIT_LOGIN_ACCOUNT_MAX: int = Field(default=5, ge=1, le=1000)
    RATE_LIMIT_REFRESH_MAX: int = Field(default=30, ge=1, le=1000)
    RATE_LIMIT_FORECAST_WINDOW_SECONDS: int = Field(default=60, ge=1, le=3600)
    RATE_LIMIT_FORECAST_MAX: int = Field(default=20, ge=1, le=1000)
    RATE_LIMIT_FORECAST_CANCEL_WINDOW_SECONDS: int = Field(default=60, ge=1, le=3600)
    RATE_LIMIT_FORECAST_CANCEL_MAX: int = Field(default=60, ge=1, le=1000)

    # HTTP Security, Proxy Trust & Host Validation
    HTTPS_ENABLED: bool = False
    TRUST_CLOUDFLARE_RENDER_IP_HEADER: bool = False
    TRUSTED_PROXY_CIDRS: list[str] = [
        "127.0.0.1/32",
        "::1/128",
    ]
    ALLOWED_HOSTS: list[str] = [
        "localhost",
        "127.0.0.1",
        "backend",
        "testserver",
        "*.localhost",
    ]
    CSRF_TRUSTED_ORIGINS: list[str] = []

    CORS_ORIGINS: list[str] = [
        "http://localhost:5173",
        "http://localhost:3000",
        "http://localhost:8080",
    ]
    LOG_LEVEL: str = "INFO"

    @field_validator("DATABASE_URL", mode="before")
    @classmethod
    def _normalize_database_url(cls, value: str) -> str:
        return normalize_database_url(value, field_name="DATABASE_URL")

    @field_validator("ENABLED_FORECAST_MODELS", mode="before")
    @classmethod
    def _parse_enabled_models(cls, value: object) -> list[str]:
        if isinstance(value, str):
            stripped = value.strip()
            if not stripped:
                items = []
            elif stripped.startswith("["):
                try:
                    parsed = json.loads(stripped)
                except json.JSONDecodeError as exc:
                    raise ValueError(
                        "ENABLED_FORECAST_MODELS must be a valid JSON list or comma-separated string."
                    ) from exc
                if not isinstance(parsed, list):
                    raise ValueError("ENABLED_FORECAST_MODELS JSON value must be a list.")
                items = [str(item).strip() for item in parsed if str(item).strip()]
            else:
                items = [part.strip() for part in stripped.split(",") if part.strip()]
        elif isinstance(value, (list, tuple, set)):
            items = [str(item).strip() for item in value if str(item).strip()]
        else:
            raise ValueError("ENABLED_FORECAST_MODELS must be a list or comma-separated string.")

        allowed = ("GradientBoosting", "RandomForest")
        deduped: list[str] = []
        for name in items:
            if name not in allowed:
                raise ValueError(
                    f"Unsupported model '{name}' in ENABLED_FORECAST_MODELS. Allowed: {allowed}."
                )
            if name not in deduped:
                deduped.append(name)
        if not deduped:
            raise ValueError("ENABLED_FORECAST_MODELS must enable at least one model family.")
        return deduped

    @field_validator("TRUSTED_PROXY_CIDRS")
    @classmethod
    def _validate_trusted_proxy_cidrs(cls, value: list[str]) -> list[str]:
        validated: list[str] = []
        for raw in value:
            net = ipaddress.ip_network(raw.strip(), strict=False)
            if net.prefixlen == 0:
                raise ValueError(f"Wildcard CIDR '{raw}' is not allowed in TRUSTED_PROXY_CIDRS.")
            validated.append(str(net))
        return validated

    @field_validator("DATA_PROCESSED_DIR", "ML_MODELS_DIR", "FRONTEND_DIST_DIR", mode="before")
    @classmethod
    def _resolve_path(cls, value: str | Path) -> Path:
        path = Path(value)
        if not path.is_absolute():
            path = (PROJECT_ROOT / path).resolve()
        return path

    @model_validator(mode="after")
    def _validate_security_settings(self) -> "Settings":
        if self.DEFAULT_MODEL != "auto" and self.DEFAULT_MODEL not in self.ENABLED_FORECAST_MODELS:
            raise ValueError(
                f"DEFAULT_MODEL '{self.DEFAULT_MODEL}' must be enabled in ENABLED_FORECAST_MODELS."
            )

        if not self.JWT_SECRET_KEY:
            if self.ENVIRONMENT == "production":
                raise ValueError("JWT_SECRET_KEY must be explicitly set in production.")
            # Ephemeral per-process fallback for local tests only
            self.JWT_SECRET_KEY = secrets.token_urlsafe(32)

        self._validate_login_throttle_secret()

        if self.COOKIE_SAMESITE == "none" and not self.COOKIE_SECURE:
            raise ValueError("COOKIE_SECURE must be True when COOKIE_SAMESITE is 'none'.")

        if not self.TRUSTED_PROXY_CIDRS:
            raise ValueError("TRUSTED_PROXY_CIDRS must contain at least one valid CIDR.")

        if self.ENVIRONMENT == "production":
            if not self.COOKIE_SECURE:
                raise ValueError("COOKIE_SECURE must be True when ENVIRONMENT is 'production'.")
            if not self.HTTPS_ENABLED:
                raise ValueError("HTTPS_ENABLED must be True when ENVIRONMENT is 'production'.")
            if "TRUSTED_PROXY_CIDRS" not in self.model_fields_set:
                raise ValueError("TRUSTED_PROXY_CIDRS must be explicitly set in production.")
            self._validate_production_origins(self.CORS_ORIGINS, "CORS_ORIGINS")
            self._validate_production_origins(self.CSRF_TRUSTED_ORIGINS, "CSRF_TRUSTED_ORIGINS")
            self._validate_production_hosts(self.ALLOWED_HOSTS)
        return self

    def _validate_login_throttle_secret(self) -> None:
        cleaned = self.LOGIN_THROTTLE_SECRET.strip()
        if self.ENVIRONMENT != "production":
            if not cleaned:
                # Ephemeral per-process fallback for local development and tests only
                self.LOGIN_THROTTLE_SECRET = secrets.token_urlsafe(32)
            return

        if not cleaned:
            raise ValueError("LOGIN_THROTTLE_SECRET must be explicitly set in production.")
        if len(cleaned) < 32:
            raise ValueError("LOGIN_THROTTLE_SECRET must be at least 32 characters in production.")

        lowered = cleaned.lower()
        weak_markers = (
            "change_me",
            "changeme",
            "replace_with",
            "dev-only",
            "test-only",
            "insecure",
            "placeholder",
            "default",
            "password",
        )
        if any(marker in lowered for marker in weak_markers) or len(set(cleaned)) < 8:
            raise ValueError(
                "LOGIN_THROTTLE_SECRET must be a strong non-placeholder secret in production."
            )
        if hmac.compare_digest(
            cleaned.encode("utf-8"),
            self.JWT_SECRET_KEY.strip().encode("utf-8"),
        ):
            raise ValueError(
                "LOGIN_THROTTLE_SECRET must be distinct from JWT_SECRET_KEY in production."
            )

    @staticmethod
    def _validate_production_origins(origins: list[str], field_name: str) -> None:
        if not origins:
            raise ValueError(
                f"{field_name} must contain at least one explicit HTTPS origin in production."
            )
        for raw in origins:
            candidate = raw.strip() if isinstance(raw, str) else ""
            if not candidate or "*" in candidate:
                raise ValueError(
                    f"Wildcard or empty entries are not allowed in {field_name} in production."
                )
            if "?" in candidate or "#" in candidate:
                raise ValueError(
                    f"Entries in {field_name} must not contain query parameters or fragments."
                )
            parsed = urlsplit(candidate)
            if parsed.username is not None or parsed.password is not None:
                raise ValueError(
                    f"Entries in {field_name} must not embed credentials."
                )
            if parsed.scheme.lower() != "https" or not parsed.hostname:
                raise ValueError(
                    f"All {field_name} entries must use https:// with a valid host in production."
                )
            if parsed.path not in {"", "/"}:
                raise ValueError(
                    f"Entries in {field_name} must be origin-only URLs without a path."
                )
            try:
                _ = parsed.port
            except ValueError as exc:
                raise ValueError(f"Invalid port in {field_name} entry.") from exc

    @staticmethod
    def _validate_production_hosts(hosts: list[str]) -> None:
        if not hosts:
            raise ValueError("ALLOWED_HOSTS must contain at least one explicit host in production.")
        for raw in hosts:
            host = raw.strip() if isinstance(raw, str) else ""
            if (
                not host
                or "*" in host
                or "://" in host
                or "/" in host
                or "?" in host
                or "#" in host
                or "@" in host
                or any(ch.isspace() for ch in host)
            ):
                raise ValueError(
                    "ALLOWED_HOSTS must contain explicit non-wildcard hostnames in production."
                )


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Return cached application settings."""
    return Settings()
