"""Domain exceptions with HTTP status mapping."""

from typing import Any


class PowerPulseError(Exception):
    """Base application exception."""

    status_code: int = 500
    code: str = "internal_error"

    def __init__(
        self,
        message: str,
        *,
        status_code: int | None = None,
        code: str | None = None,
        details: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(message)
        self.message = message
        if status_code is not None:
            self.status_code = status_code
        if code is not None:
            self.code = code
        self.details = details or {}


class OriginNotFoundError(PowerPulseError):
    status_code = 404
    code = "origin_not_found"


class RunNotFoundError(PowerPulseError):
    status_code = 404
    code = "forecast_run_not_found"


class InsufficientHistoryError(PowerPulseError):
    status_code = 422
    code = "insufficient_history"


class InvalidDateRangeError(PowerPulseError):
    status_code = 422
    code = "invalid_date_range"


class InvalidModelError(PowerPulseError):
    status_code = 400
    code = "invalid_model"


class ModelArtifactError(PowerPulseError):
    status_code = 503
    code = "model_artifact_error"


class ModelBusyError(PowerPulseError):
    status_code = 503
    code = "model_busy"


class ClientDisconnectedError(PowerPulseError):
    status_code = 499
    code = "client_disconnected"


class DatabaseUnavailableError(PowerPulseError):
    status_code = 503
    code = "database_unavailable"


class AuthenticationError(PowerPulseError):
    status_code = 401
    code = "authentication_failed"


class AuthorizationError(PowerPulseError):
    status_code = 403
    code = "forbidden"


class ConflictError(PowerPulseError):
    status_code = 409
    code = "conflict"


class UserNotFoundError(PowerPulseError):
    status_code = 404
    code = "user_not_found"


class CsrfError(PowerPulseError):
    status_code = 403
    code = "csrf_validation_failed"
