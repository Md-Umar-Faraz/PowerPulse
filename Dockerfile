# Production single-service Docker image for PowerPulse (React SPA + FastAPI + GB + bounded-cache RF).
# Preserves separate backend/Dockerfile + frontend/Dockerfile + docker-compose.yml for local development.

# Stage 1: Build React + TypeScript + Vite SPA bundle with pinned lockfile
FROM node:22-alpine AS frontend-builder

WORKDIR /app/frontend

COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci

COPY frontend/index.html \
     frontend/postcss.config.js \
     frontend/tailwind.config.js \
     frontend/tsconfig.json \
     frontend/vite.config.ts \
     ./
COPY frontend/src ./src

# Empty base URL routes API and health requests same-origin without CORS/cross-site hops
ARG VITE_API_BASE_URL=""
ENV VITE_API_BASE_URL=${VITE_API_BASE_URL}

RUN npm run build


# Stage 2: Minimal Python runtime serving built SPA + FastAPI + GradientBoosting models
FROM python:3.13-slim AS runtime

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONPATH=/app/backend \
    DATA_PROCESSED_DIR=/app/data/processed \
    ML_MODELS_DIR=/app/ml/models \
    SERVE_FRONTEND_DIST=true \
    FRONTEND_DIST_DIR=/app/frontend/dist \
    ENABLED_FORECAST_MODELS=GradientBoosting,RandomForest \
    PRELOAD_GRADIENT_BOOSTING=true \
    RF_CACHE_MAX_SIZE=1 \
    RF_MAX_CONCURRENT_FORECASTS=1 \
    RF_MAX_QUEUED_FORECASTS=1 \
    RF_MEMORY_TRIM_INTERVAL=4 \
    RF_QUEUE_WAIT_TIMEOUT_SECONDS=45.0 \
    DEFAULT_MODEL=auto \
    DB_DISABLE_PREPARED_STATEMENTS=true \
    ENVIRONMENT=production \
    COOKIE_SECURE=true \
    COOKIE_SAMESITE=lax \
    HTTPS_ENABLED=true

WORKDIR /app

# Create non-root runtime user
RUN groupadd --system --gid 1001 appuser \
    && useradd --system --uid 1001 --gid appuser --create-home appuser

# Install exact pinned Python dependencies
COPY backend/requirements.txt /app/backend/requirements.txt
RUN pip install --no-cache-dir -r /app/backend/requirements.txt

# Copy minimal backend application, Alembic migrations, seed CSVs, and built SPA
COPY backend/alembic.ini /app/backend/alembic.ini
COPY backend/alembic /app/backend/alembic
COPY backend/app /app/backend/app
COPY backend/scripts/fetch_models.py /app/backend/scripts/fetch_models.py
COPY data/processed/hourly_energy.csv \
     data/processed/split_metadata.json \
     data/processed/model_comparison.csv \
     data/processed/evaluation_report.json \
     data/processed/forecast_24h.csv \
     /app/data/processed/
COPY --from=frontend-builder /app/frontend/dist /app/frontend/dist

# Build-time verified model archive download (never stores secrets in image)
ARG MODEL_ARCHIVE_URL=""
ARG MODEL_ARCHIVE_SHA256=""
ARG MODEL_ARCHIVE_PROFILE="full"
ARG ALLOW_INSECURE_HTTP="false"

RUN set -eu; \
    for f in hourly_energy.csv split_metadata.json model_comparison.csv evaluation_report.json forecast_24h.csv; do \
        if [ ! -s "/app/data/processed/$f" ]; then \
            echo "Missing required seed file: /app/data/processed/$f" >&2; \
            exit 1; \
        fi; \
    done; \
    if [ ! -s "/app/frontend/dist/index.html" ]; then \
        echo "Missing built frontend index: /app/frontend/dist/index.html" >&2; \
        exit 1; \
    fi; \
    if [ "$MODEL_ARCHIVE_PROFILE" != "full" ] && [ "$MODEL_ARCHIVE_PROFILE" != "gb-only" ]; then \
        echo "MODEL_ARCHIVE_PROFILE must be 'full' or 'gb-only'." >&2; \
        exit 1; \
    fi; \
    if [ -z "$MODEL_ARCHIVE_URL" ] || [ -z "$MODEL_ARCHIVE_SHA256" ]; then \
        echo "MODEL_ARCHIVE_URL and MODEL_ARCHIVE_SHA256 build args are required." >&2; \
        exit 1; \
    fi; \
    mkdir -p /app/ml/models; \
    INSECURE_FLAG=""; \
    if [ "$ALLOW_INSECURE_HTTP" = "true" ]; then INSECURE_FLAG="--allow-insecure-http"; fi; \
    python /app/backend/scripts/fetch_models.py \
        --url "$MODEL_ARCHIVE_URL" \
        --sha256 "$MODEL_ARCHIVE_SHA256" \
        --profile "$MODEL_ARCHIVE_PROFILE" \
        --dest /app/ml/models \
        $INSECURE_FLAG; \
    gb_count="$(ls -1 /app/ml/models/GradientBoosting_horizon_*h.joblib | wc -l)"; \
    meta_count="$(ls -1 /app/ml/models/*_meta.json | wc -l)"; \
    rf_count="$(ls -1 /app/ml/models/RandomForest_horizon_*h.joblib 2>/dev/null | wc -l || true)"; \
    expected_rf=24; \
    if [ "$MODEL_ARCHIVE_PROFILE" = "gb-only" ]; then expected_rf=0; fi; \
    if [ "$gb_count" != "24" ] || [ "$meta_count" != "48" ] || [ "$rf_count" != "$expected_rf" ]; then \
        echo "Unexpected model artifact counts in /app/ml/models: gb=$gb_count meta=$meta_count rf=$rf_count expected_rf=$expected_rf" >&2; \
        exit 1; \
    fi; \
    chmod 0755 /app/ml/models; \
    chmod 0644 /app/ml/models/*

USER appuser

EXPOSE 8000

HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=5 \
    CMD python -c "import os, urllib.request; port = os.getenv('PORT', '8000'); urllib.request.urlopen(f'http://127.0.0.1:{port}/health/live', timeout=4)"

CMD ["sh", "-c", "exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --workers 1 --no-server-header"]
