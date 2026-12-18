FROM python:3.13-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONPATH=/app/backend \
    DATA_PROCESSED_DIR=/app/data/processed \
    ML_MODELS_DIR=/app/ml/models

WORKDIR /app

# Create non-root user
RUN groupadd --system --gid 1001 appuser \
    && useradd --system --uid 1001 --gid appuser --create-home appuser

# Install pinned Python dependencies first for layer caching
COPY backend/requirements.txt /app/backend/requirements.txt
RUN pip install --no-cache-dir -r /app/backend/requirements.txt

# Copy backend source code and required processed seed files (excludes hourly_features.csv & data/raw/)
COPY backend /app/backend
COPY data/processed/hourly_energy.csv \
     data/processed/split_metadata.json \
     data/processed/model_comparison.csv \
     data/processed/evaluation_report.json \
     data/processed/forecast_24h.csv \
     /app/data/processed/

# Path A (local dev): leave /app/ml/models as mountpoint for docker-compose volume.
# Path B (remote Render build): fetch & SHA-256 verify versioned archive at build time.
ARG MODEL_ARCHIVE_URL=""
ARG MODEL_ARCHIVE_SHA256=""
ARG MODEL_ARCHIVE_PROFILE="full"
ARG ALLOW_INSECURE_HTTP="false"

RUN for f in hourly_energy.csv split_metadata.json model_comparison.csv evaluation_report.json forecast_24h.csv; do \
        [ -s "/app/data/processed/$f" ] || { echo "Missing required seed file: /app/data/processed/$f" >&2; exit 1; }; \
    done \
    && mkdir -p /app/ml/models \
    && if [ -n "$MODEL_ARCHIVE_URL" ] || [ -n "$MODEL_ARCHIVE_SHA256" ]; then \
         INSECURE_FLAG=""; \
         if [ "$ALLOW_INSECURE_HTTP" = "true" ]; then INSECURE_FLAG="--allow-insecure-http"; fi; \
         python /app/backend/scripts/fetch_models.py \
           --url "$MODEL_ARCHIVE_URL" \
           --sha256 "$MODEL_ARCHIVE_SHA256" \
           --profile "$MODEL_ARCHIVE_PROFILE" \
           --dest /app/ml/models \
           $INSECURE_FLAG; \
       fi \
    && chown -R appuser:appuser /app

USER appuser

EXPOSE 8000

HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=5 \
    CMD python -c "import os, urllib.request; port = os.getenv('PORT', '8000'); urllib.request.urlopen(f'http://127.0.0.1:{port}/health/ready', timeout=4)"

CMD ["sh", "-c", "exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --workers 1 --no-server-header"]
