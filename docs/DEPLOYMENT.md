# PowerPulse Deployment & Operations Guide

This guide covers environment configuration, ML model artifact provisioning, Docker Compose overlays (local development and production Caddy TLS), Alembic migrations, administrator bootstrapping, and Render deployment preparation.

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

### Reproducible Archive & Docker Build Paths (`Path A` vs `Path B`)
1. **Create reproducible archive (`dist/ml-models-v1.tar.gz`):**
   ```bash
   python ml/package_models.py
   ```
   Packages all `96` artifacts (`48` `.joblib` + `48` `*_meta.json`) into a compressed archive (`~256 MiB` / `268,887,419` bytes) with deterministic ordering, manifest, and SHA-256 checksum.
2. **Local Docker Compose (`Path A`):** Leave `MODEL_ARCHIVE_URL` and `MODEL_ARCHIVE_SHA256` unset. `backend/Dockerfile` keeps `/app/ml/models` empty for the read-only host bind mount (`./ml/models:/app/ml/models:ro`).
3. **Remote / Render Build (`Path B`):** Pass `--build-arg MODEL_ARCHIVE_URL=<https-url>` and `--build-arg MODEL_ARCHIVE_SHA256=<64-hex-sha256>`. `backend/scripts/fetch_models.py` enforces HTTPS by default (with query strings, fragments, and embedded credentials rejected), checks a `512 MiB` max download size, verifies SHA-256 before extraction, and validates all `96` extracted files.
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

## 5. Render Deployment Preparation (Not Yet Provisioned)

> **Current Status:** No Render services or PostgreSQL databases have been provisioned, and no public deployment is live. Model archive `dist/ml-models-v1.tar.gz` has been verified locally (`ml/package_models.py`) and is not yet published to external release storage.

**Target Same-Origin Render Architecture:**
1. **Frontend (`Nginx` Docker Web Service):** Terminates public traffic from Render edge, serves static SPA assets (`VITE_API_BASE_URL=""`), and proxies `/api/*` and `/health/*` to `${BACKEND_ORIGIN}` over Render private networking (`PORT` and `BACKEND_ORIGIN` injected into `frontend/nginx.conf.template`).
2. **Backend (Private `FastAPI` Docker Service):** Private internal service running single-worker Uvicorn (`--workers 1`) bound to `${PORT:-8000}` with the 5 required `data/processed/` seed files packaged inside `backend/Dockerfile` (`~1.9 MB`).
3. **Database (`Render PostgreSQL`):** Connected via internal URL (`postgres://` and `postgresql://` auto-normalized to `postgresql+psycopg://` with SSL query parameters preserved).

**Operational Constraints for Future Render Provisioning:**
- **Paid Tier & Same Region:** Render Private Services require a paid tier (not supported on Free Web Services) and all three components must share the same workspace and geographic region.
- **Memory Sizing (`--workers 1`, `RF_CACHE_MAX_SIZE=3`):** `512 MB` is insufficient for the combined GB + RF workload (24-horizon RandomForest inference reaches `~383 MiB` RSS in isolation); `1 GB` is a cautious GB-focused minimum and `2 GB` is preferred for both model families together.
- **Production Security Vars:** `ENVIRONMENT=production`, `DATABASE_URL`, `JWT_SECRET_KEY`, `COOKIE_SECURE=true`, `COOKIE_SAMESITE=lax`, `HTTPS_ENABLED=true`, HTTPS `CORS_ORIGINS` / `CSRF_TRUSTED_ORIGINS` (no `*`), explicit `ALLOWED_HOSTS` (plus `127.0.0.1` for local Docker health checks), and verified platform `TRUSTED_PROXY_CIDRS` upon deployment.
