# PowerPulse FastAPI Backend

FastAPI backend integrating the stabilized PowerPulse 24-hour multi-horizon electricity consumption forecasting pipeline with PostgreSQL persistence.

---

## 1. Backend Architecture

```text
backend/app/
├── main.py                  # App factory, lifespan (init_db + ModelRegistry validation), CORS, error handlers
├── core/
│   ├── config.py            # Pydantic Settings (.env / config/.env)
│   └── exceptions.py        # Typed domain exceptions mapped to structured JSON error responses
├── db/
│   ├── base.py              # SQLAlchemy 2.0 DeclarativeBase & constraint naming
│   ├── models.py            # HourlyConsumption, ModelEvaluation, EvaluationSummary, ForecastRun, ForecastPoint
│   ├── session.py           # Engine, SessionLocal, get_db dependency, init_db
│   └── seed.py              # Explicit, idempotent CLI seeder (never auto-runs on app startup)
├── ml/
│   ├── model_registry.py    # Preloads 24 GradientBoosting models; bounded LRU cache (default 3) for RandomForest
│   └── feature_builder.py   # Reproduces ml/feature_engineering.py from 168h DB history
├── schemas/                 # Pydantic v2 request/response models
├── services/                # Business logic (consumption, forecast, metrics)
└── api/
    ├── dependencies.py      # FastAPI dependency injection
    └── v1/                  # Health probes + /api/v1/{consumption,forecast,models}
```

### ML Integration & Memory Strategy
- **Zero Retraining:** Reads existing `.joblib` and `*_meta.json` artifacts from `ml/models/` in read-only mode.
- **Bounded Memory:** All 24 `GradientBoosting` models (`9.8 MB` total) are preloaded at startup. `RandomForest` models (`769.5 MB` across 24 horizons) are loaded lazily into a thread-safe LRU cache bounded by `RF_CACHE_MAX_SIZE` (default `3`).
- **Feature Parity:** `feature_builder.py` queries the `[T - 167h .. T]` window (`168` contiguous hours) from `hourly_consumption`, reindexes onto an explicit hourly grid (`pd.date_range(..., freq="h")`) to detect any missing timestamp gaps, and builds the exact 19 features (`8` base + `11` horizon-specific calendar features) in `DataFrame` column order matching `*_meta.json`.
- **Naive Timestamps:** Dataset timestamps are stored as `TIMESTAMP WITHOUT TIME ZONE` and validated as naive datetimes (`tzinfo is None`) to avoid timezone drift.

---

## 2. Environment Configuration

Copy [config/.env.example](../config/.env.example) to `.env` (or `config/.env`) and adjust as needed:

```env
DATABASE_URL=postgresql+psycopg://powerpulse:powerpulse@localhost:5432/powerpulse
DATA_PROCESSED_DIR=data/processed
ML_MODELS_DIR=ml/models
DEFAULT_MODEL=auto
PRELOAD_GRADIENT_BOOSTING=true
RF_CACHE_MAX_SIZE=3
CORS_ORIGINS=["http://localhost:5173","http://localhost:3000","http://localhost:8080"]
LOG_LEVEL=INFO
```

---

## 3. Installation

Requires **Python 3.13.14** (matching the serialized `scikit-learn==1.9.1` / `numpy==2.5.4` / `joblib==1.5.3` artifacts):

```bash
cd backend
pip install -r requirements.txt
```

---

## 4. Database Setup & Idempotent Seeding

Ensure PostgreSQL is running and `DATABASE_URL` points to an existing database, then run the explicit seeder from `backend/`:

```bash
python -m app.db.seed
```

To force re-upserting `hourly_consumption` and replacing the seeded forecast run:

```bash
python -m app.db.seed --force
```

This populates:
- `hourly_consumption` (`34,589` rows from `data/processed/hourly_energy.csv`)
- `model_evaluations` (`48` rows from `data/processed/model_comparison.csv`)
- `evaluation_summaries` (`2` rows from `evaluation_report.json` + `split_metadata.json`)
- `forecast_runs` (`1` seeded run) + `forecast_points` (`24` rows from `forecast_24h.csv`)

---

## 5. Starting the API Server

From `backend/`:

```bash
uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload
```

Interactive OpenAPI / Swagger UI is available at:
- Swagger UI: `http://localhost:8000/docs`
- OpenAPI JSON: `http://localhost:8000/openapi.json`

---

## 6. API Endpoints

### Health & Readiness
- `GET /health/live` — Liveness probe (`200 OK`).
- `GET /health/ready` — Checks PostgreSQL connectivity (`SELECT 1`) and validates all 48 model artifacts (`200 OK` or `503 Service Unavailable`).

### Historical Consumption
- `GET /api/v1/consumption` — Query historical hourly consumption (`start`, `end`, `include_invalid`, `limit`, `offset`).
- `GET /api/v1/consumption/latest` — Latest valid historical observation (`2010-11-26T20:00:00`).

### Forecast Generation & History
- `POST /api/v1/forecast/generate` — Generate and atomically persist a 24-hour forecast.

Example request:
```json
{
  "forecast_origin": "2010-11-26T20:00:00",
  "model": "auto"
}
```

Example response (`201 Created`):
```json
{
  "run_id": "2c8b2c4e-6e9e-4f88-9b70-0d1a9f2d5e3a",
  "model_name": "GradientBoosting",
  "is_selected_default": true,
  "forecast_origin": "2010-11-26T20:00:00",
  "horizon_count": 24,
  "inference_time_ms": 18.42,
  "source": "api",
  "created_at": "2026-12-09T07:30:00Z",
  "points": [
    {
      "horizon_hours": 1,
      "horizon": "1h",
      "target_hour": "2010-11-26T21:00:00",
      "predicted_energy_kwh": 1.60882914512945
    }
  ]
}
```

- `GET /api/v1/forecast` — Paginated list of persisted forecast runs (`model`, `limit`, `offset`).
- `GET /api/v1/forecast/{forecast_run_id}` — Retrieve a forecast run and its 24 forecast points.

### Model Information
- `GET /api/v1/models` — Supported model families, 24 horizons, selected model, and sanitized horizon metadata.
- `GET /api/v1/models/evaluations` — Persisted evaluation summaries and per-horizon metrics (`model` filter optional).

### Error Format
All errors return a consistent JSON envelope:
```json
{
  "error": {
    "code": "insufficient_history",
    "message": "Cannot compute 168h lag/rolling features at origin ...",
    "details": {}
  }
}
```
Status codes: `400` (invalid model filter), `404` (unknown origin/run), `422` (insufficient history, invalid observation, missing timestamp gap, timezone-aware timestamp, invalid date range), `503` (DB/model unavailable), `500` (internal error without sensitive details).

---

## 7. Testing

From the repository root (`PowerPulse/`):

```bash
# Backend unit, parity, and API integration tests (uses SQLite by default, or TEST_DATABASE_URL for PostgreSQL)
python -m pytest backend/tests -v

# Existing ML pipeline regression tests
python ml/test_preprocessing.py
python ml/test_ml.py
```

---

## 8. Docker & PostgreSQL Deployment

### Prerequisites
- Docker Engine / Docker Desktop (`docker compose` v2+)

### Environment Setup
Copy [config/.env.example](../config/.env.example) to `.env` in the repository root and set strong `POSTGRES_PASSWORD` and matching `DATABASE_URL` values (`@db:5432`). For production deployments, start from [config/.env.prod.example](../config/.env.prod.example).

### Build & Startup Commands
```bash
# Production-style stack (postgres:16-alpine + non-root backend on port 8000)
docker compose up -d --build --wait

# Development stack with hot-reload and host-exposed PostgreSQL port 5432
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --build --wait
```

Check container status and health:
```bash
docker compose ps
```

### Database Initialization & Idempotent Seeding
Run the explicit seeder inside the running backend container:
```bash
docker compose exec backend python -m app.db.seed
```

### API & Swagger Access
- API base URL: `http://localhost:8000`
- Swagger UI: `http://localhost:8000/docs`
- Health probes: `http://localhost:8000/health/live`, `http://localhost:8000/health/ready`

### PostgreSQL Integration Testing
Create an isolated `powerpulse_test` database and execute the full test suite against PostgreSQL:
```bash
docker compose exec -T db psql -U powerpulse -d powerpulse -c "CREATE DATABASE powerpulse_test;"
docker compose exec -T backend sh -c 'TEST_DATABASE_URL="${DATABASE_URL}_test" pytest /app/backend/tests -v'
```

### Troubleshooting
- **Container unhealthy on startup:** Check `docker compose logs db backend`. Ensure `.env` exists in the repo root and `DATABASE_URL` uses `@db:5432` (not `localhost`).
- **503 on `/health/ready`:** Verify `data/processed` and `ml/models` are mounted read-only into `/app/data/processed` and `/app/ml/models`, and run `python -m app.db.seed` if tables are empty.

---

## 9. Known Limitations

- **Offline Historical Prototype:** Forecasts operate on historical UCI dataset observations stored in `hourly_consumption`; real-time meter ingestion is out of scope.
- **Artifact Compatibility:** Serialized `.joblib` models require `scikit-learn==1.9.1`, `numpy==2.5.4`, `pandas==3.1.0`, and `joblib==1.5.3` on Python 3.13.
