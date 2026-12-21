# PowerPulse Deployment & Operations Guide

This guide covers environment configuration, ML model artifact provisioning, local Docker Compose overlays (development and production Caddy TLS), Alembic migrations, administrator bootstrapping, and the hosted **Render Free + Neon Free PostgreSQL** deployment architecture.

---

## 1. Environment Configuration (`.env`)

Copy the appropriate template to `.env` in the repository root (`.env` is gitignored—never commit secrets):

- **Development / Local Docker:**
  ```bash
  cp config/.env.example .env
  ```
- **Production:**
  ```bash
  cp config/.env.prod.example .env
  ```

### Docker vs. Host `DATABASE_URL` & Path Settings

`backend/app/core/config.py` (`Settings`) reads `.env` (or `config/.env`). Pay attention to two differences between running inside Docker Compose and running Python directly on your host machine:

| Variable | Inside Docker Compose (`docker-compose.yml`) | Bare-Metal Host Machine (`uvicorn` / `pytest`) |
|---|---|---|
| `DATABASE_URL` | `postgresql+psycopg://powerpulse:<PASS>@db:5432/powerpulse` (`db` is the Compose service hostname) | `postgresql+psycopg://powerpulse:<PASS>@localhost:5432/powerpulse` |
| `DATA_PROCESSED_DIR` | `/app/data/processed` | `data/processed` (relative/host path) |
| `ML_MODELS_DIR` | `/app/ml/models` | `ml/models` (relative/host path) |

*(Note: When running host `pytest` while your root `.env` is configured for Docker `/app/...` paths, pass host overrides as shown in the main README Testing section.)*

---

## 2. ML Model Artifact Provisioning

- **Excluded from Git:** All `48` `.joblib` binaries (`779.25 MiB` / `817,104,168` bytes uncompressed; `~9.8 MB` GradientBoosting + `~769.5 MB` RandomForest) in `ml/models/` are excluded from Git (`.gitignore`), while all `48` `*_meta.json` metadata files are tracked.
- **Startup Validation:** FastAPI calls `ModelRegistry.validate_all_artifacts()` during startup and fails fast if any `.joblib` or `*_meta.json` file is missing or malformed.
- **Preservation:** Do not retrain or overwrite the existing `.joblib` artifacts during deployment or cleanup.

### Local Verification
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

### Reproducible Archives & Docker Build Paths (`Path A` vs `Path B` vs Hosted Single-Service)
1. **Create reproducible archives (`dist/`):**
   ```bash
   # Full 96-file archive (48 .joblib + 48 *_meta.json, ~256 MiB / 268,887,419 bytes)
   python ml/package_models.py

   # GB-only 72-file archive for 512 MB hosted deployment (24 GB .joblib + 48 *_meta.json, 3,336,614 bytes)
   python ml/package_models.py --profile gb-only
   ```
   Both archives use deterministic tar/gzip ordering, manifest generation, and SHA-256 verification. The GB-only package is published as public GitHub Release [`ml-models-gb-v1`](https://github.com/Md-Umar-Faraz/PowerPulse/releases/tag/ml-models-gb-v1) (`ml-models-gb-v1.tar.gz`).
2. **Local Docker Compose (`Path A`):** Leave `MODEL_ARCHIVE_URL` and `MODEL_ARCHIVE_SHA256` unset. `backend/Dockerfile` keeps `/app/ml/models` empty for the read-only host bind mount (`./ml/models:/app/ml/models:ro`).
3. **Remote / Render Builds (`Path B` & Root `Dockerfile`):** Pass `MODEL_ARCHIVE_URL` (HTTPS) and `MODEL_ARCHIVE_SHA256` (64 hex chars). `backend/scripts/fetch_models.py` enforces HTTPS by default (rejecting initial query strings, fragments, and embedded credentials, while restricting query-bearing signed redirects exclusively to `objects.githubusercontent.com` and `release-assets.githubusercontent.com`), checks a `512 MiB` max download size, verifies SHA-256 before extraction, and validates extracted member counts (`72` files for `gb-only`, `96` for `full`).
4. **Security Warning:** **Never** pass pre-signed URLs, tokens, or credentials in `MODEL_ARCHIVE_URL` build args, as Docker image history exposes expanded build commands. (`ALLOW_INSECURE_HTTP=true` is strictly restricted to loopback/local test hosts and must never be used in production.)

---

## 3. Running with Docker Compose

### Development Overlay (`docker-compose.yml` + `docker-compose.dev.yml`)
Starts PostgreSQL (`5432`), Uvicorn `--reload` (`8000`, `/docs` enabled), and Nginx SPA + API proxy (`3000`) without requiring TLS or domain DNS:

```bash
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --build --wait
```

To rebuild and recreate only `backend` and `frontend` without touching an existing `powerpulse-db` container/volume:

```bash
docker compose -f docker-compose.yml -f docker-compose.dev.yml build backend frontend
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --no-deps --wait backend
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --no-deps --wait frontend
```

### Production Caddy TLS Stack (`docker-compose.yml` + `docker-compose.prod.yml`)
- **Edge Isolation:** Only `powerpulse-caddy` exposes host ports `80` and `443`; `frontend`, `backend`, and `db` remain internal on `powerpulse_net`.
- **Prerequisites:** Point `PUBLIC_DOMAIN` DNS (`A`/`AAAA`) at the host, open firewall TCP `80`/`443`, configure `PUBLIC_DOMAIN`, `ACME_EMAIL`, `ENVIRONMENT=production`, `COOKIE_SECURE=true`, `HTTPS_ENABLED=true`, strong `POSTGRES_PASSWORD`/`DATABASE_URL`/`JWT_SECRET_KEY`, and non-wildcard `CORS_ORIGINS`, `CSRF_TRUSTED_ORIGINS`, `ALLOWED_HOSTS`, and `TRUSTED_PROXY_CIDRS`.
- **Validate Caddyfile & Start:**
  ```bash
  docker run --rm -e PUBLIC_DOMAIN=your-domain.example -e ACME_EMAIL=ops@your-domain.example \
    -v "$(pwd)/caddy/Caddyfile:/etc/caddy/Caddyfile:ro" \
    caddy:2.9-alpine caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile

  docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build --wait
  docker compose -f docker-compose.yml -f docker-compose.prod.yml ps
  ```

### Trusted Proxy Configuration (`TRUSTED_PROXY_CIDRS`)
- Python defaults restrict `TRUSTED_PROXY_CIDRS` to loopback (`["127.0.0.1/32", "::1/128"]`) and `Settings` rejects wildcard `/0` ranges (`0.0.0.0/0`, `::/0`) and empty production values (`ENVIRONMENT=production` fails startup unless explicitly supplied).
- Inspect exact Docker proxy IPs (excluding the `.1` bridge gateway and `powerpulse-db`) and configure only those `/32` proxy entries:
  ```bash
  docker network inspect powerpulse_powerpulse_net --format "{{range .Containers}}{{.Name}}={{.IPv4Address}} {{end}}"
  # Example: TRUSTED_PROXY_CIDRS=["127.0.0.1/32","::1/128","<CADDY_IP>/32","<NGINX_IP>/32"]
  ```

---

## 4. Alembic Migrations, Seeding & Admin Setup

`backend/alembic.ini` uses `%(here)s`-anchored paths so migrations work from repo root, `backend/`, or `/app` inside Docker:

```bash
# Inspect and apply pending migrations without dropping data
docker compose exec -T backend alembic -c /app/backend/alembic.ini current
docker compose exec -T backend alembic -c /app/backend/alembic.ini heads
docker compose exec -T backend alembic -c /app/backend/alembic.ini check
docker compose exec -T backend alembic -c /app/backend/alembic.ini upgrade head
```

The backend never auto-seeds on startup. Seed PostgreSQL explicitly (idempotent CLI):

```bash
docker compose exec backend python -m app.db.seed
# Force re-upsert historical consumption and replace seeded baseline forecast:
# docker compose exec backend python -m app.db.seed --force
```

Bootstrap an initial administrator interactively (so passwords never enter shell history):

```bash
docker compose exec backend python -m app.db.create_admin --email admin@example.com --full-name "System Admin"
# Or pass --password-env ADMIN_PASSWORD
```

---

## 5. Hosted Production Deployment (Render Free + Neon Free PostgreSQL)

> **Live Production Service:** [https://powerpulse-h55k.onrender.com](https://powerpulse-h55k.onrender.com)

### Architecture Overview
PowerPulse runs in production as a **single Render Free Web Service** paired with **Neon Free PostgreSQL**, both deployed in **Singapore** (`aws-ap-southeast-1` on Neon):

1. **Single-Service Container (Root [`Dockerfile`](../Dockerfile)):**
   - Multi-stage Docker build: Stage 1 (`node:22-alpine`) builds the React/Vite bundle with `VITE_API_BASE_URL=""` for same-origin API requests; Stage 2 (`python:3.13-slim`) runs FastAPI + single-worker Uvicorn (`--workers 1 --port ${PORT:-8000}`) as non-root `appuser` (`UID 1001`).
   - FastAPI serves `/assets/*` (1-year immutable cache) and React Router SPA routes (`Cache-Control: no-cache`) alongside `/api/v1/*`, `/health/live`, and `/health/ready`, keeping cookies, CSRF, and API traffic strictly same-origin.
   - **GB-Only Profile (`ENABLED_FORECAST_MODELS=GradientBoosting`):** Build-time download fetches [`ml-models-gb-v1.tar.gz`](https://github.com/Md-Umar-Faraz/PowerPulse/releases/tag/ml-models-gb-v1) (`gb-only` profile, verified SHA-256), installing all `24` `GradientBoosting` binaries and all `48` `*_meta.json` metadata files (`0` `RandomForest` binaries) so runtime RSS stays within Render Free's `512 MB` RAM limit.
2. **Probes & Startup Safety:**
   - Render Health Check Path is `/health/live` (returns `200 OK` without hitting Neon during cold starts).
   - `/health/ready` verifies live PostgreSQL `SELECT 1` connectivity and validates all `24` GB models + `48` metadata schemas (`503` otherwise).
   - The application never runs `alembic` migrations or automatic database seeding at startup.
3. **Neon Free PostgreSQL (`production` branch, Singapore):**
   - **Runtime (`DATABASE_URL`):** Uses Neon's **pooled** (`-pooler`) PgBouncer endpoint (`sslmode=require`) with `DB_DISABLE_PREPARED_STATEMENTS=true` (`prepare_threshold=None`), `pool_recycle=240`, `pool_pre_ping=True`, and `connect_timeout=10`.
   - **Operator Administration (`ALEMBIC_DATABASE_URL` / direct `DATABASE_URL`):** Because Render Free Web Services do not provide interactive shell/SSH access, schema migrations (`python -m alembic upgrade head` -> `0002_auth_ownership`), initial seeding (`python -m app.db.seed`), and admin bootstrapping (`python -m app.db.create_admin`) are executed externally by an operator over Neon's **direct** (non-pooled) connection string.

### Render Environment & Build Configuration

Never store or commit actual secrets, connection strings, or generated keys in Git. Configure these variables in the Render dashboard (`list[str]` settings require JSON-array syntax):

| Variable | Set In | Secret? | Purpose |
|---|---|---|---|
| `DATABASE_URL` | Render Env | **Yes** | Neon **pooled** (`-pooler`) TLS PostgreSQL URL used by runtime SQLAlchemy connections (`postgres://` / `postgresql://` auto-normalized to `postgresql+psycopg://`). |
| `JWT_SECRET_KEY` | Render Env | **Yes** | High-entropy random secret for signing `HS256` JWT access tokens. |
| `LOGIN_THROTTLE_SECRET` | Render Env | **Yes** | Distinct high-entropy random secret (>= 32 chars) for HMAC-SHA256 per-account login throttling. |
| `CORS_ORIGINS` | Render Env | No | Explicit HTTPS origin JSON array: `["https://powerpulse-h55k.onrender.com"]`. |
| `CSRF_TRUSTED_ORIGINS` | Render Env | No | Explicit HTTPS origin JSON array for `Origin`/`Referer` validation: `["https://powerpulse-h55k.onrender.com"]`. |
| `ALLOWED_HOSTS` | Render Env | No | Explicit host allowlist JSON array: `["powerpulse-h55k.onrender.com","127.0.0.1"]` (`127.0.0.1` supports container `HEALTHCHECK`). |
| `TRUSTED_PROXY_CIDRS` | Render Env | No | Remains restricted to loopback defaults `["127.0.0.1/32","::1/128"]` (required explicitly in `ENVIRONMENT=production`). |
| `TRUST_CLOUDFLARE_RENDER_IP_HEADER` | Render Env (optional) | No | Currently **`false`** (default). Do **not** assume `CF-Connecting-IP` is live-verified or trusted unless a dedicated live spoof test confirms Render's ingress overwrites the header. |
| `MODEL_ARCHIVE_URL` | Render Env (build arg) | No | Public HTTPS release URL for `ml-models-gb-v1.tar.gz`. |
| `MODEL_ARCHIVE_SHA256` | Render Env (build arg) | No | Expected 64-hex SHA-256 checksum verified prior to archive extraction. |
| `LOG_LEVEL` | Render Env (optional) | No | Structured logging verbosity (`INFO` or `WARNING`). |
| `PORT` | Render-managed | No | Platform-injected listen port bound automatically by Uvicorn (`${PORT:-8000}`). |

*(Note: `ENVIRONMENT=production`, `SERVE_FRONTEND_DIST=true`, `ENABLED_FORECAST_MODELS=GradientBoosting`, `PRELOAD_GRADIENT_BOOSTING=true`, `DEFAULT_MODEL=auto`, `DB_DISABLE_PREPARED_STATEMENTS=true`, `COOKIE_SECURE=true`, `COOKIE_SAMESITE=lax`, and `HTTPS_ENABLED=true` are baked into the root [`Dockerfile`](../Dockerfile).)*

### Security & Proxy Trust Posture
- **Current Proxy Trust:** `TRUSTED_PROXY_CIDRS` remains restricted to `["127.0.0.1/32","::1/128"]`, and `TRUST_CLOUDFLARE_RENDER_IP_HEADER` is **`false`**. `CF-Connecting-IP` is neither trusted nor claimed to be live-verified in this state. Enabling `TRUST_CLOUDFLARE_RENDER_IP_HEADER=true` requires a separate live verification check confirming Render's edge overwrites client-supplied `CF-Connecting-IP` values.
- **Brute-Force Defense:** Regardless of proxy IP sharing, `LOGIN_THROTTLE_SECRET` enforces independent per-account HMAC-SHA256 throttling (`5` attempts / `60s`) across both existing and nonexistent email addresses.

### Operational Limitations & Free-Tier Behavior
- **Render Free Spin-Down:** Free web services spin down after **15 minutes** of no inbound HTTP/WebSocket traffic; waking from sleep takes approximately **60 seconds** (the frontend uses a `65s` timeout for initial cold-start requests).
- **Neon Free Autosuspend:** Neon suspends idle compute after **5 minutes** of inactivity; waking adds a brief delay on the first query (`pool_recycle=240` avoids stale pooled sockets).
- **Shared Quotas & Ephemeral Disk:** Render Hobby workspaces share `750` free instance hours, `5 GB` outbound bandwidth, and `500` build minutes per month across services, and free containers have an ephemeral filesystem with no SSH shell. Neon Free includes `100` CU-hours, `1 GB` storage, and `5 GB` egress per project per month. Do **not** attach external uptime pingers (which burn shared monthly hours and compute).
- **Backups:** See [docs/BACKUP_RESTORE.md](BACKUP_RESTORE.md) for Neon direct-connection `pg_dump -Fc` and local Docker Compose backup procedures.
