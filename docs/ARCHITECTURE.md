# PowerPulse System Architecture

PowerPulse supports two deployment topologies: a multi-container local Docker Compose stack (full 48-model mode) and a hosted single-service Render Free + Neon Free PostgreSQL stack (`GradientBoosting`-only mode). Both preserve strict **same-origin** browser authentication.

---

## 1. Deployment Topologies

### A. Local Docker Compose (`docker-compose.yml` + `docker-compose.dev.yml` / `docker-compose.prod.yml`)

In local/VPS Compose deployments, containers communicate over a private Docker bridge network (`powerpulse_net`) with both model families enabled (`24` preloaded `GradientBoosting` + `24` LRU-cached `RandomForest`):

```text
Browser ──(HTTPS :443 via Caddy in prod | HTTP :3000 in dev)──► Nginx (powerpulse-frontend)
                                                                  ├── Static Vite SPA bundle
                                                                  └── Same-origin proxy (/api/*, /health/*)
                                                                        │
                                                                        ▼
                                                                  FastAPI (powerpulse-backend :8000, --workers 1)
                                                                    ├── ModelRegistry: 24 GradientBoosting (preloaded)
                                                                    │                + 24 RandomForest (bounded LRU cache, max 3)
                                                                    ├── SlidingWindowRateLimiter + Trusted Proxy IP Resolver
                                                                    ├── SQLAlchemy 2.0 + Alembic
                                                                    └── PostgreSQL 16 (powerpulse-db :5432, pgdata)
```

In production Caddy TLS mode (`docker-compose.prod.yml`), **only `powerpulse-caddy`** exposes host ports (`80` and `443`); in development mode (`docker-compose.dev.yml`), Nginx is exposed on `http://localhost:3000`, Uvicorn `--reload` on `http://localhost:8000`, PostgreSQL on `localhost:5432`, and optional standalone Vite dev server on `http://localhost:5173`.

### B. Hosted Render Deployment (Single-Service Root `Dockerfile` + Neon PostgreSQL)

For `$0/month` free-tier hosting (`https://powerpulse-h55k.onrender.com`), the root [`Dockerfile`](../Dockerfile) packages the built React SPA and FastAPI backend into a single **512 MB RAM** Render Free Web Service (Singapore) connected to **Neon Free PostgreSQL** (Singapore):

```text
Browser ──(HTTPS)──► Render Web Service (root Dockerfile, --workers 1, appuser UID 1001)
                       ├── FastAPI SPA Serving (SERVE_FRONTEND_DIST=true)
                       │     ├── /assets/* (_ImmutableAssetsStaticFiles, 1-year immutable cache)
                       │     └── GET/HEAD SPA fallback (index.html, Cache-Control: no-cache)
                       ├── API & Health (/api/v1/*, /health/live, /health/ready)
                       └── ModelRegistry (ENABLED_FORECAST_MODELS=GradientBoosting, 24 GB + 48 meta)
                             │
                             ▼ (TLS PgBouncer pooler, DB_DISABLE_PREPARED_STATEMENTS=true)
                       Neon Free PostgreSQL 16 (Singapore, production branch)
```

---

## 2. Backend Architecture (`backend/`)

### Request Processing Pipeline

1. **`TrustedHostMiddleware`** validates the `Host` header against `ALLOWED_HOSTS` (rejecting wildcards in production).
2. **`CORSMiddleware`** enforces exact origin allowlists (`CORS_ORIGINS`, HTTPS-only with no wildcards in production, `allow_credentials=True`).
3. **Observability & Security Middleware** assigns/validates `X-Request-ID`, extracts the trusted client IP via `get_trusted_client_ip()`, emits structured JSON request logs, and attaches `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, `Cache-Control: no-store` on `/api/v1/auth/*`, `Content-Security-Policy` (`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self';`) when `SERVE_FRONTEND_DIST=true`, and HSTS (`max-age=31536000`) when `HTTPS_ENABLED=true`.
4. **Router & Service Layers** separate HTTP routing (`app/api/v1/`), dependency/security guards (`app/api/dependencies.py`), business/ML orchestration (`app/services/`), and SQLAlchemy persistence (`app/db/`). When `SERVE_FRONTEND_DIST=true`, `health_router` and `api_v1_router` are registered before `/assets` (`_ImmutableAssetsStaticFiles`) and a last-priority `StarletteHTTPException` `404` SPA fallback handler (`_resolve_safe_spa_target`), which serves `index.html` (`Cache-Control: no-cache`) for React Router paths while rejecting traversal, null bytes, backslashes, symlinks, dotfiles, missing asset extensions, and unknown `/api/*` or `/health/*` routes across all HTTP methods (returning JSON `404` rather than HTML).
5. **Global Exception Handlers** normalize domain errors (`PowerPulseError` subclasses, preserving `X-RateLimit-*`, `Retry-After`, and `WWW-Authenticate` headers on `401`/`429`), database faults, and unexpected errors into a consistent `{"error": {"code", "message", "details"}}` JSON envelope.

### Memory-Bounded ML Registry (`app/ml/model_registry.py`) & Single-Worker Constraints

At application startup (`lifespan`), FastAPI initializes `ModelRegistry` with `ENABLED_FORECAST_MODELS` (default `["GradientBoosting", "RandomForest"]` locally; `["GradientBoosting"]` in the hosted image) and calls `validate_all_artifacts()`:

- **Full Local Mode (48 binaries + 48 metadata files):** Preloads all `24` `GradientBoosting` models (`~9.8 MB` on disk) and serves `24` `RandomForest` artifacts (`~769.5 MB` on disk) lazily via a thread-safe `OrderedDict` LRU cache (`RF_CACHE_MAX_SIZE=3`, configurable `1..24`).
- **Hosted GB-Only Mode (`ENABLED_FORECAST_MODELS=GradientBoosting`):** Requires and preloads only the `24` `GradientBoosting` `.joblib` binaries while still validating all `48` `*_meta.json` metadata files so model comparisons remain complete without exceeding Render Free's `512 MB` RAM limit (`--workers 1` keeps both the model registry and process-local `SlidingWindowRateLimiter` bounded within one worker).
- **Neon PgBouncer & Connection Pool Tuning (`app/db/session.py`):** Sets `DB_DISABLE_PREPARED_STATEMENTS=true` (`connect_args["prepare_threshold"] = None` for `psycopg` transaction-pooler compatibility), `connect_timeout=10`, `pool_pre_ping=True`, `pool_recycle=240` (recycling connections under Neon's 5-minute autosuspend window), `pool_timeout=15`, `pool_size=5`, and `max_overflow=5`.

---

## 3. Authentication, Concurrency & Reverse-Proxy Security

### Token Lifecycle & Session Storage

- **Password Hashing:** `pwdlib` using **Argon2id**.
- **Access Tokens:** Short-lived **HS256 JWTs** (`15` min default) held **strictly in JavaScript memory** inside the frontend API client—never written to `localStorage`, `sessionStorage`, or JS-readable cookies.
- **Refresh Tokens:** Cryptographically random opaque tokens hashed with **SHA-256** and persisted in PostgreSQL (`refresh_tokens` with `family_id` and `replaced_by_id`). Delivered exclusively via `HttpOnly`, `SameSite=lax` (configurable) cookies scoped to `Path=/api/v1/auth` (`Secure=true` enforced in production).
- **Atomic Rotation & Replay Detection:** `/api/v1/auth/refresh` acquires a row-level lock on the token record (`SELECT ... FOR UPDATE`). Presenting an already-rotated or revoked refresh token immediately revokes the entire `family_id` session tree.
- **CSRF Protection:** Cookie-backed endpoints (`/api/v1/auth/refresh` and `/api/v1/auth/logout`) validate normalized `Origin` / `Referer` headers against `CSRF_TRUSTED_ORIGINS` (or `CORS_ORIGINS`), rejecting missing/cross-origin headers in production.
- **Role-Based Access Control:** Public self-registration (`/api/v1/auth/register`) always assigns `role="user"`. Administrative routes (`/api/v1/admin/*`) enforce `role="admin"`, and admins cannot demote or deactivate their own active account.
- **Rate Limiting & Per-Account HMAC Login Throttling (`app/core/rate_limit.py`):** In addition to sliding-window IP limits on `/register` (`5/60s`), `/login` (`10/60s`), and `/refresh` (`30/60s`) plus per-user limits on `/forecast/generate` (`20/60s`), `/login` enforces an independent per-account bucket (`5/60s`) keyed by an HMAC-SHA256 digest of the normalized email using a domain-separated key derived from `LOGIN_THROTTLE_SECRET` (preventing raw email storage in memory or logs and counting both existing and nonexistent accounts).

### Frontend Multi-Tab & Race-Free Refresh Coordination (`frontend/src/api/client.ts`)

1. **Single-Flight Refresh + Epoch Counter (`authEpoch`):** Concurrent `401` responses within a tab share one `inflightRefresh` promise. Both `AuthContext.logout()` and `logoutSessionWithLock()` bump `authEpoch` immediately via `invalidateAuthSession()`, preventing any in-flight refresh from resurrecting a logged-out session.
2. **Cross-Tab Web Locks (`navigator.locks`):** Refresh and logout network calls execute under an exclusive `powerpulse_auth_refresh` lock (`withCrossTabRefreshLock`) so concurrent tabs do not trigger false refresh-token replay revocations (failing closed if Web Locks are unavailable or time out).
3. **`BroadcastChannel` Sync:** Logout and refresh completion events propagate across open tabs via `powerpulse_auth_events` (non-secret coordination metadata only).
4. **Cold-Start Resilience (`COLD_START_REQUEST_TIMEOUT_MS = 65000`):** Ordinary mid-session calls keep a `30s` default timeout (`DEFAULT_REQUEST_TIMEOUT_MS`), while boot-time session restoration and initial idempotent `GET` requests use a `65s` per-request timeout to tolerate free-tier cold starts.

### Security Header Ownership & Reverse-Proxy IP Resolution

| Layer / Mode | Security Headers Owned | Forwarding / Proxy Behavior |
|---|---|---|
| **Caddy** (`powerpulse-caddy`, Compose prod) | `Strict-Transport-Security: max-age=31536000` (HTTPS only), suppresses `Server` | Overwrites `X-Real-IP` & `X-Forwarded-For` with `{remote_host}`; strips client-spoofed `CF-Connecting-IP`, `True-Client-IP`, `Forwarded` |
| **Nginx** (`powerpulse-frontend`, Compose) | `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, `Content-Security-Policy` | Proxies `/api/*` and `/health/*` to `${BACKEND_ORIGIN}`; hides duplicate upstream security & HSTS headers |
| **FastAPI** (`powerpulse-backend` / single-service) | `Cache-Control: no-store` on `/api/v1/auth/*`, `X-Request-ID`, `X-RateLimit-*`, plus full CSP/HSTS/frame/nosniff headers in single-service mode (`SERVE_FRONTEND_DIST=true`) | `get_trusted_client_ip()` trusts `X-Real-IP` / right-to-left `X-Forwarded-For` only from `TRUSTED_PROXY_CIDRS` (`["127.0.0.1/32","::1/128"]` default). Opt-in `TRUST_CLOUDFLARE_RENDER_IP_HEADER` (strict single-IP `CF-Connecting-IP` validation over explicit internal proxy ranges, never falling back to `X-Forwarded-For`) **remains `false` by default** and must stay disabled unless verified against live Render ingress. |

---

## 4. Database Schema (`backend/app/db/models.py`)

PostgreSQL 16 stores **7 relational tables** managed by Alembic migrations:

| Table | Purpose | Key Constraints & Design Choices |
|---|---|---|
| `users` | Account credentials & RBAC roles | `role IN ('user', 'admin')`, unique lowercased `email`, Argon2id `hashed_password`, `is_active` |
| `refresh_tokens` | Hashed rotating session tokens | `token_hash` (64-char SHA-256 unique), `family_id`, `replaced_by_id`, `revoked_at`, cascade delete on user |
| `hourly_consumption` | Historical UCI energy intervals | Naive `TIMESTAMP WITHOUT TIME ZONE` PK (prevents TZ drift), `energy_kwh >= 0 OR NULL`, `coverage_pct` (`0..100`), `expected_minutes = 60`, `data_split` |
| `model_evaluations` | Per-horizon (`1h`–`24h`) model metrics | Unique `(model_name, horizon_hours)`, `1 <= horizon_hours <= 24`, val/test/peak MAE & RMSE, baseline % improvements |
| `evaluation_summaries` | Overall metrics & selection flag | `is_selected` boolean, `selection_criteria`, `split_metadata` (`JSONB` on PostgreSQL) |
| `forecast_runs` | Forecast execution headers | Optional `user_id` FK (`SET NULL`), naive `forecast_origin`, `model_name`, `inference_time_ms`, `source` (`seeded` / `api`) |
| `forecast_points` | 24 hourly predictions per run | Cascade delete on `run_id`, unique `(run_id, horizon_hours)`, `1 <= horizon_hours <= 24`, `predicted_energy_kwh >= 0.0` |

---

## 5. Frontend Architecture (`frontend/`)

- **Lazy Route Code Splitting (`src/App.tsx` & `vite.config.ts`):** All 8 page routes (`/`, `/consumption`, `/models`, `/forecast`, `/history`, `/admin/users`, `/login`, `/register`) are loaded via `React.lazy()` + `Suspense` wrapped in `RouteErrorBoundary`, isolating heavy Recharts bundles (`charts-vendor`) from initial public/auth shell loads.
- **Role-Aware Navigation & Sign-Out Safety:** `DashboardLayout` tracks `isLoggingOut` via router `Outlet` context so signing out from protected routes (`/forecast`, `/history`, `/admin/users`) navigates cleanly to `/` instead of racing to `/login`.
- **Accessibility & Responsive UI:** Semantic landmarks (`main`, `nav`, `banner`), mobile drawer focus trap with `inert` background handling, `scope="col"` data tables inside horizontal `.overflow-x-auto` containers, and discrete non-colliding accessible labels on password visibility toggles (`aria-pressed`).
- **Formula-Safe Client CSV Exports (`src/utils/exportToCsv.ts`):** Neutralizes spreadsheet formula prefixes (`=`, `+`, `-`, `@`, tab, CR after leading whitespace) on string cells while keeping numeric values (including negative numbers) untouched.
