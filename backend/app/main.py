"""FastAPI application factory, lifespan management, and centralized error handling."""

from contextlib import asynccontextmanager

from fastapi import FastAPI, Request, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import Engine
from sqlalchemy.exc import SQLAlchemyError

from app.api.v1.health import router as health_router
from app.api.v1.router import api_v1_router
from app.core.config import Settings, get_settings
from app.core.exceptions import PowerPulseError
from app.db.session import init_db
from app.ml.model_registry import ModelRegistry


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Initialize test DB schema (when db_engine injected) and validate/preload ML model registry."""
    settings: Settings = app.state.settings
    injected_engine = getattr(app.state, "db_engine", None)
    if injected_engine is not None:
        init_db(injected_engine)

    registry = ModelRegistry(
        models_dir=settings.ML_MODELS_DIR,
        preload_gb=settings.PRELOAD_GRADIENT_BOOSTING,
        rf_cache_max_size=settings.RF_CACHE_MAX_SIZE,
    )
    registry.validate_all_artifacts()
    app.state.model_registry = registry
    yield


def create_app(
    settings: Settings | None = None,
    *,
    db_engine: Engine | None = None,
) -> FastAPI:
    """Create and configure the FastAPI application."""
    resolved_settings = settings or get_settings()

    app = FastAPI(
        title=resolved_settings.APP_NAME,
        version=resolved_settings.APP_VERSION,
        description="PowerPulse 24-hour household electricity consumption forecasting API.",
        lifespan=lifespan,
    )
    app.state.settings = resolved_settings
    app.state.db_engine = db_engine

    app.add_middleware(
        CORSMiddleware,
        allow_origins=resolved_settings.CORS_ORIGINS,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.exception_handler(PowerPulseError)
    async def powerpulse_exception_handler(_request: Request, exc: PowerPulseError) -> JSONResponse:
        headers = {"WWW-Authenticate": "Bearer"} if exc.status_code == 401 else None
        return JSONResponse(
            status_code=exc.status_code,
            headers=headers,
            content={
                "error": {
                    "code": exc.code,
                    "message": exc.message,
                    "details": exc.details,
                }
            },
        )

    @app.exception_handler(SQLAlchemyError)
    async def sqlalchemy_exception_handler(_request: Request, _exc: SQLAlchemyError) -> JSONResponse:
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
    async def unhandled_exception_handler(_request: Request, _exc: Exception) -> JSONResponse:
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
