# PowerPulse Backend API Reference

The PowerPulse backend exposes **16 HTTP endpoints** across health checks and versioned `/api/v1` resources (`2` health endpoints + `14` `/api/v1/*` endpoints). Interactive OpenAPI documentation is available at `/docs` and `/redoc` when `ENVIRONMENT != production`.

---

## 1. Conventions, Auth & Error Handling

- **Authentication:** Protected endpoints require `Authorization: Bearer <access_token>` (`HS256` JWT). Session refresh and logout use an `HttpOnly` cookie (`powerpulse_refresh_token`, `Path=/api/v1/auth`) paired with `Origin`/`Referer` CSRF verification (`verify_csrf_origin`).
- **Naive Timestamps:** Dataset consumption and forecast origin timestamps use naive ISO-8601 strings (`YYYY-MM-DDTHH:MM:SS`) without timezone offsets, matching the historical UCI household clock.
- **Standard Error Envelope:**
  ```json
  {
    "error": {
      "code": "model_artifact_error",
      "message": "Human-readable error description",
      "details": {}
    }
  }
  ```
- **Sliding-Window Rate Limiting (Default `60s` Window):**
  - **IP-scoped (`get_trusted_client_ip`):** Registration (`5`), Login (`10`), Refresh (`30`).
  - **Account-scoped (`HMAC-SHA256` via `LOGIN_THROTTLE_SECRET`):** Login (`5` per normalized email across existing and nonexistent accounts, checked after IP login limit).
  - **User-scoped (`user:{id}`):** Forecast Generation (`20`).
  - Rate-limited responses return `HTTP 429` (`code: "rate_limit_exceeded"`) with `Retry-After`, `X-RateLimit-Limit`, `X-RateLimit-Remaining`, and `X-RateLimit-Reset` headers (effective tighter `X-RateLimit-*` headers are also preserved on `401` login/refresh failures).

---

## 2. Endpoint Summary (16 Total)

### Health Probes (2)

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/health/live` | Public | Liveness probe returning `status` (`"ok"`), `app_name`, and `version` without querying PostgreSQL. |
| `GET` | `/health/ready` | Public | Readiness probe verifying PostgreSQL connectivity (`SELECT 1`) and `ModelRegistry` validation (`status`, `database_connected`, `models_ready`, `gb_loaded_count`, `rf_cached_count`, `rf_cache_max_size`, `supported_models`; returns `503` if unavailable). Validates `48` binaries + `48` metadata files in full mode, or enabled binaries (`24` GB) + all `48` metadata files in GB-only mode. |

### Authentication & Current User (5)

| Method | Path | Auth / Guards | Description |
|---|---|---|---|
| `POST` | `/api/v1/auth/register` | Public · IP limit (`5/min`) | Creates a new user (always `role="user"`), returns `201` with JWT access token and sets `HttpOnly` refresh cookie. |
| `POST` | `/api/v1/auth/login` | Public · IP limit (`10/min`) + Account HMAC limit (`5/min`) | Verifies Argon2id credentials, returns JWT access token and sets `HttpOnly` refresh cookie. |
| `POST` | `/api/v1/auth/refresh` | Cookie + CSRF · Rate limit (`30/min`) | Rotates single-use refresh token (with row lock & replay family revocation) and returns a new access token. |
| `POST` | `/api/v1/auth/logout` | Cookie + CSRF | Revokes the active refresh-token family in PostgreSQL and clears the refresh cookie. |
| `GET` | `/api/v1/auth/me` | Bearer JWT | Returns the authenticated user's profile (`id`, `email`, `full_name`, `role`, `is_active`, `created_at`). |

### Historical Consumption (2)

| Method | Path | Auth | Query Parameters & Behavior |
|---|---|---|---|
| `GET` | `/api/v1/consumption` | Public | Paginated historical hourly records (`start`, `end`, `include_invalid=false`, `limit=168` `1..2000`, `offset=0`). |
| `GET` | `/api/v1/consumption/latest` | Public | Returns the latest valid (`>= 90%` coverage) historical observation (`2010-11-26T20:00:00`). |

### 24-Hour Forecasting & History (3)

| Method | Path | Auth / Guards | Behavior |
|---|---|---|---|
| `POST` | `/api/v1/forecast/generate` | Bearer JWT · User limit (`20/min`) | Accepts optional naive `forecast_origin` (defaults to latest valid hour) and `model` (`"auto"`, `"GradientBoosting"`, `"RandomForest"`). In `GradientBoosting`-only deployments (`ENABLED_FORECAST_MODELS=GradientBoosting`), `"auto"` resolves to `GradientBoosting` and requesting `"RandomForest"` returns `400 Bad Request` (`code: "invalid_model"`) with no database writes. Validates contiguous 168h history, runs 24 horizon models, validates finite/non-negative outputs, and returns `201` with persisted `run_id` + 24 points. |
| `GET` | `/api/v1/forecast` | Bearer JWT | Lists persisted forecast runs scoped to the requesting user (`+ seeded` runs), or all runs for `admin`. Supports `model`, `limit=20` (`1..100`), `offset=0`. |
| `GET` | `/api/v1/forecast/{forecast_run_id}` | Bearer JWT | Returns a single forecast run (`UUID`) and its 24 horizon predictions, enforcing owner-or-admin access (`403` otherwise, `404` if missing). |

### Models & Evaluations (2)

| Method | Path | Auth | Behavior |
|---|---|---|---|
| `GET` | `/api/v1/models` | Public | Returns `selected_model`, dynamically enabled `supported_models` (`["GradientBoosting", "RandomForest"]` locally; `["GradientBoosting"]` in hosted GB-only mode), `supported_horizons` (`1..24`), and `models` metadata entries (`sample_horizon_metadata` for both families). The frontend reads `supported_models` to disable unavailable forecast options. |
| `GET` | `/api/v1/models/evaluations` | Public | Returns `selected_model`, `summaries` (`2` families), and per-horizon `evaluations` (`48` rows, filterable by `model`) from PostgreSQL—historical comparisons remain intact for both `GradientBoosting` and `RandomForest` even in GB-only deployments. |

### Administration (2)

| Method | Path | Auth | Behavior |
|---|---|---|---|
| `GET` | `/api/v1/admin/users` | Bearer JWT (`admin` only) | Paginated user listing (`limit=50` `1..200`, `offset=0`). Returns `403` for non-admin accounts. |
| `PATCH` | `/api/v1/admin/users/{user_id}` | Bearer JWT (`admin` only) | Updates target user `role` (`user`/`admin`) and/or `is_active` status. Rejects self-demotion or self-deactivation (`403 Forbidden`), and revokes active refresh sessions when deactivated. |
