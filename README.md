# PowerPulse — Household Energy Analytics & 24-Hour Forecasting Platform

PowerPulse is a full-stack machine learning forecasting and energy analytics platform that serves **48 horizon-specific scikit-learn models** (`GradientBoosting` and `RandomForest` across horizons `1h`–`24h`) behind a FastAPI REST API, PostgreSQL 16 persistence, Argon2id + rotating refresh-cookie authentication, and a responsive React + TypeScript dashboard.

> **Historical Dataset Scope:** PowerPulse operates on archived hourly electricity measurements derived from the **UCI Individual Household Electric Power Consumption dataset covering `2006-12-16` to `2010-11-26`** (`34,589` hourly intervals). Displayed consumption and forecast predictions reflect historical household data rather than live smart-meter telemetry.

<p align="center">
  <img src="docs/screenshots/overview.png" alt="PowerPulse Overview dashboard displaying latest 1.164 kWh KPI, 168h window total 193.2 kWh, GradientBoosting model selection, and 168-hour historical consumption chart" width="860" />
</p>
<p align="center">
  <em>PowerPulse Overview Dashboard — KPI summary, 168-hour historical consumption curve, and active model status.</em>
</p>

---

## Documentation Index

- **[System Architecture](docs/ARCHITECTURE.md)** — Production Caddy/Nginx/FastAPI topology, multi-tab auth concurrency, proxy IP resolution, 7-table schema, and frontend code splitting.
- **[ML Methodology & Evaluation](docs/ML_METHODOLOGY.md)** — Minute-to-hourly aggregation, `90%` coverage gate, chronological splits, 19-feature design, direct 24-horizon architecture, and baseline comparisons.
- **[Backend API Reference](docs/API_REFERENCE.md)** — Complete specification of all `16` HTTP endpoints, RBAC rules, CSRF validation, rate limits, and error envelopes.
- **[Deployment & Operations Guide](docs/DEPLOYMENT.md)** — `.env` setup, Docker vs. host overrides, `.joblib` archive provisioning, Caddy TLS, Alembic migrations, admin bootstrap, and Render prep.
- **[PostgreSQL Backup & Restore](docs/BACKUP_RESTORE.md)** — Timestamped `pg_dump -Fc` workflows, isolated restore verification, and retention guidelines.

---

## 1. Problem Statement & Engineering Objectives

Multi-step household electricity forecasting suffers from error compounding when single-step models recursively feed predictions back as future lags, and production ML web apps frequently break under feature skew (timezone mismatches, gap-corrupted lag windows), unguarded memory usage (`~770 MB` RandomForest ensembles), or weak token-refresh concurrency.

PowerPulse addresses these challenges with five core engineering objectives:

1. **Zero-Leakage Direct Forecasting:** Train 24 independent horizon models (`1h`–`24h`) per family on strict chronological splits (`70% / 15% / 15%`) with exact train/serving feature parity over contiguous naive timestamps (`TIMESTAMP WITHOUT TIME ZONE`).
2. **Memory-Bounded Inference:** Preload lightweight `GradientBoosting` models (`~9.8 MB` total) at startup while serving larger `RandomForest` artifacts (`~769.5 MB` total) via a thread-safe bounded LRU cache (`RF_CACHE_MAX_SIZE=3`).
3. **Production-Grade Auth & Security:** Combine in-memory JWT access tokens, SHA-256 hashed rotating `HttpOnly` refresh cookies with family replay revocation, Web Locks cross-tab refresh coordination, CSRF `Origin`/`Referer` enforcement, RBAC, and trusted-proxy rate limiting.
4. **Full-Stack Observability & Testing:** Validate ML parity, API contracts, transactional rollbacks, accessibility, and multi-tab auth concurrency across backend `pytest`, frontend `Vitest`, and real-browser QA.
5. **Accessible, Responsive UX:** Deliver code-split charts, pagination, and spreadsheet-safe CSV exports across desktop and `360px` mobile viewports.

---

## 2. Key Features & User Workflows

- **Public Energy Analytics (`/`, `/consumption`, `/models`):**
  - **Overview:** Latest observation KPI (`1.164 kWh` at `2010-11-26 20:00`), 168-hour window totals/averages, selected default model indicator, and recent 7-day trend chart.
  - **Consumption Analytics:** Naive-timestamp date filtering, configurable page sizes (`48`–`720` hours), pagination, explicit `<90%` invalid-interval visibility toggle, and formula-injection-safe CSV export.
  - **Model Performance:** Interactive comparison of `GradientBoosting`, `RandomForest`, and `SeasonalNaive` across all 24 horizons (`Test MAE`, `Test RMSE`, `Validation MAE`, `Peak Hours MAE`), hyperparameter tags, and model-family filtering.
- **Authenticated 24h Forecasting & History (`/forecast`, `/history`):**
  - Run `auto` (selected default), `GradientBoosting`, or `RandomForest` 24-hour forecasts from curated presets or custom naive origins (`168h` contiguous history validated live).
  - Persist runs and 24 hourly forecast points atomically to PostgreSQL, filter personal/seeded history by model, preserve selected run in URL (`?run=<uuid>`), and export runs to CSV.
- **RBAC User Administration (`/admin/users`):**
  - Monitor live `/health/ready` database and ML cache readiness, paginate accounts, toggle `user`/`admin` roles, activate/deactivate accounts (with confirmation guard and active-session revocation), and enforce self-protection against admin self-demotion/deactivation.

---

## 3. Application Screenshots

All screenshots below were captured from the running containerized PowerPulse application (`http://localhost:3000`).

### 24-Hour Energy Forecast (Actual Model Predictions)

Authenticated users run 24-horizon (`T+1h` through `T+24h`) predictions from historical origins and persist every forecast run to PostgreSQL. The capture below demonstrates actual **`GradientBoosting`** model inference from origin `2010-11-26 20:00` (`33.43 kWh` predicted total, `2.429 kWh` peak at `23h`, `120.5 ms` inference time, and CSV export):

<img src="docs/screenshots/forecast.png" alt="PowerPulse 24-Hour Energy Forecast page showing a generated GradientBoosting forecast curve, 33.43 kWh total prediction, 2.429 kWh peak at 23h, and hourly breakdown table" width="840" />

### Consumption Analytics

Filter archived hourly observations across naive dataset timestamps, inspect interval minute coverage (`>= 90%` validity threshold), toggle invalid hours, paginate results, and export CSV files safely:

<img src="docs/screenshots/consumption.png" alt="PowerPulse Consumption Analytics page showing date filters, 168-hour trend chart, CSV export button, and hourly observations table" width="840" />

### Model Performance & Evaluation

Compare **`GradientBoosting`** (`0.4144` Test MAE, selected by lowest validation MAE `0.4866`) against **`RandomForest`** (`0.4219` Test MAE) and the **`SeasonalNaive`** baseline across all 24 horizons:

<img src="docs/screenshots/models.png" alt="PowerPulse Model Performance page showing GradientBoosting and RandomForest metric cards, hyperparameter badges, and 1h to 24h MAE comparison chart" width="840" />

### Responsive Mobile Layout (`390x844`)

Full responsive support down to narrow mobile viewports (`360px`–`390px`), featuring accessible drawer navigation, stacked KPI cards, unclipped chart axes, and horizontally contained data tables:

<img src="docs/screenshots/mobile.png" alt="PowerPulse mobile responsive Overview screen at 390x844 showing hamburger navigation button, historical dataset banner, and stacked KPI cards" width="300" />

---

## 4. System Architecture

PowerPulse decouples static frontend delivery, API/ML inference, and relational persistence behind a reverse-proxy boundary so browser authentication stays strictly **same-origin**:

```text
Browser ──(HTTPS :443 via Caddy in prod | HTTP :3000 in dev)──► Nginx (powerpulse-frontend)
                                                                  ├── Static React SPA (/assets/*, /)
                                                                  └── Proxy (/api/*, /health/*)
                                                                        │
                                                                        ▼
                                                                  FastAPI (powerpulse-backend :8000)
                                                                    ├── ModelRegistry (24 GB preloaded + 24 RF LRU)
                                                                    ├── Auth, RBAC, CSRF, Sliding-Window Rate Limit
                                                                    └── PostgreSQL 16 (powerpulse-db :5432, pgdata)
```

For request-lifecycle details, security header ownership, multi-tab Web Locks session synchronization, and two-hop proxy trust (`Caddy -> Nginx -> FastAPI`), see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

---

## 5. Technology Stack

| Layer | Technologies |
|---|---|
| **Frontend** | React `18.3`, TypeScript `5.6`, Vite `6`, Tailwind CSS `3.4`, React Router `7`, Recharts `2.15`, Axios `1.7`, Lucide Icons |
| **Backend API** | FastAPI `0.162`, Uvicorn `0.54`, Pydantic `2.14` / `pydantic-settings`, SQLAlchemy `2.0`, Alembic `1.20`, `psycopg 3.2` |
| **Auth & Security** | `pwdlib[argon2]` (Argon2id), `PyJWT` (`HS256`), rotating `SHA-256` refresh tokens, CSRF origin validation, `TrustedHostMiddleware` |
| **ML & Data** | Python `3.13`, `scikit-learn 1.9.1`, `pandas 3.1.0`, `numpy 2.5.4`, `scipy 1.18.1`, `joblib 1.5.3` |
| **Database & Proxy** | PostgreSQL `16` (`alpine`), Nginx `1.27` (`alpine`), Caddy `2.9` (`alpine`, production TLS overlay) |
| **Testing** | Backend `pytest 8.4` + `httpx` (`8` suites), Frontend `Vitest 2.1` + Testing Library (`11` suites, `72` tests), ML pipeline test scripts |

---

## 6. ML Dataset & Preprocessing

Raw measurements (`2,075,259` 1-minute rows from Sceaux, France) are aggregated by [`ml/preprocessing.py`](ml/preprocessing.py) into `34,589` hourly intervals spanning `2006-12-16 17:00:00` to `2010-11-26 21:00:00`:

- **Energy Conversion:** `Energy (kWh) = sum(Global_active_power_kW) / 60.0` over valid minutes in each hour.
- **90% Coverage Threshold (`COVERAGE_THRESHOLD = 0.90`):** An hour is marked valid (`is_valid = True`) only when at least `54` of `60` minute readings exist (`34,143` valid hours; `446` invalid hours set to `energy_kwh = NaN` without imputation across gaps).
- **Chronological Split (`70% / 15% / 15%`):**
  - **Train:** `24,212` hours (`2006-12-16 17:00:00` – `2009-09-20 12:00:00`)
  - **Validation:** `5,188` hours (`2009-09-20 13:00:00` – `2010-04-24 16:00:00`)
  - **Test:** `5,189` hours (`2010-04-24 17:00:00` – `2010-11-26 21:00:00`)

---

## 7. Feature Engineering

Every forecast origin $T$ is aligned onto an explicit contiguous 168-hour grid `[T - 167h .. T]` (`pd.date_range`) in [`ml/feature_engineering.py`](ml/feature_engineering.py) and [`backend/app/ml/feature_builder.py`](backend/app/ml/feature_builder.py). Missing or invalid hours inside `[T - 167h .. T]` fail fast (`HTTP 422`) rather than shifting lags across gaps.

Each horizon $h \in \{1, \dots, 24\}$ uses **19 features** (`8` base historical + `11` horizon-specific calendar features for target $T + h$):

- **Lag Features (4):** `lag_1h` ($T$), `lag_24h` ($T-23\text{h}$), `lag_48h` ($T-47\text{h}$), `lag_168h` ($T-167\text{h}$)
- **Rolling Statistics (4):** `rolling_mean_24h`, `rolling_mean_168h`, `rolling_std_24h`, `rolling_std_168h` (`ddof=1`)
- **Calendar & Cyclical Features (11 at $T + h$):** `hour_{h}h`, `day_of_week_{h}h`, `day_of_month_{h}h`, `month_{h}h`, `is_weekend_{h}h`, `hour_sin/cos_{h}h`, `dow_sin/cos_{h}h`, `month_sin/cos_{h}h`

---

## 8. 24-Horizon Direct Forecasting Methodology

PowerPulse uses **24 direct horizon-specific models per family** (`48` model binaries combined: `24` `GradientBoostingRegressor` + `24` `RandomForestRegressor`, paired with `48` `*_meta.json` metadata files):

- **Direct over Recursive:** Predicting each target hour $T + h$ directly eliminates multi-step feedback error compounding.
- **Metadata Parity & Runtime Validation:** Each horizon checks feature column order against its `*_meta.json`, rejects non-finite (`NaN`/`inf` via `math.isfinite`) or negative (`< 0.0`) model outputs (`HTTP 503`), and persists all 24 points in a single ACID transaction.
- **Model Hyperparameters:** `GradientBoosting` (`n_estimators=100`, `max_depth=5`, `learning_rate=0.1`, `min_samples_split=5`, `min_samples_leaf=2`); `RandomForest` (`n_estimators=100`, `max_depth=15`, `min_samples_split=5`, `min_samples_leaf=2`).

Full mathematical details and per-horizon breakdowns are in [docs/ML_METHODOLOGY.md](docs/ML_METHODOLOGY.md).

---

## 9. Model Evaluation & Baseline Comparison

Verified across all 24 horizons against the **`SeasonalNaive`** baseline (`T + h - 24`, same hour previous day) from [`data/processed/evaluation_report.json`](data/processed/evaluation_report.json) and [`data/processed/baseline_results.csv`](data/processed/baseline_results.csv):

| Model | Val MAE | Val RMSE | Test MAE | Test RMSE | Peak Test MAE (`17:00–21:00`) | MAE Gain vs Baseline | RMSE Gain vs Baseline | Status |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| **SeasonalNaive** (`T+h-24`) | 0.6638 | 0.9552 | 0.5107 | 0.7601 | — | — | — | Baseline |
| **RandomForest** (24 models) | 0.4920 | 0.6789 | 0.4219 | 0.5822 | 0.4196 | +17.4% | +23.4% | Alternative |
| **GradientBoosting** (24 models) | **0.4866** | **0.6635** | **0.4144** | **0.5718** | **0.4113** | **+18.8%** | **+24.8%** | **Selected** |

*Selection rule: `Lowest overall validation MAE` (`0.4866` < `0.4920`). At horizon `1h`, `GradientBoosting` reaches `0.3279` Test MAE (`+36.1%` vs `SeasonalNaive` `0.5130`).*

---

## 10. Backend API Overview

FastAPI serves **16 endpoints** (`2` health probes + `14` `/api/v1/*` endpoints) with normalized JSON error envelopes and sliding-window rate limiting (`5` register, `10` login, `30` refresh, `20` forecast per `60s`):

| Group | Endpoints | Auth / Access |
|---|---|---|
| **Health** (2) | `GET /health/live`, `GET /health/ready` | Public (checks DB + 48 model/metadata files) |
| **Auth** (5) | `POST /api/v1/auth/{register,login,refresh,logout}`, `GET /api/v1/auth/me` | Public / Refresh cookie + CSRF / Bearer JWT |
| **Consumption** (2) | `GET /api/v1/consumption`, `GET /api/v1/consumption/latest` | Public |
| **Forecasts** (3) | `POST /api/v1/forecast/generate`, `GET /api/v1/forecast`, `GET /api/v1/forecast/{forecast_run_id}` | Bearer JWT (owner or admin scoped) |
| **Models** (2) | `GET /api/v1/models`, `GET /api/v1/models/evaluations` | Public |
| **Admin** (2) | `GET /api/v1/admin/users`, `PATCH /api/v1/admin/users/{user_id}` | Bearer JWT (`admin` role only) |

Full schemas, query limits, and status codes are documented in [docs/API_REFERENCE.md](docs/API_REFERENCE.md).

---

## 11. Database Schema & Authentication

PostgreSQL 16 persists **7 Alembic-managed tables** ([`backend/app/db/models.py`](backend/app/db/models.py)):

- **`users` & `refresh_tokens`:** Argon2id password hashes, `role IN ('user', 'admin')` (`register` enforces `'user'`), `SHA-256` rotating refresh tokens with `family_id` replay-attack revocation.
- **`hourly_consumption`:** Naive `TIMESTAMP WITHOUT TIME ZONE` primary key, `coverage_pct`, `is_valid`, `data_split`, non-negative energy check.
- **`model_evaluations` & `evaluation_summaries`:** 48 per-horizon rows + 2 family summaries with `split_metadata` (`JSONB`).
- **`forecast_runs` & `forecast_points`:** Atomic forecast headers + 24 cascade-deleted prediction points (`predicted_energy_kwh >= 0.0`).

---

## 12. Quick-Start Installation (Local Setup Outside Docker)

### Prerequisites
- **Python `3.13`** (`3.13.14` recommended — `.joblib` models require `scikit-learn==1.9.1`, `numpy==2.5.4`, `pandas==3.1.0`, `joblib==1.5.3`)
- **Node.js `22+`** and `npm`
- **PostgreSQL `16`**
- All **48 `.joblib`** files and **48 `*_meta.json`** files present in `ml/models/`

### Backend (Python Virtual Environment)
1. Copy `config/.env.example` to `.env` and update **host** settings:
   - Set `DATABASE_URL=postgresql+psycopg://powerpulse:<YOUR_PASSWORD>@localhost:5432/powerpulse` (use `localhost`, not the Docker hostname `db`).
   - Set `DATA_PROCESSED_DIR=data/processed` and `ML_MODELS_DIR=ml/models` (host paths rather than `/app/...`).
   - Set a strong `JWT_SECRET_KEY`.
2. Create a virtual environment, install dependencies, migrate, seed, and start Uvicorn:
   ```bash
   python -m venv .venv
   # Linux / macOS: source .venv/bin/activate
   # Windows PowerShell: .venv\Scripts\Activate.ps1
   pip install -r backend/requirements.txt

   # From repo root so ./.env is loaded (with .venv active):
   python -m alembic -c backend/alembic.ini upgrade head

   # Run the idempotent seeder and bootstrap admin from repo root (loads ./.env & data/processed):
   # Linux / macOS:
   PYTHONPATH=backend python -m app.db.seed
   PYTHONPATH=backend python -m app.db.create_admin --email admin@example.com --full-name "System Admin"
   # Windows PowerShell:
   # $env:PYTHONPATH="backend"; python -m app.db.seed
   # $env:PYTHONPATH="backend"; python -m app.db.create_admin --email admin@example.com --full-name "System Admin"

   python -m uvicorn --app-dir backend app.main:app --host 127.0.0.1 --port 8000 --reload
   ```

### Frontend (Standalone Vite Dev Server)
Standalone Vite reads [`frontend/.env.development`](frontend/.env.development) (`VITE_API_BASE_URL=http://localhost:8000`), which pairs with the backend's dev CORS allowlist (`http://localhost:5173`):

```bash
cd frontend
npm ci
npm run dev
```

Open `http://localhost:5173` (API docs at `http://localhost:8000/docs`).

---

## 13. Docker Setup & ML Artifact Provisioning

### ML Artifact Provisioning (Important for Fresh Clones)
- The **48 `.joblib` binaries** (`779.25 MiB` / `817,104,168` bytes uncompressed: `~9.8 MB` GradientBoosting + `~769.5 MB` RandomForest) in `ml/models/` are excluded from Git (`.gitignore`), while all **48 `*_meta.json`** files are tracked.
- FastAPI validates all 96 files at startup (`ModelRegistry.validate_all_artifacts()`) and **refuses to start** if any binary or metadata file is missing.
- Verify artifacts locally:
  ```bash
  # Bash:       ls -1 ml/models/*.joblib | wc -l && ls -1 ml/models/*_meta.json | wc -l   # Expected: 48, 48
  # PowerShell: (Get-ChildItem ml/models -Filter *.joblib).Count; (Get-ChildItem ml/models -Filter *_meta.json).Count
  ```
- **Archive & Remote Build Support:** `python ml/package_models.py` builds a deterministic compressed archive (`dist/ml-models-v1.tar.gz`, `~256 MiB` / `268,887,419` bytes — well below the `512 MiB` ceiling in [`backend/scripts/fetch_models.py`](backend/scripts/fetch_models.py)). Local Compose (`Path A`) bind-mounts `./ml/models`; remote Docker builds (`Path B`) accept `MODEL_ARCHIVE_URL` (HTTPS) + `MODEL_ARCHIVE_SHA256`.

### Run the Full Stack with Docker Compose (Development Overlay)
1. Copy `config/.env.example` to `.env` (keep `DATABASE_URL=...@db:5432/powerpulse` for Docker networking and set `POSTGRES_PASSWORD` + `JWT_SECRET_KEY`).
2. Start services, run migrations, seed data, and optionally bootstrap an admin:
   ```bash
   docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --build --wait
   docker compose exec -T backend alembic -c /app/backend/alembic.ini upgrade head
   docker compose exec backend python -m app.db.seed
   docker compose exec backend python -m app.db.create_admin --email admin@example.com --full-name "System Admin"
   ```
   - **Dashboard (Nginx SPA + `/api` proxy):** `http://localhost:3000`
   - **Backend Swagger UI:** `http://localhost:8000/docs`

For production Caddy TLS deployment (`docker-compose.yml` + `docker-compose.prod.yml`), trusted proxy CIDRs, Render deployment preparation (not yet provisioned), and PostgreSQL backup/restore procedures, see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) and [docs/BACKUP_RESTORE.md](docs/BACKUP_RESTORE.md).

---

## 14. Testing & Verification

### Backend Tests (`8` Test Modules in `backend/tests/`)
By default, `pytest` uses an isolated temporary SQLite database unless `TEST_DATABASE_URL` is set. **Note:** If your root `.env` defines Docker container paths (`DATA_PROCESSED_DIR=/app/data/processed`, `ML_MODELS_DIR=/app/ml/models`), override them to repo-relative paths when running `pytest` on the host:

```bash
# Linux / macOS (host)
DATA_PROCESSED_DIR=data/processed ML_MODELS_DIR=ml/models pytest backend/tests -v
```
```powershell
# Windows PowerShell (host)
$env:DATA_PROCESSED_DIR="data/processed"; $env:ML_MODELS_DIR="ml/models"; python -m pytest backend/tests -v
```
```bash
# Against isolated PostgreSQL inside running Docker dev containers (Bash; safe to repeat)
docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d postgres -v ON_ERROR_STOP=1' <<'SQL'
SELECT 'CREATE DATABASE powerpulse_test'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'powerpulse_test')\gexec
SQL
docker compose exec -T backend sh -c 'TEST_DATABASE_URL="postgresql+psycopg://<POSTGRES_USER>:<POSTGRES_PASSWORD>@db:5432/powerpulse_test" pytest /app/backend/tests -v'
```
```powershell
# Against isolated PostgreSQL inside running Docker dev containers (Windows PowerShell; safe to repeat)
"SELECT 'CREATE DATABASE powerpulse_test' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'powerpulse_test')\gexec" | docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d postgres -v ON_ERROR_STOP=1'
docker compose exec -T backend sh -c 'TEST_DATABASE_URL="postgresql+psycopg://<POSTGRES_USER>:<POSTGRES_PASSWORD>@db:5432/powerpulse_test" pytest /app/backend/tests -v'
```

### Frontend Tests (`11` Suites, `72` Tests), Typecheck & Production Build
```bash
cd frontend
npm test
npm run typecheck
npm run build
```

### ML Pipeline Verification (Repository Root)
```bash
cd ..   # Return from frontend/ if running sequentially; omit if already at repository root
python ml/test_preprocessing.py
python ml/test_ml.py
```

---

## 15. Known Limitations

1. **Historical Dataset Only:** Data ends at `2010-11-26 21:00:00`; no real-time smart-meter ingestion or streaming pipeline is connected.
2. **Process-Local Rate Limiter:** `SlidingWindowRateLimiter` uses in-memory storage assuming `--workers 1`; multi-replica backend scaling requires a shared store (e.g., Redis).
3. **Out-of-Band `.joblib` Delivery:** The 48 `.joblib` binaries (`779.25 MiB` uncompressed) are not stored in Git and must be mounted locally or fetched via verified `MODEL_ARCHIVE_URL` + `MODEL_ARCHIVE_SHA256` on new hosts.
4. **Render Deployment Not Yet Provisioned:** Render compatibility (dynamic `$PORT`, URL normalization, `nginx.conf.template`, `ml/package_models.py`) is implemented locally, but cloud services, external archive hosting, and live Render proxy CIDRs remain unprovisioned.
5. **Pinned ML Stack:** Serialized `.joblib` files require Python `3.13` with `scikit-learn==1.9.1`, `scipy==1.18.1`, `numpy==2.5.4`, `pandas==3.1.0`, and `joblib==1.5.3`.

---

## 16. Future Improvements

- **GitHub Actions CI/CD:** Automated pipeline running `pytest`, `Vitest`, `tsc --noEmit`, Docker builds, and security checks on every pull request.
- **Distributed Rate Limiting & Caching:** Redis backend for multi-worker/multi-instance rate limiting and shared inference caching.
- **Model Monitoring & Uncertainty Intervals:** Prediction quantile/interval bands (`p10`/`p90`), automated drift detection, and scheduled retraining/ONNX evaluation.
- **Live Telemetry Ingestion:** Optional MQTT/REST meter-ingestion adapter and external release hosting for versioned model archives.

---

## 17. Dataset Attribution & License

PowerPulse uses data derived from the public **Individual Household Electric Power Consumption** dataset:

- **Dataset Title:** Individual Household Electric Power Consumption
- **Creators & Source:** Georges Hebrail and Alice Berard — **UCI Machine Learning Repository** ([dataset page](https://archive.ics.uci.edu/dataset/235/individual+household+electric+power+consumption))
- **DOI:** [10.24432/C58K54](https://doi.org/10.24432/C58K54)
- **License:** [Creative Commons Attribution 4.0 International (CC BY 4.0)](https://creativecommons.org/licenses/by/4.0/)
- **Original vs. Derived Artifacts:** The untracked raw dataset contains `2,075,259` minute-level measurements (Dec 2006 – Nov 2010). Tracked artifacts under `data/processed/` (`hourly_energy.csv` with `34,589` hourly rows, `split_metadata.json`, `baseline_results.csv`, `model_comparison.csv`, `evaluation_report.json`, and `forecast_24h.csv`) are modified derivatives created for 24-hour forecasting, evaluation, and reference verification.
