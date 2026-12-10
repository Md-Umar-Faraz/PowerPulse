# PowerPulse FastAPI Backend

FastAPI backend integrating the stabilized PowerPulse 24-hour multi-horizon electricity consumption forecasting pipeline with PostgreSQL persistence.

---

## 1. Backend Architecture

```text
backend/
├── alembic/
│   ├── env.py               # Uses app settings + SQLAlchemy Base metadata
│   └── versions/            # 0001_baseline_schema.py, 0002_auth_ownership.py
├── alembic.ini              # Anchored with %(here)s/alembic (CWD-independent)
└── app/
    ├── main.py              # App factory, lifespan, TrustedHost, CORS, security headers, logging
    ├── core/
    │   ├── config.py        # Pydantic Settings + production HTTPS/cookie/CIDR validation
    │   ├── exceptions.py    # Typed domain exceptions mapped to structured JSON error responses
    │   ├── logging.py       # JSON structured logging with sensitive field redaction
    │   ├── rate_limit.py    # Thread-safe sliding-window limiter + trusted proxy IP resolution
    │   └── security.py      # Argon2id password hashing, JWT access tokens, SHA-256 refresh hashes
    ├── db/
    │   ├── base.py          # SQLAlchemy 2.0 DeclarativeBase & constraint naming
    │   ├── models.py        # HourlyConsumption, ModelEvaluation, EvaluationSummary, ForecastRun, ForecastPoint, User, RefreshToken
    │   ├── session.py       # Engine, SessionLocal, get_db dependency, init_db
    │   ├── seed.py          # Explicit, idempotent CLI seeder (never auto-runs on app startup)
    │   └── create_admin.py  # Explicit CLI to bootstrap administrator accounts safely
    ├── ml/
    │   ├── model_registry.py # Preloads 24 GradientBoosting models; bounded LRU cache (default 3) for RandomForest
    │   └── feature_builder.py # Reproduces ml/feature_engineering.py from 168h DB history
    ├── schemas/             # Pydantic v2 request/response models
    ├── services/            # Business logic (auth, consumption, forecast, metrics)
    └── api/
        ├── dependencies.py  # Auth, RBAC, CSRF Origin/Referer, and rate-limit dependencies
        └── v1/              # Health probes + /api/v1/{auth,admin,consumption,forecast,models}
```

### ML Integration & Memory Strategy
- **Zero Retraining:** Reads existing `.joblib` and `*_meta.json` artifacts from `ml/models/` in read-only mode.
- **Bounded Memory:** All 24 `GradientBoosting` models (`9.8 MB` total) are preloaded at startup. `RandomForest` models (`769.5 MB` across 24 horizons) are loaded lazily into a thread-safe LRU cache bounded by `RF_CACHE_MAX_SIZE` (default `3`).
- **Feature Parity:** `feature_builder.py` queries the `[T - 167h .. T]` window (`168` contiguous hours) from `hourly_consumption`, reindexes onto an explicit hourly grid (`pd.date_range(..., freq="h")`) to detect any missing timestamp gaps, and builds the exact 19 features (`8` base + `11` horizon-specific calendar features) in `DataFrame` column order matching `*_meta.json`.
- **Naive Timestamps:** Dataset timestamps are stored as `TIMESTAMP WITHOUT TIME ZONE` and validated as naive datetimes (`tzinfo is None`) to avoid timezone drift.

---

## 2. Environment Configuration

Use the repository templates as the single source of truth rather than duplicating local snippets:
- **Development / local Docker:** copy [config/.env.example](../config/.env.example) to `.env` in the repository root.
- **Production:** copy [config/.env.prod.example](../config/.env.prod.example) to `.env` in the repository root and replace all placeholder secrets and domain settings.

Key backend environment variables validated by `app.core.config.Settings`:
- **Database & Paths:** `DATABASE_URL`, `DATA_PROCESSED_DIR`, `ML_MODELS_DIR`
- **ML Runtime:** `DEFAULT_MODEL`, `PRELOAD_GRADIENT_BOOSTING`, `RF_CACHE_MAX_SIZE`
- **Authentication & Cookies:** `JWT_SECRET_KEY` (required in production), `ACCESS_TOKEN_EXPIRE_MINUTES`, `REFRESH_TOKEN_EXPIRE_DAYS`, `COOKIE_SECURE` (`true` required in production), `COOKIE_SAMESITE`
- **HTTPS, Proxy & Origin Security:** `ENVIRONMENT`, `HTTPS_ENABLED` (`true` required in production), `TRUSTED_PROXY_CIDRS` (must be explicitly set to valid non-wildcard CIDRs in production; loopback-only fallback in development), `ALLOWED_HOSTS`, `CORS_ORIGINS`, `CSRF_TRUSTED_ORIGINS`
- **Rate Limiting & Logging:** `RATE_LIMIT_ENABLED`, `RATE_LIMIT_AUTH_WINDOW_SECONDS`, `RATE_LIMIT_REGISTER_MAX`, `RATE_LIMIT_LOGIN_MAX`, `RATE_LIMIT_REFRESH_MAX`, `RATE_LIMIT_FORECAST_WINDOW_SECONDS`, `RATE_LIMIT_FORECAST_MAX`, `LOG_LEVEL`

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

### Authentication & Administration
- `POST /api/v1/auth/register` — Register a `user` account (Argon2id hash, issues JWT + `HttpOnly` refresh cookie).
- `POST /api/v1/auth/login` — Authenticate and issue JWT + rotating refresh cookie.
- `POST /api/v1/auth/refresh` — Rotate refresh token (CSRF origin-checked; detects token reuse and revokes family).
- `POST /api/v1/auth/logout` — Revoke current refresh session and clear refresh cookie (CSRF origin-checked).
- `GET /api/v1/auth/me` — Current authenticated user profile (`Bearer` token required).
- `GET /api/v1/admin/users` — Paginated user list (`admin` role required).
- `PATCH /api/v1/admin/users/{user_id}` — Update user `role` or `is_active` status (`admin` role required).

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
Status codes: `400` (invalid model filter / host check), `401` (authentication / token error), `403` (RBAC / CSRF failure), `404` (unknown origin/run), `409` (duplicate email), `422` (validation / insufficient history / invalid observation / missing gap), `429` (rate limit exceeded with `Retry-After`), `503` (DB/model unavailable), `500` (internal error without sensitive details).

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
# Production-style stack (backend port 8000 & db port 5432 remain internal on powerpulse_net;
# Nginx frontend on port 3000 proxies /api/* and /health/* to http://backend:8000)
docker compose up -d --build --wait

# Development stack with hot-reload and host-exposed ports (db:5432, backend:8000)
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --build --wait
```

Check container status and health:
```bash
docker compose ps
```

### Alembic Migrations
`backend/alembic.ini` uses `%(here)s`-anchored paths so Alembic works from the repository root, `backend/`, or `/app` inside the container:
```bash
docker compose exec -T backend alembic -c /app/backend/alembic.ini current
docker compose exec -T backend alembic -c /app/backend/alembic.ini heads
docker compose exec -T backend alembic -c /app/backend/alembic.ini check
```

### Database Initialization, Admin Bootstrap & Idempotent Seeding
Run migrations and the explicit seeder inside the running backend container:
```bash
docker compose exec -T backend alembic -c /app/backend/alembic.ini upgrade head
docker compose exec backend python -m app.db.seed
docker compose exec backend python -m app.db.create_admin --email admin@example.com --full-name "System Admin"
```

### API & Swagger Access
- **Through Nginx proxy (base Compose):** `http://localhost:3000/api/v1/*`, `http://localhost:3000/health/live`, `http://localhost:3000/health/ready`
- **Direct backend & Swagger UI (`docker-compose.dev.yml` only, disabled when `ENVIRONMENT=production`):** `http://localhost:8000/docs`, `http://localhost:8000/health/ready`

### PostgreSQL Backups & Trusted Proxies
- See the root [README.md](../README.md) for the `pg_dump -Fc` / `pg_restore` backup and temporary-DB restore verification procedure (store dumps outside `powerpulse_pgdata`, never expose DB credentials in CLI flags).
- In production `.env` (`config/.env.prod.example`), set `TRUSTED_PROXY_CIDRS` strictly to your exact Nginx Docker subnet or edge reverse-proxy `/32` CIDR (never `0.0.0.0/0`).

### PostgreSQL Integration Testing
Create an isolated `powerpulse_test` database and execute the full test suite against PostgreSQL:
```bash
docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d postgres -c "CREATE DATABASE powerpulse_test;"'
docker compose exec -T backend sh -c 'TEST_DATABASE_URL="${DATABASE_URL}_test" pytest /app/backend/tests -v'
```

### Troubleshooting
- **Container unhealthy on startup:** Check `docker compose logs db backend`. Ensure `.env` exists in the repo root and `DATABASE_URL` uses `@db:5432` (not `localhost`).
- **503 on `/health/ready`:** Verify `data/processed` and `ml/models` are mounted read-only into `/app/data/processed` and `/app/ml/models`, and run `python -m app.db.seed` if tables are empty.

---

## 9. Known Limitations

- **Historical UCI Dataset Only:** Forecasts operate on historical UCI dataset observations (`2006-12-16` to `2010-11-26`) stored in `hourly_consumption`; real-time smart-meter ingestion is not supported.
- **Single-Worker Rate Limiter:** Process-local sliding-window rate limiting requires `--workers 1`; multi-replica deployments would require a shared backend (e.g., Redis).
- **Artifact Compatibility:** Serialized `.joblib` models require `scikit-learn==1.9.1`, `numpy==2.5.4`, `pandas==3.1.0`, and `joblib==1.5.3` on Python 3.13.
