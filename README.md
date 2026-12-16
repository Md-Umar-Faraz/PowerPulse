# PowerPulse — Household Energy Analytics & 24-Hour Forecasting Platform

> **Historical Dataset Notice:** PowerPulse operates on archived hourly electricity measurements from the **UCI Household Electric Power Consumption dataset covering `2006-12-16` to `2010-11-26`** (34,589 hourly observations). Displayed consumption values and generated forecasts reflect historical household measurements, **not** live smart-meter telemetry.

PowerPulse is a full-stack machine learning forecasting and analytics application that serves pre-trained 24-horizon `GradientBoosting` and `RandomForest` models alongside PostgreSQL persistence, Argon2id + JWT authentication, and a React + TypeScript dashboard behind Nginx.

---

## 1. Architecture

```text
Production (docker-compose.yml + docker-compose.prod.yml):
Browser (HTTPS :443 / HTTP :80 -> 308 redirect)
  └── Caddy (powerpulse-caddy, TLS termination & ACME, ports 80/443)
        │  Persistent volumes: caddy_data, caddy_config
        ▼  Internal Docker network: powerpulse_net
      Nginx (powerpulse-frontend, internal :80)
        ├── Static Vite SPA assets (/usr/share/nginx/html)
        └── Reverse proxy (/api/*, /health/*) ──► FastAPI (powerpulse-backend, internal :8000)
                                                    ├── ML Registry: 24 GradientBoosting (preloaded)
                                                    │                + 24 RandomForest (bounded LRU cache)
                                                    ├── Alembic + SQLAlchemy 2.0
                                                    └── PostgreSQL 16 (powerpulse-db, internal :5432)
                                                          └── Persistent volume: powerpulse_pgdata
```

### Repository Layout
- `backend/` — FastAPI API (`/api/v1/*`, `/health/*`), Alembic migrations, Argon2id/JWT auth, RBAC, sliding-window rate limiter, ML feature builder & registry.
- `frontend/` — React 18, TypeScript, Vite, Tailwind CSS, React Router, Recharts dashboard (`Overview`, `Consumption Analytics`, `Energy Forecast`, `Model Performance`, `Forecast History`, `Admin Users`, `Login`, `Register`).
- `ml/` — Stabilized preprocessing, feature engineering, baseline, training, evaluation, and prediction scripts plus `48` read-only `.joblib` model artifacts in `ml/models/`.
- `data/processed/` — Processed historical dataset (`hourly_energy.csv`), evaluation summaries (`model_comparison.csv`, `evaluation_report.json`, `split_metadata.json`), and validated reference forecast (`forecast_24h.csv`).
- `caddy/` — Production Caddyfile (`caddy/Caddyfile`) for HTTPS/TLS termination and automatic HTTP-to-HTTPS redirect.
- `config/` — Environment templates (`config/.env.example`, `config/.env.prod.example`).
- `docker-compose.yml`, `docker-compose.prod.yml`, `docker-compose.dev.yml` — Shared base services, Caddy TLS production overlay, and host-exposed development overlay.

---

## 2. Prerequisites

- **Docker Engine / Docker Desktop** with **Docker Compose v2+**
- **For local non-Docker development:**
  - **Python 3.13** (`3.13.14` recommended; serialized `.joblib` models require `scikit-learn==1.9.1`, `numpy==2.5.4`, `pandas==3.1.0`, `joblib==1.5.3`)
  - **Node.js 22+** and `npm`
  - **PostgreSQL 16** (or SQLite for unit tests without `TEST_DATABASE_URL`)

### ML Model Artifacts (`.joblib` Provisioning on Fresh Clones / Servers)
- The **48 serialized `.joblib` model binaries** (`24` `GradientBoosting` + `24` `RandomForest` horizons, ~780 MB total) in `ml/models/` are **intentionally excluded from Git** (`.gitignore`), while their **48 `*_meta.json` metadata files are tracked** in Git.
- Any **fresh `git clone` or new deployment server** must receive all 48 `.joblib` files out-of-band (for example via secure file transfer or release artifact storage) into `ml/models/` before starting the stack.
- During startup, the FastAPI backend runs `ModelRegistry.validate_all_artifacts()` and **fails startup** if any of the 48 `.joblib` files or metadata files are missing.
- **Do not retrain or regenerate** existing model artifacts as part of deployment or cleanup; preserve the validated `.joblib` binaries.

Verify all 48 model binaries and 48 metadata files are present before startup:
```bash
# Linux / macOS
ls -1 ml/models/*.joblib | wc -l      # Expected: 48
ls -1 ml/models/*_meta.json | wc -l  # Expected: 48
```
```powershell
# Windows PowerShell
(Get-ChildItem ml/models -Filter *.joblib).Count      # Expected: 48
(Get-ChildItem ml/models -Filter *_meta.json).Count   # Expected: 48
```

#### Reproducible Model Archive & Docker Build-Time Provisioning
- **Current Status:** Model packaging (`ml/package_models.py`) is implemented locally only. The archive has **not yet been published** as a GitHub Release or external artifact, **no Render services or database have been provisioned**, and **Render deployment is not yet ready or performed**.
- To package all 96 artifacts (`48` `.joblib` + `48` `*_meta.json`) into a reproducible archive (`dist/ml-models-v1.tar.gz`) with SHA-256 and manifest:
  ```bash
  python ml/package_models.py
  ```
- **Local Docker Compose (`Path A`):** Leave `MODEL_ARCHIVE_URL` and `MODEL_ARCHIVE_SHA256` unset; `backend/Dockerfile` keeps `/app/ml/models` as a mountpoint for `./ml/models:/app/ml/models:ro` without requiring internet access.
- **Remote Cloud / Render Build (`Path B`):** Pass both `--build-arg MODEL_ARCHIVE_URL=<https-url>` and `--build-arg MODEL_ARCHIVE_SHA256=<64-hex-sha256>`. `backend/Dockerfile` enforces HTTPS by default, verifies SHA-256 and a `512 MiB` max download size before extraction, extracts all 96 files into `/app/ml/models`, and fails the build if any artifact is missing or mismatched.
- **Security Warning:** **Never** pass pre-signed URLs, access tokens, or credentials through Docker build arguments (`MODEL_ARCHIVE_URL`), because Docker image history may expose the expanded `RUN` command. (For local test-server verification only, `ALLOW_INSECURE_HTTP=true` restricts `http://` to loopback/local test hosts and is never for production.)

#### Backend Memory & Render Sizing Recommendations
`RF_CACHE_MAX_SIZE` remains configurable (default `3`, single Uvicorn worker `--workers 1`):
- **512 MB:** Not recommended for the complete `GradientBoosting` + `RandomForest` workload (24-horizon `RandomForest` inference with `RF_CACHE_MAX_SIZE=3` reaches ~383 MiB RSS in isolation before Uvicorn/DB/request overhead).
- **1 GB:** Cautious minimum candidate for `GradientBoosting`-focused deployment, pending validation.
- **2 GB:** Preferred candidate for `GradientBoosting` and `RandomForest` together.

---

## 3. Environment Setup

Copy the appropriate template to `.env` in the repository root (`.env` is gitignored — never commit secrets):

- **Development / local Docker:**
  ```bash
  cp config/.env.example .env
  ```
- **Production deployment:**
  ```bash
  cp config/.env.prod.example .env
  ```
  Then set strong, unique values for `POSTGRES_PASSWORD`, matching `DATABASE_URL`, and `JWT_SECRET_KEY`, and configure `CORS_ORIGINS`, `ALLOWED_HOSTS`, `CSRF_TRUSTED_ORIGINS`, and `TRUSTED_PROXY_CIDRS` for your real domain and edge proxy.

### Trusted Proxy CIDR Configuration (`TRUSTED_PROXY_CIDRS`)
- Inside Python defaults (`backend/app/core/config.py`), `TRUSTED_PROXY_CIDRS` defaults strictly to loopback (`["127.0.0.1/32", "::1/128"]`), and wildcard `/0` ranges (`0.0.0.0/0`, `::/0`) are rejected at startup.
- `get_trusted_client_ip()` only reads `X-Real-IP` / `X-Forwarded-For` when the immediate peer IP belongs to `TRUSTED_PROXY_CIDRS`. Untrusted clients cannot spoof forwarding headers to bypass rate limits.
- **In `config/.env.prod.example`:** `TRUSTED_PROXY_CIDRS` defaults to `["127.0.0.1/32", "::1/128"]`. Before deploying behind Docker Caddy/Nginx or an external TLS reverse proxy, inspect the **exact proxy container IP addresses** (excluding the Docker bridge `.1` gateway and database containers) and configure **only** those `/32` proxy IPs (or verified platform proxy CIDRs):
  ```bash
  docker network inspect powerpulse_powerpulse_net --format "{{range .Containers}}{{.Name}}={{.IPv4Address}} {{end}}"
  # Add only powerpulse-frontend (Nginx) and powerpulse-caddy IP/32 entries, e.g.:
  # TRUSTED_PROXY_CIDRS=["127.0.0.1/32","::1/128","172.21.0.4/32","172.21.0.5/32"]
  ```
- Do **not** blindly trust `0.0.0.0/0`, overly broad private ranges (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), or even the whole Docker bridge `/16` subnet (which includes the `.1` Docker gateway and non-proxy containers). Caddy also explicitly overwrites `X-Forwarded-For` and `X-Real-IP` with `{remote_host}` and strips `CF-Connecting-IP`, `True-Client-IP`, and `Forwarded` so client-spoofed headers cannot traverse the edge. `docker-compose.yml` passes `TRUSTED_PROXY_CIDRS: ${TRUSTED_PROXY_CIDRS:-}` without injecting a fallback, and `Settings` uses `env_ignore_empty=True` so an omitted or blank value fails startup when `ENVIRONMENT=production` (while falling back to loopback-only `["127.0.0.1/32","::1/128"]` in development, and `docker-compose.dev.yml` explicitly supplies that loopback default).

---

## 4. Running with Docker Compose

### Production TLS Stack (`docker-compose.yml` + `docker-compose.prod.yml`)
In production:
- **Only `powerpulse-caddy` is published to the host** on TCP ports **`80`** (HTTP -> HTTPS redirect + ACME HTTP-01 challenge) and **`443`** (HTTPS/TLS termination).
- `powerpulse-frontend` (`:80`), `powerpulse-backend` (`:8000`), and `powerpulse-db` (`:5432`) are **internal only** on `powerpulse_net`.
- **DNS & ACME prerequisites:** Before starting production, point `PUBLIC_DOMAIN` (`A`/`AAAA` DNS record) to the deployment host, ensure inbound firewall rules allow TCP `80` and `443`, and set `PUBLIC_DOMAIN` and `ACME_EMAIL` in `.env` (see `config/.env.prod.example`). Caddy automatically provisions and renews Let's Encrypt certificates and persists them in the `caddy_data` and `caddy_config` Docker volumes.
- **HTTPS Authentication & Cookies:** `ENVIRONMENT=production` enforces `COOKIE_SECURE=true`, `HTTPS_ENABLED=true`, explicit `TRUSTED_PROXY_CIDRS`, `HttpOnly` + `SameSite=lax` refresh cookies, in-memory JWT access tokens, and HTTPS `Origin`/`Referer` CSRF validation for `/api/v1/auth/refresh` and `/api/v1/auth/logout`.

Validate and start production:
```bash
docker run --rm -e PUBLIC_DOMAIN=your-domain.example -e ACME_EMAIL=ops@your-domain.example \
  -v "$(pwd)/caddy/Caddyfile:/etc/caddy/Caddyfile:ro" \
  caddy:2.9-alpine caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile

docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build --wait
docker compose -f docker-compose.yml -f docker-compose.prod.yml ps
```

#### Security Header Ownership (No Duplicates)
| Layer | Headers Owned |
|---|---|
| **Caddy (`powerpulse-caddy`)** | `Strict-Transport-Security: max-age=31536000` (HTTPS only, without `includeSubDomains` until subdomains are verified), suppresses `Server` (`-Server`) |
| **Nginx (`powerpulse-frontend`)** | `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, `Content-Security-Policy` (strips duplicate backend security & HSTS headers on `/api/*` and `/health/*`) |
| **FastAPI (`powerpulse-backend`)** | `Cache-Control: no-store` on `/api/v1/auth/*`, `X-Request-ID`, rate-limit headers (plus fallback security/HSTS headers when accessed directly in dev/Render without Caddy) |

### Development Overlay Stack (`docker-compose.yml` + `docker-compose.dev.yml`)
`docker-compose.dev.yml` does **not** require `PUBLIC_DOMAIN`, `ACME_EMAIL`, or TLS certificates. It enables uvicorn `--reload`, source bind-mounts (`./backend:/app/backend`), loopback `TRUSTED_PROXY_CIDRS`, and host-published ports (`frontend:3000`, `backend:8000`, `db:5432`):

```bash
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --build --wait
```

- Frontend: `http://localhost:3000`
- Backend Swagger UI (dev overlay only): `http://localhost:8000/docs`
- PostgreSQL (dev overlay only): `localhost:5432`

### Render Deployment Preparation (Not Yet Provisioned)

> **Status:** No Render services or database have been created, and no public deployment has occurred. Do **not** assume Static Site CDN rewrites act as an external reverse proxy.

**Target Same-Origin Render Architecture:**
1. **Frontend (`Nginx` Docker Web Service):** Receives public HTTPS traffic from Render's edge, serves the React SPA bundle (`VITE_API_BASE_URL=""`), and reverse-proxies `/api/*` and `/health/*` to FastAPI over Render private networking.
2. **Backend (Private `FastAPI` Docker Service):** Unexposed publicly; runs single-worker Uvicorn (`--workers 1`) bound to `${PORT:-8000}` and connects to Render PostgreSQL via its **internal** connection URL.
3. **Database (`Render PostgreSQL`):** Connected via internal URL (`postgres://` / `postgresql://` auto-normalized to `postgresql+psycopg://`).

**Compatibility, Tier & Region Constraints:**
- **Service Tiers:** Render Private Services (and inbound private-network routing between services) require a **paid Render tier** and are **not** supported on Free Web Services.
- **Same-Region Requirement:** Frontend Nginx, Private FastAPI backend, and Render PostgreSQL must reside in the **exact same Render workspace and geographic region** for private networking.
- **Browser Auth & Cookies:** Because Nginx serves both SPA assets and `/api/*`, browser requests stay **same-origin**, allowing `HttpOnly; Secure; SameSite=lax; Path=/api/v1/auth` refresh cookies without third-party cookie blocking.
- **Parameterized Nginx & Seed Data Packaging:** [`frontend/nginx.conf.template`](frontend/nginx.conf.template) and [`frontend/Dockerfile`](frontend/Dockerfile) use `/etc/nginx/templates/default.conf.template` with `PORT` (default `80`) and `BACKEND_ORIGIN` (default `http://backend:8000`), preserving local Docker Compose while enabling Render dynamic `$PORT` and private upstream injection at runtime. [`backend/Dockerfile`](backend/Dockerfile) packages the 5 required `data/processed/` seed files (`~1.9 MB`, excluding `hourly_features.csv` and `data/raw/`) so fresh PostgreSQL databases can be seeded without host bind mounts.
- **Host Header & Health Checks:** Backend `TrustedHostMiddleware` (`ALLOWED_HOSTS`, no wildcards in production) must explicitly allow the forwarded `Host` header plus `127.0.0.1` for local Docker `HEALTHCHECK` probes on `/health/ready`.
- **Forwarded Headers & `TRUSTED_PROXY_CIDRS` (Pending Verification):** Render edge proxies (Cloudflare-backed) inject `CF-Connecting-IP`, `True-Client-IP`, and `X-Forwarded-For`, and Nginx adds a second hop. Keep `TRUSTED_PROXY_CIDRS` strictly configurable and verify real proxy headers/IP ranges against current Render documentation upon deployment rather than guessing CIDRs or trusting arbitrary headers.
- **Required Production Backend Variables:** `ENVIRONMENT=production`, `DATABASE_URL`, `JWT_SECRET_KEY`, `COOKIE_SECURE=true`, `COOKIE_SAMESITE=lax`, `HTTPS_ENABLED=true`, `CORS_ORIGINS` (`https://...`, no `*`), `CSRF_TRUSTED_ORIGINS` (`https://...`, no `*`), `ALLOWED_HOSTS` (explicit hosts, no `*`), `TRUSTED_PROXY_CIDRS` (explicit non-wildcard CIDRs).

---

## 5. Local Setup (Outside Docker)

### Backend
```bash
cd backend
pip install -r requirements.txt
# Ensure PostgreSQL is running and .env / config/.env has DATABASE_URL pointing to localhost:5432
python -m alembic upgrade head
python -m app.db.seed
uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
```

### Frontend
```bash
cd frontend
npm ci
npm run dev
```

---

## 6. Database Migrations, Seeding & Admin Setup

### Alembic Migrations
`backend/alembic.ini` uses `%(here)s`-anchored paths (`script_location = %(here)s/alembic`, `prepend_sys_path = %(here)s`), so Alembic commands run reliably from the repository root, `backend/`, or `/app` inside the Docker container:

```bash
# Inside running Docker backend container (WORKDIR /app)
docker compose exec -T backend alembic -c /app/backend/alembic.ini current
docker compose exec -T backend alembic -c /app/backend/alembic.ini heads
docker compose exec -T backend alembic -c /app/backend/alembic.ini check

# Apply pending migrations without dropping or resetting data
docker compose exec -T backend alembic -c /app/backend/alembic.ini upgrade head
```

### Idempotent Database Seeding
The backend never auto-seeds on startup. Run the idempotent CLI seeder explicitly:

```bash
docker compose exec backend python -m app.db.seed
# Force re-upsert historical consumption and replace seeded baseline forecast if needed:
# docker compose exec backend python -m app.db.seed --force
```

This populates `hourly_consumption` (`34,589` rows), `model_evaluations` (`48` rows), `evaluation_summaries` (`2` rows), and `1` seeded baseline `forecast_runs` (`24` `forecast_points`).

### Authentication & Administrator Bootstrap
- Registration (`POST /api/v1/auth/register`) always assigns the `user` role; self-elevation to `admin` is rejected.
- Passwords are hashed with **Argon2id**. Access tokens are short-lived JWTs (`15` min default); refresh tokens are single-use rotating tokens stored hashed (`SHA-256`) in `refresh_tokens` and delivered via `HttpOnly`, `SameSite` cookies with CSRF `Origin`/`Referer` validation.
- Bootstrap the initial administrator interactively (recommended so passwords never appear in shell history):
  ```bash
  docker compose exec backend python -m app.db.create_admin --email admin@example.com --full-name "System Admin"
  ```
  Or provide the password via a named environment variable (`--password-env ADMIN_PASSWORD`).

---

## 7. PostgreSQL Backup & Restore

> **Important:** Always store backup files **outside** the `powerpulse_pgdata` Docker volume (e.g. `./backups/`, which is gitignored, and replicate off-host). Never pass PostgreSQL passwords as command-line flags; `docker compose exec -T db ...` connects over the container's local Unix socket without exposing credentials in shell history or process listings. For TCP connections, use a `0600` `.pgpass` file (`PGPASSFILE`).

### Create a Timestamped Custom-Format Backup (`pg_dump -Fc`)

**Linux / macOS (Bash):**
```bash
mkdir -p backups
TS=$(date +%Y%m%d_%H%M%S)
docker compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc --no-owner --no-privileges' > "backups/powerpulse_${TS}.dump"
```

**Windows (PowerShell — avoid `>` stdout redirection, which corrupts binary archives in PowerShell 5.1):**
```powershell
New-Item -ItemType Directory -Force -Path backups | Out-Null
$ts = Get-Date -Format "yyyyMMdd_HHmmss"
$dumpPath = "backups/powerpulse_$ts.dump"
docker compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc --no-owner --no-privileges -f /tmp/powerpulse_backup.dump'
docker cp powerpulse-db:/tmp/powerpulse_backup.dump $dumpPath
docker compose exec -T db rm -f /tmp/powerpulse_backup.dump
```

Inspect the archive contents:
```bash
docker cp backups/powerpulse_<TS>.dump powerpulse-db:/tmp/verify.dump
docker compose exec -T db pg_restore --list /tmp/verify.dump
docker compose exec -T db rm -f /tmp/verify.dump
```

### Safe Restore Verification (Separate Temporary Database)
Never restore directly over the live `powerpulse` database before verifying the dump in an isolated temporary database:

```bash
# 1. Create a temporary verification database
docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d postgres -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS powerpulse_restore_verify;" -c "CREATE DATABASE powerpulse_restore_verify;"'

# 2. Restore custom-format archive into the temporary database
docker cp backups/powerpulse_<TS>.dump powerpulse-db:/tmp/restore.dump
docker compose exec -T db sh -c 'pg_restore -U "$POSTGRES_USER" -d powerpulse_restore_verify --no-owner --no-privileges --exit-on-error /tmp/restore.dump'
docker compose exec -T db rm -f /tmp/restore.dump

# 3. Verify row counts and constraints before any cutover or cleanup
docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d powerpulse_restore_verify -c "SELECT count(*) AS hourly FROM hourly_consumption;" -c "SELECT constraint_type, count(*) FROM information_schema.table_constraints WHERE table_schema='\''public'\'' GROUP BY constraint_type;"'

# 4. Drop temporary verification database after checks pass
docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d postgres -v ON_ERROR_STOP=1 -c "DROP DATABASE powerpulse_restore_verify;"'
```

### Retention Recommendations
- Keep **7 daily**, **4 weekly**, and **3 monthly** encrypted backups on off-host object storage or a separate host volume.
- Run restore verification into a temporary database periodically (and before every major schema upgrade).

---

## 8. Testing

```bash
# Backend suite (SQLite by default, or set TEST_DATABASE_URL for PostgreSQL)
python -m pytest backend/tests -v

# Backend suite against isolated PostgreSQL inside Docker
docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d postgres -c "CREATE DATABASE powerpulse_test;"' || true
docker compose exec -T backend sh -c 'TEST_DATABASE_URL="postgresql+psycopg://powerpulse:<PASS>@db:5432/powerpulse_test" pytest /app/backend/tests -v'

# Frontend unit tests, TypeScript check, and production build
cd frontend
npm test
npm run typecheck
npm run build

# ML pipeline regression tests (from repo root)
cd ..
python ml/test_preprocessing.py
python ml/test_ml.py
```

---

## 9. Dataset Attribution & Licensing

PowerPulse uses data derived from the public **Individual Household Electric Power Consumption** dataset:

- **Dataset Title:** Individual Household Electric Power Consumption
- **Original Creators & Source:** Georges Hebrail and Alice Berard, hosted on the **UCI Machine Learning Repository** ([dataset page](https://archive.ics.uci.edu/dataset/235/individual+household+electric+power+consumption))
- **DOI:** [10.24432/C58K54](https://doi.org/10.24432/C58K54)
- **License:** [Creative Commons Attribution 4.0 International (CC BY 4.0)](https://creativecommons.org/licenses/by/4.0/)
- **Original vs. Derived Artifacts:**
  - *Original dataset (not tracked in Git):* `2,075,259` minute-resolution household measurements from Sceaux, France, spanning December 2006 to November 2010.
  - *Processed derivatives in this repository (`data/processed/`):* Hourly aggregated consumption (`hourly_energy.csv`, `34,589` hourly rows covering `2006-12-16` to `2010-11-26`), chronological train/validation/test split metadata (`split_metadata.json`), baseline/model evaluation summaries (`baseline_results.csv`, `model_comparison.csv`, `evaluation_report.json`), and sample 24-hour forecast artifacts (`forecast_24h.csv`).

PowerPulse transforms the original minute-level measurements into hourly aggregated data and derives additional forecasting, evaluation, and reference artifacts. These are modified derivatives of the original dataset.

---

## 10. Known Limitations

1. **Historical UCI Dataset Only:** Covers `2006-12-16` to `2010-11-26` (no live smart-meter ingestion or real-time telemetry).
2. **Single-Worker Rate Limiter:** `SlidingWindowRateLimiter` uses process-local memory and assumes `--workers 1`. Horizontal scaling across multiple backend replicas requires a shared store (e.g., Redis).
3. **Public DNS Required for ACME Certificates:** Caddy provisions publicly trusted Let's Encrypt certificates only after `PUBLIC_DOMAIN` DNS resolves to the host and ports `80`/`443` are reachable from the internet.
4. **Two-Hop Forwarding Header Requirement:** In `Caddy -> Nginx -> FastAPI`, `Caddy` overwrites `X-Forwarded-For` and `X-Real-IP` with `{remote_host}` and strips `CF-Connecting-IP`/`True-Client-IP`/`Forwarded`; `Nginx` sets `X-Real-IP` to Caddy's IP and appends it to `X-Forwarded-For`. `TRUSTED_PROXY_CIDRS` should list only the exact Caddy and Nginx `/32` proxy IPs (excluding the `.1` Docker gateway) so `get_trusted_client_ip()` walks `X-Forwarded-For` right-to-left past both trusted proxies to isolate per-client IP rate limits. For future Render deployments, live Render proxy IP/header verification remains pending deployment.
5. **Pinned ML Runtime:** Deserializing the `48` `.joblib` artifacts requires `scikit-learn==1.9.1`, `scipy==1.18.1`, `numpy==2.5.4`, `pandas==3.1.0`, and `joblib==1.5.3` on Python `3.13`.
