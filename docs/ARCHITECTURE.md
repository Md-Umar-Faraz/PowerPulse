# PowerPulse System Architecture

PowerPulse separates static frontend delivery, API orchestration, machine learning inference, and relational persistence into isolated containers connected over a private Docker bridge network (`powerpulse_net`).

---

## 1. Deployment Topologies

### Production TLS Stack (`docker-compose.yml` + `docker-compose.prod.yml`)

In production, **only `powerpulse-caddy`** exposes host ports (`80` and `443`). Frontend, backend, and PostgreSQL containers remain internal to `powerpulse_net`.

```text
Browser (HTTPS :443 / HTTP :80 -> 308 redirect)
  └── Caddy (powerpulse-caddy, TLS termination & ACME, ports 80/443)
        │  Persistent volumes: caddy_data, caddy_config
        ▼  Internal Docker network: powerpulse_net
      Nginx (powerpulse-frontend, internal :80)
        ├── Static Vite SPA bundle (/usr/share/nginx/html)
        └── Same-origin proxy (/api/*, /health/*)
              │
              ▼
            FastAPI (powerpulse-backend, internal :8000, --workers 1)
              ├── ModelRegistry: 24 GradientBoosting (preloaded)
              │                + 24 RandomForest (bounded LRU cache, max 3)
              ├── SlidingWindowRateLimiter + Trusted Proxy IP Resolver
              ├── SQLAlchemy 2.0 + Alembic
              └── PostgreSQL 16 (powerpulse-db, internal :5432)
                    └── Persistent volume: powerpulse_pgdata
```

### Local Development Stack (`docker-compose.yml` + `docker-compose.dev.yml`)

The development overlay omits Caddy/TLS and publishes host ports for direct debugging while keeping the same Nginx same-origin proxy path on port `3000`:

- **Frontend (Nginx):** `http://localhost:3000` (proxies `/api/*` and `/health/*` to `http://backend:8000`)
- **Backend (Uvicorn `--reload`):** `http://localhost:8000` (Swagger UI at `/docs` when `ENVIRONMENT != production`)
- **PostgreSQL 16:** `localhost:5432`
- **Standalone Vite Dev Server (optional outside Docker):** `http://localhost:5173` using `frontend/.env.development` (`VITE_API_BASE_URL=http://localhost:8000`)

---

## 2. Backend Architecture (`backend/`)

### Request Processing Pipeline

1. **`TrustedHostMiddleware`** validates the `Host` header against `ALLOWED_HOSTS` (rejecting wildcards in production).
2. **`CORSMiddleware`** enforces exact origin allowlists (`CORS_ORIGINS`, HTTPS-only with no wildcards in production, `allow_credentials=True`).
3. **Observability & Security Middleware** assigns/validates `X-Request-ID`, extracts the trusted client IP via `get_trusted_client_ip()`, emits structured JSON request logs, and attaches `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, `Cache-Control: no-store` on `/api/v1/auth/*`, and HSTS when `HTTPS_ENABLED=true`.
4. **Router & Service Layers** separate HTTP routing (`app/api/v1/`), dependency/security guards (`app/api/dependencies.py`), business/ML orchestration (`app/services/`), and SQLAlchemy persistence (`app/db/`).
5. **Global Exception Handlers** normalize domain errors (`PowerPulseError` subclasses), database faults, and unexpected errors into a consistent `{"error": {"code", "message", "details"}}` JSON envelope.

### Memory-Bounded ML Registry (`app/ml/model_registry.py`)

At application startup (`lifespan`), FastAPI initializes `ModelRegistry` and calls `validate_all_artifacts()` to confirm all `48` `.joblib` binaries and `48` `*_meta.json` metadata files exist and are valid:

- **`GradientBoosting` (24 horizons, ~9.8 MB on disk):** Preloaded into memory (`PRELOAD_GRADIENT_BOOSTING=true`) for low-latency default inference.
- **`RandomForest` (24 horizons, ~769.5 MB on disk):** Loaded lazily on demand into a thread-safe `OrderedDict` LRU cache (`RF_CACHE_MAX_SIZE=3` default, configurable `1..24`), preventing OOM startup spikes while supporting full 24-horizon RandomForest inference.

---

## 3. Authentication, Concurrency & Reverse-Proxy Security

### Token Lifecycle & Session Storage

- **Password Hashing:** `pwdlib` using **Argon2id**.
- **Access Tokens:** Short-lived **HS256 JWTs** (`15` min default) held **strictly in JavaScript memory** inside the frontend API client—never written to `localStorage`, `sessionStorage`, or JS-readable cookies.
- **Refresh Tokens:** Cryptographically random opaque tokens hashed with **SHA-256** and persisted in PostgreSQL (`refresh_tokens` with `family_id` and `replaced_by_id`). Delivered exclusively via `HttpOnly`, `SameSite=lax` (configurable) cookies scoped to `Path=/api/v1/auth` (`Secure=true` enforced in production).
- **Atomic Rotation & Replay Detection:** `/api/v1/auth/refresh` acquires a row-level lock on the token record (`SELECT ... FOR UPDATE`). Presenting an already-rotated or revoked refresh token immediately revokes the entire `family_id` session tree.
- **CSRF Protection:** Cookie-backed endpoints (`/api/v1/auth/refresh` and `/api/v1/auth/logout`) validate normalized `Origin` / `Referer` headers against `CSRF_TRUSTED_ORIGINS` (or `CORS_ORIGINS`), rejecting missing/cross-origin headers in production.
- **Role-Based Access Control:** Public self-registration (`/api/v1/auth/register`) always assigns `role="user"`. Administrative routes (`/api/v1/admin/*`) enforce `role="admin"`, and admins cannot demote or deactivate their own active account.

### Frontend Multi-Tab & Race-Free Refresh Coordination (`frontend/src/api/client.ts`)

1. **Single-Flight Refresh + Epoch Counter (`authEpoch`):** Concurrent `401` responses within a tab share one `inflightRefresh` promise. Both `AuthContext.logout()` and `logoutSessionWithLock()` bump `authEpoch` immediately via `invalidateAuthSession()`, preventing any in-flight refresh from resurrecting a logged-out session.
2. **Cross-Tab Web Locks (`navigator.locks`):** Refresh and logout network calls execute under an exclusive `powerpulse_auth_refresh` lock (`withCrossTabRefreshLock`) so concurrent tabs do not trigger false refresh-token replay revocations (failing closed if Web Locks are unavailable or time out).
3. **`BroadcastChannel` Sync:** Logout and refresh completion events propagate across open tabs via `powerpulse_auth_events` (non-secret coordination metadata only).

### Security Header Ownership & Two-Hop Proxy IP Resolution

| Layer | Security Headers Owned | Forwarding / Proxy Behavior |
|---|---|---|
| **Caddy** (`powerpulse-caddy`) | `Strict-Transport-Security: max-age=31536000` (HTTPS only), suppresses `Server` | Overwrites `X-Real-IP` & `X-Forwarded-For` with `{remote_host}`; strips client-spoofed `CF-Connecting-IP`, `True-Client-IP`, `Forwarded` |
| **Nginx** (`powerpulse-frontend`) | `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, `Content-Security-Policy` | Proxies `/api/*` and `/health/*` to `${BACKEND_ORIGIN}`; hides duplicate upstream security & HSTS headers |
| **FastAPI** (`powerpulse-backend`) | `Cache-Control: no-store` on `/api/v1/auth/*`, `X-Request-ID`, `X-RateLimit-*` | `get_trusted_client_ip()` walks `X-Forwarded-For` right-to-left past configured `/32` proxy IPs in `TRUSTED_PROXY_CIDRS` |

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
