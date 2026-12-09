"""Tests for Milestone 7 security hardening, rate limiting, proxy trust, CSRF, and observability."""

import time
import uuid
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.core.config import Settings, get_settings
from app.core.logging import sanitize_dict
from app.core.rate_limit import get_trusted_client_ip
from app.db.session import get_db
from app.main import create_app


def _make_settings(**overrides) -> Settings:
    base = dict(
        DATA_PROCESSED_DIR=get_settings().DATA_PROCESSED_DIR,
        ML_MODELS_DIR=get_settings().ML_MODELS_DIR,
        PRELOAD_GRADIENT_BOOSTING=True,
        RF_CACHE_MAX_SIZE=2,
        JWT_SECRET_KEY="test-jwt-secret-milestone-7-at-least-32-bytes",
        RATE_LIMIT_ENABLED=True,
        RATE_LIMIT_AUTH_WINDOW_SECONDS=2,
        RATE_LIMIT_REGISTER_MAX=2,
        RATE_LIMIT_LOGIN_MAX=2,
        RATE_LIMIT_REFRESH_MAX=2,
        RATE_LIMIT_FORECAST_WINDOW_SECONDS=60,
        RATE_LIMIT_FORECAST_MAX=2,
    )
    base.update(overrides)
    return Settings(**base)


def test_rate_limit_login_register_refresh_and_expiry(seeded_engine) -> None:
    settings = _make_settings(RATE_LIMIT_AUTH_WINDOW_SECONDS=1)
    app = create_app(settings=settings, db_engine=seeded_engine)
    app.dependency_overrides[get_db] = lambda: (yield from _yield_sess(seeded_engine))

    with TestClient(app, raise_server_exceptions=False) as client:
        # 1. Register limit (max 2 per 1s)
        for i in range(2):
            r = client.post(
                "/api/v1/auth/register",
                json={
                    "email": f"rl_{i}_{uuid.uuid4().hex[:6]}@powerpulse.local",
                    "full_name": "Rate Limit User",
                    "password": "RatePassword123",
                },
            )
            assert r.status_code == 201
            assert "X-RateLimit-Limit" in r.headers

        r_block = client.post(
            "/api/v1/auth/register",
            json={
                "email": f"rl_3_{uuid.uuid4().hex[:6]}@powerpulse.local",
                "full_name": "Rate Limit User",
                "password": "RatePassword123",
            },
        )
        assert r_block.status_code == 429
        assert r_block.json()["error"]["code"] == "rate_limit_exceeded"
        assert int(r_block.headers["Retry-After"]) >= 1

        # 2. Login limit + expiry reset
        for _ in range(2):
            r_login = client.post(
                "/api/v1/auth/login",
                json={"email": "nonexistent@powerpulse.local", "password": "Wrong123"},
            )
            assert r_login.status_code == 401

        r_login_429 = client.post(
            "/api/v1/auth/login",
            json={"email": "nonexistent@powerpulse.local", "password": "Wrong123"},
        )
        assert r_login_429.status_code == 429
        assert "Retry-After" in r_login_429.headers

        # Wait for 1s window expiry -> login allowed again (401 invalid creds, not 429)
        time.sleep(1.1)
        r_after_expiry = client.post(
            "/api/v1/auth/login",
            json={"email": "nonexistent@powerpulse.local", "password": "Wrong123"},
        )
        assert r_after_expiry.status_code == 401

        # 3. Refresh limit (valid cookie from register rotates cleanly twice, 3rd hits 429)
        for _ in range(2):
            assert client.post("/api/v1/auth/refresh").status_code == 200
        assert client.post("/api/v1/auth/refresh").status_code == 429


def test_rate_limit_forecast_scoped_per_authenticated_user(seeded_engine) -> None:
    settings = _make_settings(RATE_LIMIT_FORECAST_MAX=1, RATE_LIMIT_REGISTER_MAX=10)
    app = create_app(settings=settings, db_engine=seeded_engine)
    app.dependency_overrides[get_db] = lambda: (yield from _yield_sess(seeded_engine))

    with TestClient(app, raise_server_exceptions=False) as client:
        u1 = client.post(
            "/api/v1/auth/register",
            json={
                "email": f"fc_u1_{uuid.uuid4().hex[:6]}@powerpulse.local",
                "full_name": "Forecast User 1",
                "password": "UserPass123",
            },
        )
        u2 = client.post(
            "/api/v1/auth/register",
            json={
                "email": f"fc_u2_{uuid.uuid4().hex[:6]}@powerpulse.local",
                "full_name": "Forecast User 2",
                "password": "UserPass123",
            },
        )
        h1 = {"Authorization": f"Bearer {u1.json()['access_token']}"}
        h2 = {"Authorization": f"Bearer {u2.json()['access_token']}"}

        # User 1 succeeds once, then hits 429
        assert (
            client.post(
                "/api/v1/forecast/generate",
                json={"forecast_origin": "2010-11-26T20:00:00", "model": "auto"},
                headers=h1,
            ).status_code
            == 201
        )
        r_429 = client.post(
            "/api/v1/forecast/generate",
            json={"forecast_origin": "2010-11-26T20:00:00", "model": "auto"},
            headers=h1,
        )
        assert r_429.status_code == 429
        assert int(r_429.headers["Retry-After"]) >= 1

        # User 2 is unaffected by User 1's rate limit
        assert (
            client.post(
                "/api/v1/forecast/generate",
                json={"forecast_origin": "2010-11-26T20:00:00", "model": "auto"},
                headers=h2,
            ).status_code
            == 201
        )


def test_proxy_trust_prevents_xff_spoofing(monkeypatch: pytest.MonkeyPatch) -> None:
    # Default TRUSTED_PROXY_CIDRS only trusts loopback (127.0.0.1/32, ::1/128)
    monkeypatch.delenv("TRUSTED_PROXY_CIDRS", raising=False)
    default_settings = _make_settings()
    assert default_settings.TRUSTED_PROXY_CIDRS == ["127.0.0.1/32", "::1/128"]

    # Private 10.x IP is NOT trusted by default -> spoofed headers ignored
    private_untrusted = SimpleNamespace(
        client=SimpleNamespace(host="10.0.0.5"),
        headers={"x-forwarded-for": "1.2.3.4", "x-real-ip": "1.2.3.4"},
    )
    assert get_trusted_client_ip(private_untrusted, default_settings) == "10.0.0.5"

    # Untrusted direct public client spoofing X-Forwarded-For and X-Real-IP -> ignored!
    proxy_settings = _make_settings(
        TRUSTED_PROXY_CIDRS=["127.0.0.1/32", "::1/128", "172.16.0.0/12"]
    )
    untrusted_req = SimpleNamespace(
        client=SimpleNamespace(host="203.0.113.99"),
        headers={"x-forwarded-for": "1.2.3.4", "x-real-ip": "1.2.3.4"},
    )
    assert get_trusted_client_ip(untrusted_req, proxy_settings) == "203.0.113.99"

    # Trusted Docker Nginx proxy forwarding X-Real-IP -> honored!
    trusted_xreal = SimpleNamespace(
        client=SimpleNamespace(host="172.18.0.5"),
        headers={"x-real-ip": "198.51.100.42", "x-forwarded-for": "9.9.9.9, 198.51.100.42"},
    )
    assert get_trusted_client_ip(trusted_xreal, proxy_settings) == "198.51.100.42"

    # Multiple proxy hops without X-Real-IP -> rightmost untrusted IP chosen (ignores leftmost spoof!)
    multi_hop_xff = SimpleNamespace(
        client=SimpleNamespace(host="172.18.0.5"),
        headers={"x-forwarded-for": "9.9.9.9, 198.51.100.77, 172.18.0.2, 127.0.0.1"},
    )
    assert get_trusted_client_ip(multi_hop_xff, proxy_settings) == "198.51.100.77"


def test_csrf_origin_validation_on_cookie_endpoints(seeded_engine) -> None:
    settings = _make_settings(RATE_LIMIT_ENABLED=False)
    app = create_app(settings=settings, db_engine=seeded_engine)
    app.dependency_overrides[get_db] = lambda: (yield from _yield_sess(seeded_engine))

    with TestClient(app, raise_server_exceptions=False) as client:
        # Cross-origin, null-origin, empty-origin, and malformed/untrusted Referer rejected with 403
        for bad_headers in [
            {"Origin": "http://evil.example"},
            {"Origin": "null"},
            {"Origin": ""},
            {"Referer": "not-a-valid-url"},
            {"Referer": "http://evil.example/attack"},
        ]:
            r_refresh = client.post("/api/v1/auth/refresh", headers=bad_headers)
            assert r_refresh.status_code == 403, f"Expected 403 for {bad_headers}"
            assert r_refresh.json()["error"]["code"] == "csrf_validation_failed"

            r_logout = client.post("/api/v1/auth/logout", headers=bad_headers)
            assert r_logout.status_code == 403, f"Expected 403 for {bad_headers}"
            assert r_logout.json()["error"]["code"] == "csrf_validation_failed"

        # Trusted Origin and trusted Referer allowed
        assert client.post("/api/v1/auth/logout", headers={"Origin": "http://localhost:3000"}).status_code == 200
        assert (
            client.post(
                "/api/v1/auth/logout",
                headers={"Referer": "http://localhost:3000/forecast"},
            ).status_code
            == 200
        )


def test_production_requires_https_and_secure_cookies() -> None:
    with pytest.raises(ValueError, match="COOKIE_SECURE"):
        _make_settings(ENVIRONMENT="production", COOKIE_SECURE=False, HTTPS_ENABLED=True)

    with pytest.raises(ValueError, match="HTTPS_ENABLED"):
        _make_settings(ENVIRONMENT="production", COOKIE_SECURE=True, HTTPS_ENABLED=False)

    with pytest.raises(ValueError, match="COOKIE_SECURE"):
        _make_settings(ENVIRONMENT="development", COOKIE_SAMESITE="none", COOKIE_SECURE=False)

    valid_prod = _make_settings(ENVIRONMENT="production", COOKIE_SECURE=True, HTTPS_ENABLED=True)
    assert valid_prod.COOKIE_SECURE is True
    assert valid_prod.HTTPS_ENABLED is True


def test_security_headers_trusted_host_cors_and_prod_docs_toggle(seeded_engine) -> None:
    dev_settings = _make_settings(HTTPS_ENABLED=False, RATE_LIMIT_ENABLED=False)
    dev_app = create_app(settings=dev_settings, db_engine=seeded_engine)
    dev_app.dependency_overrides[get_db] = lambda: (yield from _yield_sess(seeded_engine))

    with TestClient(dev_app, raise_server_exceptions=False) as client:
        r = client.get("/health/live", headers={"X-Request-ID": "req-test-123"})
        assert r.status_code == 200
        assert r.headers["X-Request-ID"] == "req-test-123"
        assert r.headers["X-Content-Type-Options"] == "nosniff"
        assert r.headers["X-Frame-Options"] == "DENY"
        assert r.headers["Referrer-Policy"] == "strict-origin-when-cross-origin"
        assert "Strict-Transport-Security" not in r.headers

        # Auth endpoints set Cache-Control: no-store
        r_auth = client.post("/api/v1/auth/logout")
        assert r_auth.headers.get("Cache-Control") == "no-store"

        # Untrusted Host header rejected
        r_bad_host = client.get("/health/live", headers={"Host": "evil.example"})
        assert r_bad_host.status_code == 400

        # Disallowed CORS origin rejected
        r_bad_cors = client.options(
            "/api/v1/consumption/latest",
            headers={"Origin": "http://evil.example", "Access-Control-Request-Method": "GET"},
        )
        assert r_bad_cors.status_code == 400
        assert "access-control-allow-origin" not in r_bad_cors.headers

    # Production mode disables /docs & /openapi.json and enables HSTS when HTTPS_ENABLED=True
    prod_settings = _make_settings(
        ENVIRONMENT="production",
        COOKIE_SECURE=True,
        HTTPS_ENABLED=True,
        RATE_LIMIT_ENABLED=False,
    )
    prod_app = create_app(settings=prod_settings, db_engine=seeded_engine)
    prod_app.dependency_overrides[get_db] = lambda: (yield from _yield_sess(seeded_engine))
    with TestClient(prod_app, raise_server_exceptions=False) as prod_client:
        assert prod_client.get("/docs").status_code == 404
        assert prod_client.get("/openapi.json").status_code == 404
        r_hsts = prod_client.get("/health/live")
        assert r_hsts.headers["Strict-Transport-Security"] == "max-age=31536000; includeSubDomains"
        # Production requires Origin/Referer on cookie endpoints
        assert prod_client.post("/api/v1/auth/logout").status_code == 403


def test_log_sanitization_redacts_sensitive_fields() -> None:
    raw = {
        "method": "POST",
        "authorization": "Bearer secret",
        "cookie": "powerpulse_refresh_token=abc",
        "nested": {"password": "my-password", "user": "alice"},
    }
    clean = sanitize_dict(raw)
    assert clean["method"] == "POST"
    assert clean["authorization"] == "[REDACTED]"
    assert clean["cookie"] == "[REDACTED]"
    assert clean["nested"]["password"] == "[REDACTED]"
    assert clean["nested"]["user"] == "alice"


def _yield_sess(engine):
    with Session(engine) as session:
        yield session
