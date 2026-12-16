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
        "nested": {"password": "my-password", "user": "alice"},
    }
    clean = sanitize_dict(raw)
    assert clean["method"] == "POST"
    assert clean["authorization"] == "[REDACTED]"
    assert clean["cookie"] == "[REDACTED]"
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


def _yield_sess(engine):
    with Session(engine) as session:
        yield session
