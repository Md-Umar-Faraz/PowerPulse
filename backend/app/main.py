"""FastAPI application factory, lifespan management, security middleware, and logging."""

import logging
import re
import time
import uuid
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import Engine
from sqlalchemy.exc import SQLAlchemyError
from starlette.middleware.trustedhost import TrustedHostMiddleware

from app.api.v1.health import router as health_router
from app.api.v1.router import api_v1_router
from app.core.config import Settings, get_settings
from app.core.exceptions import PowerPulseError
from app.core.logging import configure_logging, request_id_ctx
from app.core.rate_limit import (
    RateLimitExceededError,
    SlidingWindowRateLimiter,
    get_preserved_rate_limit_headers,
    get_trusted_client_ip,
)
from app.db.session import init_db
from app.ml.model_registry import ModelRegistry


logger = logging.getLogger("powerpulse.api")
_REQUEST_ID_RE = re.compile(r"^[A-Za-z0-9._-]{1,64}$")


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Initialize test DB schema (when injected), validate ML models, and log lifecycle."""
    settings: Settings = app.state.settings
    injected_engine = getattr(app.state, "db_engine", None)
    if injected_engine is not None:
        init_db(injected_engine)

    registry = ModelRegistry(
        models_dir=settings.ML_MODELS_DIR,
        preload_gb=settings.PRELOAD_GRADIENT_BOOSTING,
        rf_cache_max_size=settings.RF_CACHE_MAX_SIZE,
        enabled_models=settings.ENABLED_FORECAST_MODELS,
    )
    registry.validate_all_artifacts()
    app.state.model_registry = registry

    reg_status = registry.status()
    logger.info(
        "PowerPulse backend started",
        extra={
            "extra_fields": {
                "environment": settings.ENVIRONMENT,
                "rate_limit_enabled": settings.RATE_LIMIT_ENABLED,
                "enabled_models": reg_status["supported_models"],
                "gb_loaded_count": reg_status["gb_loaded_count"],
                "rf_cache_max_size": reg_status["rf_cache_max_size"],
            }
        },
    )
    yield
    logger.info("PowerPulse backend shutting down")


def create_app(
    settings: Settings | None = None,
    *,
    db_engine: Engine | None = None,
) -> FastAPI:
    """Create and configure the FastAPI application."""
    resolved_settings = settings or get_settings()
    configure_logging(resolved_settings.LOG_LEVEL)

    is_prod = resolved_settings.ENVIRONMENT == "production"

    app = FastAPI(
        title=resolved_settings.APP_NAME,
        version=resolved_settings.APP_VERSION,
        description="PowerPulse 24-hour household electricity consumption forecasting API.",
        docs_url=None if is_prod else "/docs",
        redoc_url=None if is_prod else "/redoc",
        openapi_url=None if is_prod else "/openapi.json",
        lifespan=lifespan,
    )
    app.state.settings = resolved_settings
    app.state.db_engine = db_engine
    app.state.rate_limiter = SlidingWindowRateLimiter()

    app.add_middleware(
        TrustedHostMiddleware,
        allowed_hosts=resolved_settings.ALLOWED_HOSTS,
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=resolved_settings.CORS_ORIGINS,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PATCH", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type", "X-Requested-With", "X-Request-ID"],
        expose_headers=[
            "X-Request-ID",
            "Retry-After",
            "X-RateLimit-Limit",
            "X-RateLimit-Remaining",
            "X-RateLimit-Reset",
        ],
    )

    @app.middleware("http")
    async def observability_and_security_headers(request: Request, call_next):
        incoming_id = request.headers.get("x-request-id", "").strip()
        req_id = incoming_id if _REQUEST_ID_RE.match(incoming_id) else str(uuid.uuid4())
        request.state.request_id = req_id
        token = request_id_ctx.set(req_id)

        start = time.perf_counter()
        client_ip = get_trusted_client_ip(request, resolved_settings)

        try:
            response = await call_next(request)
        finally:
            duration_ms = round((time.perf_counter() - start) * 1000.0, 2)
            request_id_ctx.reset(token)

        response.headers["X-Request-ID"] = req_id
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
        response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"

        if request.url.path.startswith("/api/v1/auth"):
            response.headers["Cache-Control"] = "no-store"

        if resolved_settings.HTTPS_ENABLED:
            response.headers["Strict-Transport-Security"] = "max-age=31536000"

        logger.info(
            "http_request",
            extra={
                "request_id": req_id,
                "extra_fields": {
                    "method": request.method,
                    "path": request.url.path,
                    "status_code": response.status_code,
                    "duration_ms": duration_ms,
                    "client_ip": client_ip,
                },
            },
        )
        return response

    @app.exception_handler(PowerPulseError)
    async def powerpulse_exception_handler(request: Request, exc: PowerPulseError) -> JSONResponse:
        headers: dict[str, str] = get_preserved_rate_limit_headers(request)
        if isinstance(exc, RateLimitExceededError) and exc.rate_limit_headers:
            headers.update(exc.rate_limit_headers)
        if exc.status_code == 401:
            headers["WWW-Authenticate"] = "Bearer"
        if exc.status_code == 429 and "retry_after_seconds" in exc.details:
            headers["Retry-After"] = str(exc.details["retry_after_seconds"])

        return JSONResponse(
            status_code=exc.status_code,
            headers=headers or None,
            content={
                "error": {
                    "code": exc.code,
                    "message": exc.message,
                    "details": exc.details,
                }
            },
        )

    @app.exception_handler(SQLAlchemyError)
    async def sqlalchemy_exception_handler(request: Request, exc: SQLAlchemyError) -> JSONResponse:
        logger.error(
            "database_error",
            extra={
                "request_id": getattr(request.state, "request_id", None),
                "extra_fields": {"path": request.url.path, "error_type": type(exc).__name__},
            },
        )
        return JSONResponse(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            content={
                "error": {
                    "code": "database_unavailable",
                    "message": "Database service is currently unavailable.",
                    "details": {},
                }
            },
        )

    @app.exception_handler(Exception)
    async def unhandled_exception_handler(request: Request, exc: Exception) -> JSONResponse:
        logger.exception(
            "unhandled_server_error",
            extra={
                "request_id": getattr(request.state, "request_id", None),
                "extra_fields": {"path": request.url.path, "error_type": type(exc).__name__},
            },
        )
        return JSONResponse(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            content={
                "error": {
                    "code": "internal_error",
                    "message": "An unexpected internal error occurred.",
                    "details": {},
                }
            },
        )

    app.include_router(health_router)
    app.include_router(api_v1_router, prefix=resolved_settings.API_V1_PREFIX)
    return app


app = create_app()
