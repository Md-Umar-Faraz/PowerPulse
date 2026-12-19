"""Tests for Milestone 7 security hardening, rate limiting, proxy trust, CSRF, and observability."""

import os
import subprocess
import time
import uuid
from pathlib import Path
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
        LOGIN_THROTTLE_SECRET="test-login-throttle-secret-m7-at-least-32-bytes",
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

    # Narrow Docker subnet CIDR rejects unrelated 172.x bridges while trusting actual Nginx subnet
    exact_subnet_settings = _make_settings(
        TRUSTED_PROXY_CIDRS=["127.0.0.1/32", "::1/128", "172.21.0.0/16"]
    )
    nginx_req = SimpleNamespace(
        client=SimpleNamespace(host="172.21.0.4"),
        headers={"x-real-ip": "198.51.100.12", "x-forwarded-for": "198.51.100.12"},
    )
    assert get_trusted_client_ip(nginx_req, exact_subnet_settings) == "198.51.100.12"

    other_bridge_req = SimpleNamespace(
        client=SimpleNamespace(host="172.20.0.9"),
        headers={"x-real-ip": "198.51.100.12", "x-forwarded-for": "198.51.100.12"},
    )
    assert get_trusted_client_ip(other_bridge_req, exact_subnet_settings) == "172.20.0.9"

    # Two-hop proxy chain (Browser -> Caddy 172.21.0.5 -> Nginx 172.21.0.4 -> FastAPI):
    # Nginx sets X-Real-IP to Caddy's IP (trusted), so FastAPI walks XFF right-to-left to client IP.
    two_hop_req = SimpleNamespace(
        client=SimpleNamespace(host="172.21.0.4"),
        headers={
            "x-real-ip": "172.21.0.5",
            "x-forwarded-for": "1.2.3.4, 203.0.113.50, 172.21.0.5",
        },
    )
    assert get_trusted_client_ip(two_hop_req, exact_subnet_settings) == "203.0.113.50"


def test_rate_limit_isolation_across_two_hop_proxy_clients(
    monkeypatch: pytest.MonkeyPatch,
    seeded_engine,
) -> None:
    """Distinct client IPs behind Caddy + Nginx must have independent rate-limit buckets."""
    monkeypatch.setenv("TRUSTED_PROXY_CIDRS", '["127.0.0.1/32","172.21.0.0/16"]')
    settings = _make_settings(
        RATE_LIMIT_LOGIN_MAX=1,
        RATE_LIMIT_AUTH_WINDOW_SECONDS=60,
        TRUSTED_PROXY_CIDRS=["127.0.0.1/32", "172.21.0.0/16"],
    )
    app = create_app(settings=settings, db_engine=seeded_engine)
    app.dependency_overrides[get_db] = lambda: (yield from _yield_sess(seeded_engine))

    # Simulate TestClient peer as trusted Nginx (172.21.0.4) receiving traffic from Caddy (172.21.0.5)
    with TestClient(app, client=("172.21.0.4", 50000), raise_server_exceptions=False) as client:
        headers_a = {
            "X-Real-IP": "172.21.0.5",
            "X-Forwarded-For": "1.2.3.4, 203.0.113.50, 172.21.0.5",
        }
        headers_b = {
            "X-Real-IP": "172.21.0.5",
            "X-Forwarded-For": "198.51.100.77, 172.21.0.5",
        }

        assert (
            client.post(
                "/api/v1/auth/login",
                json={"email": "nobody@powerpulse.local", "password": "Wrong123"},
                headers=headers_a,
            ).status_code
            == 401
        )
        # Client A is now rate-limited
        assert (
            client.post(
                "/api/v1/auth/login",
                json={"email": "nobody@powerpulse.local", "password": "Wrong123"},
                headers=headers_a,
            ).status_code
            == 429
        )
        # Client B behind the exact same two-hop proxy is unaffected
        assert (
            client.post(
                "/api/v1/auth/login",
                json={"email": "nobody@powerpulse.local", "password": "Wrong123"},
                headers=headers_b,
            ).status_code
            == 401
        )


def test_narrow_proxy_cidrs_exclude_docker_gateway_and_stop_spoofed_xff(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Only exact /32 proxy container IPs are trusted; Docker gateway .1 and spoofed left XFF entries are ignored."""
    from starlette.datastructures import Headers

    narrow_cidrs = ["127.0.0.1/32", "::1/128", "172.22.0.4/32", "172.22.0.5/32"]
    monkeypatch.setenv("TRUSTED_PROXY_CIDRS", '["127.0.0.1/32","::1/128","172.22.0.4/32","172.22.0.5/32"]')
    settings = _make_settings(TRUSTED_PROXY_CIDRS=narrow_cidrs)

    # Nginx (.4) forwards traffic from Caddy (.5) connecting from Docker gateway (.1)
    # with an attacker-injected leftmost IP: must stop at .1, never trust attacker's 203.0.113.10.
    req = SimpleNamespace(
        client=SimpleNamespace(host="172.22.0.4"),
        headers=Headers(
            raw=[
                (b"x-real-ip", b"172.22.0.5"),
                (b"x-forwarded-for", b"203.0.113.10, 172.22.0.1"),
                (b"x-forwarded-for", b"172.22.0.5"),
            ]
        ),
    )
    assert get_trusted_client_ip(req, settings) == "172.22.0.1"

    # Gateway .1 or non-proxy container .2 connecting directly to backend cannot spoof headers
    gateway_direct = SimpleNamespace(
        client=SimpleNamespace(host="172.22.0.1"),
        headers=Headers({"x-real-ip": "198.51.100.99", "x-forwarded-for": "198.51.100.99"}),
    )
    assert get_trusted_client_ip(gateway_direct, settings) == "172.22.0.1"


def test_trusted_proxy_cidrs_rejects_wildcard_and_invalid_entries() -> None:
    with pytest.raises(ValueError, match="Wildcard CIDR"):
        _make_settings(TRUSTED_PROXY_CIDRS=["0.0.0.0/0"])

    with pytest.raises(ValueError, match="Wildcard CIDR"):
        _make_settings(TRUSTED_PROXY_CIDRS=["::/0"])

    with pytest.raises(ValueError):
        _make_settings(TRUSTED_PROXY_CIDRS=["not-a-cidr"])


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


def test_production_requires_https_and_secure_cookies(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("TRUSTED_PROXY_CIDRS", raising=False)
    prod_base = dict(
        CORS_ORIGINS=["https://app.powerpulse.example"],
        CSRF_TRUSTED_ORIGINS=["https://app.powerpulse.example"],
        ALLOWED_HOSTS=["api.powerpulse.example", "127.0.0.1"],
    )
    with pytest.raises(ValueError, match="COOKIE_SECURE"):
        _make_settings(
            ENVIRONMENT="production",
            COOKIE_SECURE=False,
            HTTPS_ENABLED=True,
            TRUSTED_PROXY_CIDRS=["127.0.0.1/32"],
            **prod_base,
        )

    with pytest.raises(ValueError, match="HTTPS_ENABLED"):
        _make_settings(
            ENVIRONMENT="production",
            COOKIE_SECURE=True,
            HTTPS_ENABLED=False,
            TRUSTED_PROXY_CIDRS=["127.0.0.1/32"],
            **prod_base,
        )

    with pytest.raises(ValueError, match="COOKIE_SECURE"):
        _make_settings(ENVIRONMENT="development", COOKIE_SAMESITE="none", COOKIE_SECURE=False)

    with pytest.raises(ValueError, match="TRUSTED_PROXY_CIDRS"):
        _make_settings(ENVIRONMENT="production", COOKIE_SECURE=True, HTTPS_ENABLED=True, **prod_base)

    # Empty string injected by Compose `${TRUSTED_PROXY_CIDRS:-}` when omitted must fail in production
    monkeypatch.setenv("TRUSTED_PROXY_CIDRS", "")
    with pytest.raises(ValueError, match="TRUSTED_PROXY_CIDRS"):
        _make_settings(ENVIRONMENT="production", COOKIE_SECURE=True, HTTPS_ENABLED=True, **prod_base)

    # Empty string in development falls back cleanly to loopback-only default
    dev_empty_env = _make_settings(ENVIRONMENT="development")
    assert dev_empty_env.TRUSTED_PROXY_CIDRS == ["127.0.0.1/32", "::1/128"]
    monkeypatch.delenv("TRUSTED_PROXY_CIDRS", raising=False)

    with pytest.raises(ValueError, match="TRUSTED_PROXY_CIDRS"):
        _make_settings(
            ENVIRONMENT="production",
            COOKIE_SECURE=True,
            HTTPS_ENABLED=True,
            TRUSTED_PROXY_CIDRS=[],
            **prod_base,
        )

    for bad_prod_cidrs in (["0.0.0.0/0"], ["::/0"], ["not-a-cidr"]):
        with pytest.raises(ValueError):
            _make_settings(
                ENVIRONMENT="production",
                COOKIE_SECURE=True,
                HTTPS_ENABLED=True,
                TRUSTED_PROXY_CIDRS=bad_prod_cidrs,
                **prod_base,
            )

    with pytest.raises(ValueError, match="TRUSTED_PROXY_CIDRS"):
        _make_settings(ENVIRONMENT="development", TRUSTED_PROXY_CIDRS=[])

    dev_valid = _make_settings(
        ENVIRONMENT="development",
        TRUSTED_PROXY_CIDRS=["127.0.0.1/32", "172.21.0.0/16"],
    )
    assert dev_valid.TRUSTED_PROXY_CIDRS == ["127.0.0.1/32", "172.21.0.0/16"]

    valid_prod = _make_settings(
        ENVIRONMENT="production",
        COOKIE_SECURE=True,
        HTTPS_ENABLED=True,
        TRUSTED_PROXY_CIDRS=["127.0.0.1/32", "::1/128", "172.21.0.0/16"],
        **prod_base,
    )
    assert valid_prod.COOKIE_SECURE is True
    assert valid_prod.HTTPS_ENABLED is True
    assert "172.21.0.0/16" in valid_prod.TRUSTED_PROXY_CIDRS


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
        TRUSTED_PROXY_CIDRS=["127.0.0.1/32", "::1/128"],
        CORS_ORIGINS=["https://app.powerpulse.example"],
        CSRF_TRUSTED_ORIGINS=["https://app.powerpulse.example"],
        ALLOWED_HOSTS=["powerpulse.example", "testserver", "127.0.0.1"],
        RATE_LIMIT_ENABLED=False,
    )
    prod_app = create_app(settings=prod_settings, db_engine=seeded_engine)
    prod_app.dependency_overrides[get_db] = lambda: (yield from _yield_sess(seeded_engine))
    with TestClient(prod_app, raise_server_exceptions=False) as prod_client:
        assert prod_client.get("/docs").status_code == 404
        assert prod_client.get("/openapi.json").status_code == 404
        r_hsts = prod_client.get("/health/live")
        assert r_hsts.headers.get_list("Strict-Transport-Security") == ["max-age=31536000"]
        assert "includeSubDomains" not in r_hsts.headers["Strict-Transport-Security"]
        # Production requires Origin/Referer on cookie endpoints
        assert prod_client.post("/api/v1/auth/logout").status_code == 403


def test_log_sanitization_redacts_sensitive_fields() -> None:
    raw = {
        "method": "POST",
        "authorization": "Bearer secret",
        "cookie": "powerpulse_refresh_token=abc",
        "login_throttle_secret": "hmac-master-secret",
        "nested": {"password": "my-password", "user": "alice"},
    }
    clean = sanitize_dict(raw)
    assert clean["method"] == "POST"
    assert clean["authorization"] == "[REDACTED]"
    assert clean["cookie"] == "[REDACTED]"
    assert clean["login_throttle_secret"] == "[REDACTED]"
    assert clean["nested"]["password"] == "[REDACTED]"
    assert clean["nested"]["user"] == "alice"


def test_production_https_auth_cookies_rotation_replay_and_csrf(seeded_engine) -> None:
    """Verify full auth, Secure/HttpOnly cookie rotation, replay detection, and HTTPS CSRF in production mode."""
    prod_settings = _make_settings(
        ENVIRONMENT="production",
        COOKIE_SECURE=True,
        HTTPS_ENABLED=True,
        COOKIE_SAMESITE="lax",
        TRUSTED_PROXY_CIDRS=["127.0.0.1/32", "172.21.0.0/16"],
        ALLOWED_HOSTS=["powerpulse.example"],
        CORS_ORIGINS=["https://powerpulse.example"],
        CSRF_TRUSTED_ORIGINS=["https://powerpulse.example"],
        RATE_LIMIT_ENABLED=False,
    )
    app = create_app(settings=prod_settings, db_engine=seeded_engine)
    app.dependency_overrides[get_db] = lambda: (yield from _yield_sess(seeded_engine))

    email = f"https_prod_{uuid.uuid4().hex[:8]}@powerpulse.local"
    pw = "ProdHttpsPass123"
    https_base = "https://powerpulse.example"

    with TestClient(app, base_url=https_base, raise_server_exceptions=False) as client:
        reg = client.post(
            "/api/v1/auth/register",
            json={"email": email, "full_name": "HTTPS Prod User", "password": pw},
        )
        assert reg.status_code == 201
        assert reg.headers.get("Cache-Control") == "no-store"
        assert reg.headers.get_list("Strict-Transport-Security") == ["max-age=31536000"]

        set_cookie = reg.headers.get("set-cookie", "")
        assert "powerpulse_refresh_token=" in set_cookie
        assert "HttpOnly" in set_cookie
        assert "Secure" in set_cookie
        assert "SameSite=lax" in set_cookie
        assert "Path=/api/v1/auth" in set_cookie

        refresh_1 = client.cookies.get("powerpulse_refresh_token")
        assert refresh_1

        # Production rejects refresh without Origin/Referer and rejects plain HTTP Origin
        assert client.post("/api/v1/auth/refresh").status_code == 403
        assert (
            client.post("/api/v1/auth/refresh", headers={"Origin": "http://powerpulse.example"}).status_code
            == 403
        )

        # Valid HTTPS Origin rotates refresh cookie cleanly
        rot = client.post("/api/v1/auth/refresh", headers={"Origin": https_base})
        assert rot.status_code == 200
        refresh_2 = client.cookies.get("powerpulse_refresh_token")
        assert refresh_2 and refresh_2 != refresh_1
        assert "Secure" in rot.headers.get("set-cookie", "")

        # Replaying refresh_1 triggers token_reuse_detected and revokes family
        client.cookies.clear()
        client.cookies.set("powerpulse_refresh_token", refresh_1, domain="powerpulse.example", path="/api/v1/auth")
        replay = client.post("/api/v1/auth/refresh", headers={"Origin": https_base})
        assert replay.status_code == 401
        assert replay.json()["error"]["code"] == "token_reuse_detected"

        # Fresh login + HTTPS logout revokes session
        client.cookies.clear()
        login = client.post("/api/v1/auth/login", json={"email": email, "password": pw})
        assert login.status_code == 200
        assert "Secure" in login.headers.get("set-cookie", "")

        logout = client.post("/api/v1/auth/logout", headers={"Origin": https_base})
        assert logout.status_code == 200
        assert logout.json()["status"] == "logged_out"


def test_database_url_normalization_preserves_queries_and_redacts_secrets() -> None:
    # Render postgres:// and postgresql:// URLs normalize to postgresql+psycopg://
    s1 = _make_settings(
        DATABASE_URL="postgres://render_u:Secret123@dpg-abc.oregon-postgres.render.com/powerpulse?sslmode=require"
    )
    assert (
        s1.DATABASE_URL
        == "postgresql+psycopg://render_u:Secret123@dpg-abc.oregon-postgres.render.com/powerpulse?sslmode=require"
    )

    s2 = _make_settings(
        DATABASE_URL="postgresql://render_u:Secret123@dpg-abc.oregon-postgres.render.com:5432/powerpulse?sslmode=require&connect_timeout=10"
    )
    assert (
        s2.DATABASE_URL
        == "postgresql+psycopg://render_u:Secret123@dpg-abc.oregon-postgres.render.com:5432/powerpulse?sslmode=require&connect_timeout=10"
    )

    # Existing psycopg and test sqlite URLs remain intact
    local_pg = "postgresql+psycopg://powerpulse:powerpulse@db:5432/powerpulse"
    assert _make_settings(DATABASE_URL=local_pg).DATABASE_URL == local_pg
    assert _make_settings(DATABASE_URL="sqlite:///./local_test.db").DATABASE_URL == "sqlite:///./local_test.db"

    # Invalid connection strings are rejected without leaking embedded credentials
    for bad_url in [
        "",
        "not-a-valid-url",
        "mysql://user:TopSecretPass99@host:3306/powerpulse",
        "postgres:///only_db_no_host",
        "postgresql://user:TopSecretPass99@host:5432/",
    ]:
        with pytest.raises(ValueError) as exc_info:
            _make_settings(DATABASE_URL=bad_url)
        assert "TopSecretPass99" not in str(exc_info.value)


def test_backend_dockerfile_supports_dynamic_render_port_and_default_8000() -> None:
    dockerfile_path = Path(__file__).resolve().parents[1] / "Dockerfile"
    content = dockerfile_path.read_text(encoding="utf-8")

    assert "--port ${PORT:-8000}" in content
    assert "--host 0.0.0.0" in content
    assert "--workers 1" in content
    assert "os.getenv('PORT', '8000')" in content

    # Verify shell expansion matches default 8000 and Render dynamic PORT
    env_without_port = {k: v for k, v in os.environ.items() if k != "PORT"}
    default_out = subprocess.check_output(
        ["sh", "-c", "printf '%s' ${PORT:-8000}"],
        env=env_without_port,
        text=True,
    )
    assert default_out == "8000"

    render_out = subprocess.check_output(
        ["sh", "-c", "printf '%s' ${PORT:-8000}"],
        env={**env_without_port, "PORT": "10000"},
        text=True,
    )
    assert render_out == "10000"


def test_dockerfiles_and_nginx_template_support_seed_data_and_runtime_env() -> None:
    repo_root = Path(__file__).resolve().parents[2]
    backend_df = (repo_root / "backend" / "Dockerfile").read_text(encoding="utf-8")

    for seed_file in (
        "hourly_energy.csv",
        "split_metadata.json",
        "model_comparison.csv",
        "evaluation_report.json",
        "forecast_24h.csv",
    ):
        assert seed_file in backend_df

    # When running from the full repository (host/CI), also verify .dockerignore & frontend Nginx template
    if (repo_root / "frontend" / "Dockerfile").exists():
        frontend_df = (repo_root / "frontend" / "Dockerfile").read_text(encoding="utf-8")
        nginx_tpl = (repo_root / "frontend" / "nginx.conf.template").read_text(encoding="utf-8")
        dockerignore = (repo_root / ".dockerignore").read_text(encoding="utf-8")

        assert "data/raw/" in dockerignore
        assert "data/processed/hourly_features.csv" in dockerignore

        assert "ENV PORT=80" in frontend_df
        assert "BACKEND_ORIGIN=http://backend:8000" in frontend_df
        assert "/etc/nginx/templates/default.conf.template" in frontend_df
        assert "${PORT:-80}" in frontend_df

        assert "listen ${PORT};" in nginx_tpl
        assert "proxy_pass ${BACKEND_ORIGIN}/api/;" in nginx_tpl
        assert "proxy_pass ${BACKEND_ORIGIN}/health/;" in nginx_tpl
        assert "proxy_hide_header Strict-Transport-Security;" in nginx_tpl


def test_per_account_login_hmac_throttling_and_config_validation(
    seeded_engine,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Verify domain-separated HMAC per-account throttling, normalization, no enumeration, and prod config checks."""
    import hashlib
    import logging
    import app.services.auth_service as auth_service_mod
    from app.core.rate_limit import compute_login_account_bucket_key, derive_login_throttle_key

    # 1. Domain-separated HMAC key derivation & bucket stability
    secret_a = "prod-throttle-secret-alpha-at-least-32-chars"
    secret_b = "prod-throttle-secret-beta-at-least-32-chars!"
    derived_a = derive_login_throttle_key(secret_a)
    derived_b = derive_login_throttle_key(secret_b)
    assert len(derived_a) == 32
    assert derived_a == derive_login_throttle_key(secret_a)
    assert derived_a != derived_b
    assert derived_a != hashlib.sha256(secret_a.encode("utf-8")).digest()

    key_norm_1 = compute_login_account_bucket_key("Victim@PowerPulse.Local", secret_a)
    key_norm_2 = compute_login_account_bucket_key("  victim@powerpulse.local  ", secret_a)
    key_other = compute_login_account_bucket_key("other@powerpulse.local", secret_a)
    assert key_norm_1 == key_norm_2
    assert len(key_norm_1) == 64
    assert key_norm_1 != key_other
    assert "victim" not in key_norm_1

    # 2. Production configuration rejects missing, weak, placeholder, and JWT-reused throttle secrets
    prod_kwargs = dict(
        ENVIRONMENT="production",
        DATA_PROCESSED_DIR=get_settings().DATA_PROCESSED_DIR,
        ML_MODELS_DIR=get_settings().ML_MODELS_DIR,
        PRELOAD_GRADIENT_BOOSTING=True,
        RF_CACHE_MAX_SIZE=2,
        JWT_SECRET_KEY="prod-jwt-distinct-secret-at-least-32-bytes!",
        COOKIE_SECURE=True,
        HTTPS_ENABLED=True,
        TRUSTED_PROXY_CIDRS=["127.0.0.1/32"],
        CORS_ORIGINS=["https://app.powerpulse.example"],
        CSRF_TRUSTED_ORIGINS=["https://app.powerpulse.example"],
        ALLOWED_HOSTS=["api.powerpulse.example", "127.0.0.1"],
    )
    for bad_secret in (
        "",
        "   ",
        "too-short-secret",
        "CHANGE_ME_dev_login_throttle_secret_32chars",
        "REPLACE_WITH_LONG_RANDOM_THROTTLE_SECRET",
        "dev-only-login-throttle-secret-replace-for-production",
        "a" * 40,
        prod_kwargs["JWT_SECRET_KEY"],
    ):
        with pytest.raises(ValueError, match="LOGIN_THROTTLE_SECRET"):
            Settings(**prod_kwargs, LOGIN_THROTTLE_SECRET=bad_secret)

    # Local dev without LOGIN_THROTTLE_SECRET gets a CSPRNG ephemeral fallback
    monkeypatch.delenv("LOGIN_THROTTLE_SECRET", raising=False)
    dev_fallback = Settings(_env_file=None, ENVIRONMENT="development")
    assert len(dev_fallback.LOGIN_THROTTLE_SECRET) >= 32

    # 3. Runtime enforcement: 5/60s per normalized account (existing & nonexistent equally), before password verification
    settings = _make_settings(
        RATE_LIMIT_LOGIN_MAX=20,
        RATE_LIMIT_AUTH_WINDOW_SECONDS=60,
        RATE_LIMIT_LOGIN_ACCOUNT_MAX=5,
        RATE_LIMIT_LOGIN_ACCOUNT_WINDOW_SECONDS=60,
        TRUSTED_PROXY_CIDRS=["127.0.0.1/32", "172.21.0.0/16"],
    )
    app = create_app(settings=settings, db_engine=seeded_engine)
    app.dependency_overrides[get_db] = lambda: (yield from _yield_sess(seeded_engine))

    verify_calls = 0
    orig_verify = auth_service_mod.verify_password

    def _counting_verify(plain: str, hashed: str) -> bool:
        nonlocal verify_calls
        verify_calls += 1
        return orig_verify(plain, hashed)

    monkeypatch.setattr(auth_service_mod, "verify_password", _counting_verify)

    existing_email = f"AcctThrottle_{uuid.uuid4().hex[:6]}@PowerPulse.Local"
    nonexistent_email = f"GhostThrottle_{uuid.uuid4().hex[:6]}@PowerPulse.Local"

    with caplog.at_level(logging.INFO):
        with TestClient(app, raise_server_exceptions=False) as client:
            reg = client.post(
                "/api/v1/auth/register",
                json={
                    "email": existing_email,
                    "full_name": "Throttle Target",
                    "password": "TargetPass123",
                },
            )
            assert reg.status_code == 201

            # Attacker rotates client IP via trusted XFF across mixed case variations on existing email
            verify_calls = 0
            variants = [
                existing_email.lower(),
                existing_email.upper(),
                f"  {existing_email}  ",
                existing_email,
                existing_email.lower(),
            ]
            for idx, variant in enumerate(variants):
                r = client.post(
                    "/api/v1/auth/login",
                    json={"email": variant, "password": "WrongPassword1"},
                    headers={"X-Forwarded-For": f"198.51.100.{10 + idx}"},
                )
                assert r.status_code == 401
                assert r.json()["error"]["message"] == "Invalid email or password."

            assert verify_calls == 5

            # 6th attempt from yet another IP is blocked BEFORE verify_password with identical 429 + Retry-After
            r_existing_429 = client.post(
                "/api/v1/auth/login",
                json={"email": existing_email.upper(), "password": "TargetPass123"},
                headers={"X-Forwarded-For": "198.51.100.99"},
            )
            assert r_existing_429.status_code == 429
            assert r_existing_429.json()["error"]["code"] == "rate_limit_exceeded"
            assert int(r_existing_429.headers["Retry-After"]) >= 1
            assert verify_calls == 5  # Not invoked when throttled!

            # Nonexistent email hits the exact same 5-attempt threshold and identical 429 response
            verify_calls = 0
            for idx in range(5):
                r_ghost = client.post(
                    "/api/v1/auth/login",
                    json={"email": nonexistent_email if idx % 2 == 0 else nonexistent_email.lower(), "password": "Wrong123"},
                    headers={"X-Forwarded-For": f"203.0.113.{20 + idx}"},
                )
                assert r_ghost.status_code == 401
                assert r_ghost.json()["error"]["message"] == "Invalid email or password."

            assert verify_calls == 5

            r_ghost_429 = client.post(
                "/api/v1/auth/login",
                json={"email": nonexistent_email.lower(), "password": "Wrong123"},
                headers={"X-Forwarded-For": "203.0.113.99"},
            )
            assert r_ghost_429.status_code == 429
            assert r_ghost_429.json()["error"]["code"] == "rate_limit_exceeded"
            assert int(r_ghost_429.headers["Retry-After"]) >= 1
            assert r_ghost_429.json()["error"]["message"] == r_existing_429.json()["error"]["message"]
            assert verify_calls == 5

            # Separate independent account still logs in cleanly (unaffected by victim's throttle)
            other_email = f"Independent_{uuid.uuid4().hex[:6]}@PowerPulse.Local"
            assert (
                client.post(
                    "/api/v1/auth/register",
                    json={"email": other_email, "full_name": "Other User", "password": "OtherPass123"},
                    headers={"X-Forwarded-For": "198.51.100.200"},
                ).status_code
                == 201
            )
            r_other_ok = client.post(
                "/api/v1/auth/login",
                json={"email": other_email, "password": "OtherPass123"},
                headers={"X-Forwarded-For": "198.51.100.200"},
            )
            assert r_other_ok.status_code == 200

            # Per-IP limit remains independently enforced when rotating account identifiers
            spray_app = create_app(
                settings=_make_settings(
                    RATE_LIMIT_LOGIN_MAX=2,
                    RATE_LIMIT_AUTH_WINDOW_SECONDS=60,
                    RATE_LIMIT_LOGIN_ACCOUNT_MAX=5,
                ),
                db_engine=seeded_engine,
            )
            spray_app.dependency_overrides[get_db] = lambda: (yield from _yield_sess(seeded_engine))
            with TestClient(spray_app, raise_server_exceptions=False) as spray_client:
                for i in range(2):
                    assert (
                        spray_client.post(
                            "/api/v1/auth/login",
                            json={"email": f"spray_{i}@powerpulse.local", "password": "Wrong123"},
                        ).status_code
                        == 401
                    )
                r_spray_429 = spray_client.post(
                    "/api/v1/auth/login",
                    json={"email": "spray_2@powerpulse.local", "password": "Wrong123"},
                )
                assert r_spray_429.status_code == 429
                assert int(r_spray_429.headers["Retry-After"]) >= 1

    # Confirm no raw emails appear in limiter bucket keys or emitted logs
    bucket_blob = " ".join(app.state.rate_limiter._buckets.keys()).lower()
    assert existing_email.lower() not in bucket_blob
    assert nonexistent_email.lower() not in bucket_blob
    assert other_email.lower() not in bucket_blob
    log_blob = caplog.text.lower()
    assert existing_email.lower() not in log_blob
    assert nonexistent_email.lower() not in log_blob
    assert settings.LOGIN_THROTTLE_SECRET.lower() not in log_blob


def test_rate_limit_headers_preserved_on_errors_and_equal_remaining_reset_selection(
    seeded_engine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify X-RateLimit-* preservation on 401/429 responses and equal-remaining effective quota tie-breaks."""
    now = 1_000.0
    monkeypatch.setattr("app.core.rate_limit.time.monotonic", lambda: now)

    # 1. Equal remaining tie-break (stale IP reset=15 vs fresh account reset=60) + 401/429/CORS/security headers
    settings = _make_settings(
        RATE_LIMIT_LOGIN_MAX=6,
        RATE_LIMIT_AUTH_WINDOW_SECONDS=60,
        RATE_LIMIT_LOGIN_ACCOUNT_MAX=5,
        RATE_LIMIT_LOGIN_ACCOUNT_WINDOW_SECONDS=60,
        RATE_LIMIT_REFRESH_MAX=4,
        TRUSTED_PROXY_CIDRS=["127.0.0.1/32"],
        CORS_ORIGINS=["http://localhost:3000"],
        CSRF_TRUSTED_ORIGINS=["http://localhost:3000"],
    )
    app = create_app(settings=settings, db_engine=seeded_engine)
    app.dependency_overrides[get_db] = lambda: (yield from _yield_sess(seeded_engine))

    with TestClient(app, raise_server_exceptions=False) as client:
        # Unrelated 401 (/auth/me without Bearer token) must NOT receive X-RateLimit-* headers
        r_me_401 = client.get("/api/v1/auth/me")
        assert r_me_401.status_code == 401
        assert r_me_401.headers.get("WWW-Authenticate") == "Bearer"
        assert "X-RateLimit-Limit" not in r_me_401.headers
        assert "X-RateLimit-Remaining" not in r_me_401.headers
        assert "X-RateLimit-Reset" not in r_me_401.headers

        # Seed 1 IP hit at t=1000.0 on alpha -> 401 must carry tighter account quota (5, 4, 60)
        r_alpha_401 = client.post(
            "/api/v1/auth/login",
            json={"email": "alpha_hdr@powerpulse.local", "password": "WrongPassword1"},
            headers={"Origin": "http://localhost:3000"},
        )
        assert r_alpha_401.status_code == 401
        assert r_alpha_401.headers.get("WWW-Authenticate") == "Bearer"
        assert r_alpha_401.headers["X-RateLimit-Limit"] == "5"
        assert r_alpha_401.headers["X-RateLimit-Remaining"] == "4"
        assert r_alpha_401.headers["X-RateLimit-Reset"] == "60"
        assert r_alpha_401.headers["Cache-Control"] == "no-store"
        assert r_alpha_401.headers["X-Content-Type-Options"] == "nosniff"
        assert r_alpha_401.headers["Access-Control-Allow-Origin"] == "http://localhost:3000"
        assert r_alpha_401.json() == {
            "error": {
                "code": "authentication_failed",
                "message": "Invalid email or password.",
                "details": {},
            }
        }

        # Advance 45s -> IP oldest timestamp resets in 15s, remaining_ip = 4 vs fresh beta remaining_acct = 4, reset_acct = 60
        now += 45.0
        r_equal_acct_wins = client.post(
            "/api/v1/auth/login",
            json={"email": "beta_hdr@powerpulse.local", "password": "WrongPassword1"},
        )
        assert r_equal_acct_wins.status_code == 401
        assert r_equal_acct_wins.headers["X-RateLimit-Limit"] == "5"
        assert r_equal_acct_wins.headers["X-RateLimit-Remaining"] == "4"
        assert r_equal_acct_wins.headers["X-RateLimit-Reset"] == "60"

        # Now IP has fewer remaining than account: hit gamma from same IP (IP 3/6 rem=3 reset=15, gamma 1/5 rem=4 reset=60)
        r_ip_tighter = client.post(
            "/api/v1/auth/login",
            json={"email": "gamma_hdr@powerpulse.local", "password": "WrongPassword1"},
        )
        assert r_ip_tighter.status_code == 401
        assert r_ip_tighter.headers["X-RateLimit-Limit"] == "6"
        assert r_ip_tighter.headers["X-RateLimit-Remaining"] == "3"
        assert r_ip_tighter.headers["X-RateLimit-Reset"] == "15"

        # Account has fewer remaining than IP: fresh IP, 2nd attempt on gamma (IP rem=5, gamma rem=3)
        now += 100.0
        app2 = create_app(
            settings=_make_settings(
                RATE_LIMIT_LOGIN_MAX=10,
                RATE_LIMIT_AUTH_WINDOW_SECONDS=60,
                RATE_LIMIT_LOGIN_ACCOUNT_MAX=6,
                RATE_LIMIT_LOGIN_ACCOUNT_WINDOW_SECONDS=60,
                TRUSTED_PROXY_CIDRS=["127.0.0.1/32"],
            ),
            db_engine=seeded_engine,
        )
        app2.dependency_overrides[get_db] = lambda: (yield from _yield_sess(seeded_engine))
        with TestClient(
            app2, client=("127.0.0.1", 50000), raise_server_exceptions=False
        ) as client2:
            # 1st attempt on delta from IP-A at t=now -> acct rem=5, reset=60
            r_d1 = client2.post(
                "/api/v1/auth/login",
                json={"email": "delta_hdr@powerpulse.local", "password": "Wrong123"},
                headers={"X-Forwarded-For": "198.51.100.1"},
            )
            assert r_d1.status_code == 401
            assert r_d1.headers["X-RateLimit-Limit"] == "6"
            assert r_d1.headers["X-RateLimit-Remaining"] == "5"
            assert r_d1.headers["X-RateLimit-Reset"] == "60"

            # Advance 45s -> delta account resets in 15s. From fresh IP-B exhaust 5 other accounts (IP-B rem=5, reset=60)
            now += 45.0
            for idx in range(5):
                assert (
                    client2.post(
                        "/api/v1/auth/login",
                        json={"email": f"pad_{idx}@powerpulse.local", "password": "Wrong123"},
                        headers={"X-Forwarded-For": "198.51.100.2"},
                    ).status_code
                    == 401
                )
            # Next attempt on delta from IP-B: IP-B rem=4 (reset=60, limit=10), delta acct rem=4 (reset=15, limit=6)
            # Longer binding window (IP-B reset=60 > delta reset=15) wins!
            r_equal_ip_wins = client2.post(
                "/api/v1/auth/login",
                json={"email": "delta_hdr@powerpulse.local", "password": "Wrong123"},
                headers={"X-Forwarded-For": "198.51.100.2"},
            )
            assert r_equal_ip_wins.status_code == 401
            assert r_equal_ip_wins.headers["X-RateLimit-Limit"] == "10"
            assert r_equal_ip_wins.headers["X-RateLimit-Remaining"] == "4"
            assert r_equal_ip_wins.headers["X-RateLimit-Reset"] == "60"

            # Exhaust remaining 4 attempts on delta across unique IPs, then verify account 429 headers
            for idx in range(4):
                assert (
                    client2.post(
                        "/api/v1/auth/login",
                        json={"email": "delta_hdr@powerpulse.local", "password": "Wrong123"},
                        headers={"X-Forwarded-For": f"198.51.100.{30 + idx}"},
                    ).status_code
                    == 401
                )
            r_acct_429 = client2.post(
                "/api/v1/auth/login",
                json={"email": "delta_hdr@powerpulse.local", "password": "Wrong123"},
                headers={"X-Forwarded-For": "198.51.100.99"},
            )
            assert r_acct_429.status_code == 429
            assert r_acct_429.headers["X-RateLimit-Limit"] == "6"
            assert r_acct_429.headers["X-RateLimit-Remaining"] == "0"
            assert r_acct_429.headers["Retry-After"] == "15"
            assert r_acct_429.headers["X-RateLimit-Reset"] == "15"
            assert r_acct_429.headers["Cache-Control"] == "no-store"
            assert r_acct_429.json()["error"]["code"] == "rate_limit_exceeded"

        # 401 /refresh (missing cookie) preserves X-RateLimit-* + WWW-Authenticate + cookie clearing
        r_refresh_401 = client.post(
            "/api/v1/auth/refresh",
            headers={"Origin": "http://localhost:3000"},
        )
        assert r_refresh_401.status_code == 401
        assert r_refresh_401.headers.get("WWW-Authenticate") == "Bearer"
        assert r_refresh_401.headers["X-RateLimit-Limit"] == "4"
        assert r_refresh_401.headers["X-RateLimit-Remaining"] == "3"
        assert r_refresh_401.headers["X-RateLimit-Reset"] == "60"
        assert "powerpulse_refresh_token=" in r_refresh_401.headers.get("set-cookie", "")


def test_per_account_login_edge_cases_ip_isolation_concurrency_and_expiry(
    seeded_engine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify IP-429 and 422 skip account buckets, disable toggle works, expiry resets, and threads cannot bypass."""
    from concurrent.futures import ThreadPoolExecutor
    import threading

    # 1. IP 429 does not consume victim account bucket + 422 malformed body does not consume account bucket
    settings = _make_settings(
        RATE_LIMIT_LOGIN_MAX=2,
        RATE_LIMIT_AUTH_WINDOW_SECONDS=60,
        RATE_LIMIT_LOGIN_ACCOUNT_MAX=5,
        RATE_LIMIT_LOGIN_ACCOUNT_WINDOW_SECONDS=60,
        TRUSTED_PROXY_CIDRS=["127.0.0.1/32"],
    )
    app = create_app(settings=settings, db_engine=seeded_engine)
    app.dependency_overrides[get_db] = lambda: (yield from _yield_sess(seeded_engine))

    with TestClient(
        app, client=("127.0.0.1", 50000), raise_server_exceptions=False
    ) as client:
        # Malformed login payload -> 422, must not create any auth_login_account bucket
        r_422 = client.post(
            "/api/v1/auth/login",
            json={"email": "not-an-email", "password": "x"},
            headers={"X-Forwarded-For": "203.0.113.10"},
        )
        assert r_422.status_code == 422
        assert not any(
            k.startswith("auth_login_account:") for k in app.state.rate_limiter._buckets
        )

        # Saturate IP 203.0.113.11 with unrelated emails, then target victim from that IP -> IP 429
        for idx in range(2):
            assert (
                client.post(
                    "/api/v1/auth/login",
                    json={"email": f"noise_{idx}@powerpulse.local", "password": "Wrong123"},
                    headers={"X-Forwarded-For": "203.0.113.11"},
                ).status_code
                == 401
            )
        r_ip_429 = client.post(
            "/api/v1/auth/login",
            json={"email": "isolated_victim@powerpulse.local", "password": "Wrong123"},
            headers={"X-Forwarded-For": "203.0.113.11"},
        )
        assert r_ip_429.status_code == 429
        assert r_ip_429.headers["X-RateLimit-Limit"] == "2"
        assert r_ip_429.headers["X-RateLimit-Remaining"] == "0"
        assert int(r_ip_429.headers["Retry-After"]) >= 1
        assert r_ip_429.headers["X-RateLimit-Reset"] == r_ip_429.headers["Retry-After"]
        # Only the 2 noise emails should have account buckets; victim's bucket was untouched
        assert len([k for k in app.state.rate_limiter._buckets if k.startswith("auth_login_account:")]) == 2

        # Victim still gets full 5 attempts from fresh IPs
        for idx in range(5):
            assert (
                client.post(
                    "/api/v1/auth/login",
                    json={"email": "isolated_victim@powerpulse.local", "password": "Wrong123"},
                    headers={"X-Forwarded-For": f"203.0.113.{50 + idx}"},
                ).status_code
                == 401
            )
        assert (
            client.post(
                "/api/v1/auth/login",
                json={"email": "isolated_victim@powerpulse.local", "password": "Wrong123"},
                headers={"X-Forwarded-For": "203.0.113.99"},
            ).status_code
            == 429
        )

    # 2. RATE_LIMIT_ENABLED=False disables account throttling completely
    disabled_app = create_app(
        settings=_make_settings(
            RATE_LIMIT_ENABLED=False,
            RATE_LIMIT_LOGIN_MAX=2,
            RATE_LIMIT_LOGIN_ACCOUNT_MAX=2,
        ),
        db_engine=seeded_engine,
    )
    disabled_app.dependency_overrides[get_db] = lambda: (yield from _yield_sess(seeded_engine))
    with TestClient(disabled_app, raise_server_exceptions=False) as disabled_client:
        for _ in range(8):
            r_dis = disabled_client.post(
                "/api/v1/auth/login",
                json={"email": "disabled_rl@powerpulse.local", "password": "Wrong123"},
            )
            assert r_dis.status_code == 401
            assert "X-RateLimit-Limit" not in r_dis.headers

    # 3. Concurrent requests hitting the 5-attempt account cap allow exact 5 and reject excess cleanly
    concurrent_app = create_app(
        settings=_make_settings(
            RATE_LIMIT_LOGIN_MAX=50,
            RATE_LIMIT_AUTH_WINDOW_SECONDS=60,
            RATE_LIMIT_LOGIN_ACCOUNT_MAX=5,
            RATE_LIMIT_LOGIN_ACCOUNT_WINDOW_SECONDS=60,
            TRUSTED_PROXY_CIDRS=["127.0.0.1/32"],
        ),
        db_engine=seeded_engine,
    )
    concurrent_app.dependency_overrides[get_db] = lambda: (yield from _yield_sess(seeded_engine))
    with TestClient(
        concurrent_app, client=("127.0.0.1", 50000), raise_server_exceptions=False
    ) as conc_client:
        barrier = threading.Barrier(8)

        def _hit(idx: int) -> tuple[int, str | None, str | None]:
            barrier.wait(timeout=5)
            res = conc_client.post(
                "/api/v1/auth/login",
                json={"email": "concurrent_target@powerpulse.local", "password": "Wrong123"},
                headers={"X-Forwarded-For": f"198.51.100.{100 + idx}"},
            )
            return res.status_code, res.headers.get("X-RateLimit-Remaining"), res.headers.get("Retry-After")

        with ThreadPoolExecutor(max_workers=8) as pool:
            results = list(pool.map(_hit, range(8)))

        statuses = [row[0] for row in results]
        assert statuses.count(401) == 5
        assert statuses.count(429) == 3
        for code, rem, retry_after in results:
            if code == 429:
                assert rem == "0"
                assert retry_after is not None and int(retry_after) >= 1

    # 4. Deterministic account-window expiration recovery (no real sleep)
    now = 5_000.0
    monkeypatch.setattr("app.core.rate_limit.time.monotonic", lambda: now)
    exp_app = create_app(
        settings=_make_settings(
            RATE_LIMIT_LOGIN_MAX=20,
            RATE_LIMIT_AUTH_WINDOW_SECONDS=120,
            RATE_LIMIT_LOGIN_ACCOUNT_MAX=5,
            RATE_LIMIT_LOGIN_ACCOUNT_WINDOW_SECONDS=60,
        ),
        db_engine=seeded_engine,
    )
    exp_app.dependency_overrides[get_db] = lambda: (yield from _yield_sess(seeded_engine))
    with TestClient(exp_app, raise_server_exceptions=False) as exp_client:
        for _ in range(5):
            assert (
                exp_client.post(
                    "/api/v1/auth/login",
                    json={"email": "expiry_target@powerpulse.local", "password": "Wrong123"},
                ).status_code
                == 401
            )
        r_locked = exp_client.post(
            "/api/v1/auth/login",
            json={"email": "expiry_target@powerpulse.local", "password": "Wrong123"},
        )
        assert r_locked.status_code == 429
        assert r_locked.headers["X-RateLimit-Limit"] == "5"
        assert r_locked.headers["X-RateLimit-Remaining"] == "0"

        now += 61.0
        r_recovered = exp_client.post(
            "/api/v1/auth/login",
            json={"email": "expiry_target@powerpulse.local", "password": "Wrong123"},
        )
        assert r_recovered.status_code == 401
        assert r_recovered.headers["X-RateLimit-Limit"] == "5"
        assert r_recovered.headers["X-RateLimit-Remaining"] == "4"
        assert r_recovered.headers["X-RateLimit-Reset"] == "60"


def _yield_sess(engine):
    with Session(engine) as session:
        yield session
