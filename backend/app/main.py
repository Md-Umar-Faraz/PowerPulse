"""FastAPI application factory, lifespan management, security middleware, and logging."""

import logging
import mimetypes
import re
import time
import uuid
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request, status
from fastapi.exception_handlers import http_exception_handler
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import Engine
from sqlalchemy.exc import SQLAlchemyError
from starlette.exceptions import HTTPException as StarletteHTTPException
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
from app.services.forecast_control import ForecastCoordinator


logger = logging.getLogger("powerpulse.api")
_REQUEST_ID_RE = re.compile(r"^[A-Za-z0-9._-]{1,64}$")
_SPA_CONTENT_SECURITY_POLICY = (
    "default-src 'self'; "
    "script-src 'self'; "
    "style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data:; "
    "font-src 'self' data:; "
    "connect-src 'self'; "
    "frame-ancestors 'none'; "
    "base-uri 'self'; "
    "form-action 'self';"
)

mimetypes.add_type("font/woff", ".woff")
mimetypes.add_type("font/woff2", ".woff2")


class _ImmutableAssetsStaticFiles(StaticFiles):
    """Serve hashed Vite bundle assets with one-year immutable caching."""

    def file_response(self, *args, **kwargs):  # type: ignore[override]
        response = super().file_response(*args, **kwargs)
        response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        return response


def _resolve_safe_spa_target(
    dist_root: Path,
    index_file: Path,
    *,
    full_path: str,
    raw_path: bytes,
    api_prefix: str,
    is_prod: bool,
) -> Path:
    """Resolve SPA route or static root file strictly inside dist_root, else raise 404."""
    lowered_raw = raw_path.lower()
    if (
        "\x00" in full_path
        or "\\" in full_path
        or b"\x00" in raw_path
        or b"%00" in lowered_raw
        or b"%5c" in lowered_raw
        or b".." in lowered_raw
        or b"%2e%2e" in lowered_raw
    ):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Not Found")

    clean = full_path.lstrip("/")
    if (
        clean == "api"
        or clean.startswith("api/")
        or (api_prefix and (clean == api_prefix or clean.startswith(f"{api_prefix}/")))
        or clean == "health"
        or clean.startswith("health/")
        or clean == "assets"
        or clean.startswith("assets/")
    ):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Not Found")

    if is_prod and (
        clean in {"docs", "redoc", "openapi.json"}
        or clean.startswith(("docs/", "redoc/"))
    ):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Not Found")

    segments = [seg for seg in clean.split("/") if seg != ""]
    if any(seg in {".", ".."} or seg.startswith(".") for seg in segments):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Not Found")

    if not segments:
        return index_file

    current = dist_root
    for seg in segments:
        current = current / seg
        if current.is_symlink():
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Not Found")

    resolved = current.resolve(strict=False)
    if not resolved.is_relative_to(dist_root):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Not Found")

    if resolved.is_file():
        return resolved

    if Path(segments[-1]).suffix:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Not Found")

    return index_file


def _configure_frontend_spa(
    app: FastAPI,
    settings: Settings,
    *,
    is_prod: bool,
) -> None:
    """Mount hashed /assets and register last-priority SPA fallback when enabled."""
    dist_root = settings.FRONTEND_DIST_DIR.resolve()
    index_file = dist_root / "index.html"
    if not dist_root.is_dir() or not index_file.is_file() or index_file.is_symlink():
        raise RuntimeError(
            f"SERVE_FRONTEND_DIST=True requires a valid frontend dist index.html in: {dist_root}"
        )

    assets_dir = dist_root / "assets"
    if assets_dir.is_dir() and not assets_dir.is_symlink():
        app.mount(
            "/assets",
            _ImmutableAssetsStaticFiles(directory=str(assets_dir.resolve()), check_dir=False),
            name="frontend_assets",
        )

    api_prefix = settings.API_V1_PREFIX.strip("/")

    @app.exception_handler(StarletteHTTPException)
    async def spa_not_found_fallback(
        request: Request, exc: StarletteHTTPException
    ):
        """Serve SPA fallback on unmatched GET/HEAD 404s while keeping API/health/asset 404s and 405s intact."""
        if (
            exc.status_code != status.HTTP_404_NOT_FOUND
            or request.method not in ("GET", "HEAD")
            or request.scope.get("route") is not None
        ):
            return await http_exception_handler(request, exc)

        try:
            target = _resolve_safe_spa_target(
                dist_root,
                index_file,
                full_path=request.url.path,
                raw_path=request.scope.get("raw_path", b""),
                api_prefix=api_prefix,
                is_prod=is_prod,
            )
        except HTTPException:
            return await http_exception_handler(request, exc)

        if target == index_file:
            return FileResponse(
                index_file,
                media_type="text/html",
                headers={"Cache-Control": "no-cache"},
            )
        return FileResponse(target)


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
        rf_max_concurrent=settings.RF_MAX_CONCURRENT_FORECASTS,
        rf_max_queued=settings.RF_MAX_QUEUED_FORECASTS,
        rf_memory_trim_interval=settings.RF_MEMORY_TRIM_INTERVAL,
        rf_queue_wait_timeout_seconds=settings.RF_QUEUE_WAIT_TIMEOUT_SECONDS,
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
    app.state.forecast_coordinator = ForecastCoordinator()

    app.add_middleware(
        TrustedHostMiddleware,
        allowed_hosts=resolved_settings.ALLOWED_HOSTS,
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=resolved_settings.CORS_ORIGINS,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PATCH", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type", "X-Requested-With", "X-Request-ID", "Idempotency-Key"],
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

        if resolved_settings.SERVE_FRONTEND_DIST:
            response.headers["Content-Security-Policy"] = _SPA_CONTENT_SECURITY_POLICY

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
        if exc.status_code in (429, 503) and "retry_after_seconds" in exc.details:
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
    if resolved_settings.SERVE_FRONTEND_DIST:
        _configure_frontend_spa(app, resolved_settings, is_prod=is_prod)
    return app


app = create_app()
