"""Phase 13.4 regression tests for Render auth, cookies, CSRF, config, hosts, and PG locking."""

from __future__ import annotations

import os
import threading
import uuid

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

import app.services.auth_service as auth_service_mod
from app.core.config import Settings, get_settings
from app.db.models import RefreshToken, User
from app.db.session import get_db
from app.main import create_app


def _make_prod_settings(**overrides) -> Settings:
    base = dict(
        ENVIRONMENT="production",
        DATA_PROCESSED_DIR=get_settings().DATA_PROCESSED_DIR,
        ML_MODELS_DIR=get_settings().ML_MODELS_DIR,
        PRELOAD_GRADIENT_BOOSTING=True,
        RF_CACHE_MAX_SIZE=2,
        JWT_SECRET_KEY="phase13-4-prod-jwt-secret-key-at-least-32-bytes",
        LOGIN_THROTTLE_SECRET="phase13-4-prod-throttle-secret-at-least-32-bytes",
        COOKIE_SECURE=True,
        HTTPS_ENABLED=True,
        COOKIE_SAMESITE="lax",
        TRUSTED_PROXY_CIDRS=["127.0.0.1/32", "::1/128"],
        ALLOWED_HOSTS=["powerpulse-api.onrender.com", "127.0.0.1", "testserver"],
        CORS_ORIGINS=["https://powerpulse-web.onrender.com"],
        CSRF_TRUSTED_ORIGINS=["https://powerpulse-web.onrender.com"],
        RATE_LIMIT_ENABLED=False,
    )
    base.update(overrides)
    return Settings(**base)


def _yield_sess(engine: Engine):
    with Session(engine) as session:
        yield session


def test_production_rejects_wildcards_insecure_and_malformed_origins() -> None:
    for bad_origin in (
        [],
        ["*"],
        ["https://*.onrender.com"],
        ["http://powerpulse-web.onrender.com"],
        ["https://powerpulse-web.onrender.com/subpath"],
        ["https://powerpulse-web.onrender.com?token=secret_val"],
        ["https://powerpulse-web.onrender.com#frag"],
        ["not-an-origin"],
    ):
        with pytest.raises(ValueError) as exc_cors:
            _make_prod_settings(CORS_ORIGINS=bad_origin)
        assert "secret_val" not in str(exc_cors.value)

        with pytest.raises(ValueError) as exc_csrf:
            _make_prod_settings(CSRF_TRUSTED_ORIGINS=bad_origin)
        assert "secret_val" not in str(exc_csrf.value)

    with pytest.raises(ValueError) as exc_cred:
        _make_prod_settings(CORS_ORIGINS=["https://user:TopSecret99@powerpulse-web.onrender.com"])
    assert "TopSecret99" not in str(exc_cred.value)

    for bad_hosts in (
        [],
        ["*"],
        ["*.onrender.com"],
        ["https://powerpulse-api.onrender.com"],
        ["powerpulse-api.onrender.com/path"],
        ["bad host"],
    ):
        with pytest.raises(ValueError):
            _make_prod_settings(ALLOWED_HOSTS=bad_hosts)


def test_csrf_origin_normalization_and_ports(seeded_engine: Engine) -> None:
    settings = _make_prod_settings(
        CORS_ORIGINS=["https://App.PowerPulse.Example:8443"],
        CSRF_TRUSTED_ORIGINS=["HTTPS://App.PowerPulse.Example:8443"],
        ALLOWED_HOSTS=["api.powerpulse.example"],
    )
    app = create_app(settings=settings, db_engine=seeded_engine)
    app.dependency_overrides[get_db] = lambda: (yield from _yield_sess(seeded_engine))

    with TestClient(app, base_url="https://api.powerpulse.example", raise_server_exceptions=False) as client:
        # Mixed-case scheme & hostname with matching explicit port succeeds
        r_ok = client.post(
            "/api/v1/auth/logout",
            headers={"Origin": "HtTpS://app.powerpulse.example:8443"},
        )
        assert r_ok.status_code == 200

        # Mixed-case Referer with path/query matches canonical origin
        r_ref = client.post(
            "/api/v1/auth/logout",
            headers={"Referer": "https://APP.POWERPULSE.EXAMPLE:8443/forecast?page=1"},
        )
        assert r_ref.status_code == 200

        # Missing port, wrong port, path in Origin, credentials, and untrusted origins fail
        for bad_headers in (
            {"Origin": "https://app.powerpulse.example"},
            {"Origin": "https://app.powerpulse.example:9443"},
            {"Origin": "https://app.powerpulse.example:8443/path"},
            {"Origin": "https://user:pass@app.powerpulse.example:8443"},
            {"Origin": "https://evil.example:8443"},
            {"Origin": "null"},
        ):
            r_bad = client.post("/api/v1/auth/logout", headers=bad_headers)
            assert r_bad.status_code == 403, f"Expected 403 for {bad_headers}"


def test_allowed_credentialed_cors_preflight_and_actual_request(seeded_engine: Engine) -> None:
    frontend_origin = "https://powerpulse-web.onrender.com"
    settings = _make_prod_settings(
        CORS_ORIGINS=[frontend_origin],
        CSRF_TRUSTED_ORIGINS=[frontend_origin],
        ALLOWED_HOSTS=["powerpulse-api.onrender.com"],
    )
    app = create_app(settings=settings, db_engine=seeded_engine)
    app.dependency_overrides[get_db] = lambda: (yield from _yield_sess(seeded_engine))

    with TestClient(
        app,
        base_url="https://powerpulse-api.onrender.com",
        raise_server_exceptions=False,
    ) as client:
        preflight = client.options(
            "/api/v1/auth/refresh",
            headers={
                "Origin": frontend_origin,
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "Authorization,Content-Type",
            },
        )
        assert preflight.status_code == 200
        assert preflight.headers.get("access-control-allow-origin") == frontend_origin
        assert preflight.headers.get("access-control-allow-credentials") == "true"

        actual = client.get("/health/live", headers={"Origin": frontend_origin})
        assert actual.status_code == 200
        assert actual.headers.get("access-control-allow-origin") == frontend_origin
        assert actual.headers.get("access-control-allow-credentials") == "true"


@pytest.mark.parametrize("samesite_policy", ["lax", "none"])
def test_cookie_attributes_across_login_rotate_fail_and_logout(
    seeded_engine: Engine,
    samesite_policy: str,
) -> None:
    origin = "https://powerpulse-web.onrender.com"
    settings = _make_prod_settings(
        COOKIE_SAMESITE=samesite_policy,
        COOKIE_SECURE=True,
        CORS_ORIGINS=[origin],
        CSRF_TRUSTED_ORIGINS=[origin],
        ALLOWED_HOSTS=["powerpulse-web.onrender.com"],
    )
    app = create_app(settings=settings, db_engine=seeded_engine)
    app.dependency_overrides[get_db] = lambda: (yield from _yield_sess(seeded_engine))

    email = f"cookie_{samesite_policy}_{uuid.uuid4().hex[:8]}@powerpulse.local"
    pw = "CookiePass123"
    with TestClient(app, base_url=origin, raise_server_exceptions=False) as client:
        reg = client.post(
            "/api/v1/auth/register",
            json={"email": email, "full_name": "Cookie User", "password": pw},
        )
        assert reg.status_code == 201
        set_cookie_reg = reg.headers.get("set-cookie", "")
        assert "HttpOnly" in set_cookie_reg
        assert "Secure" in set_cookie_reg
        assert f"SameSite={samesite_policy}" in set_cookie_reg
        assert "Path=/api/v1/auth" in set_cookie_reg
        assert "Domain=" not in set_cookie_reg
        assert "Max-Age=604800" in set_cookie_reg

        # Refresh rotation preserves cookie attributes
        rot = client.post("/api/v1/auth/refresh", headers={"Origin": origin})
        assert rot.status_code == 200
        set_cookie_rot = rot.headers.get("set-cookie", "")
        assert "HttpOnly" in set_cookie_rot
        assert "Secure" in set_cookie_rot
        assert f"SameSite={samesite_policy}" in set_cookie_rot
        assert "Path=/api/v1/auth" in set_cookie_rot
        assert "Domain=" not in set_cookie_rot

        # Logout deletes cookie with matching security & path attributes
        logout = client.post("/api/v1/auth/logout", headers={"Origin": origin})
        assert logout.status_code == 200
        del_cookie = logout.headers.get("set-cookie", "")
        assert "powerpulse_refresh_token=" in del_cookie
        assert "Max-Age=0" in del_cookie
        assert "HttpOnly" in del_cookie
        assert "Secure" in del_cookie
        assert f"SameSite={samesite_policy}" in del_cookie
        assert "Path=/api/v1/auth" in del_cookie
        assert "Domain=" not in del_cookie

        # Failed refresh (invalid/revoked cookie) also emits deletion Set-Cookie
        client.cookies.set(
            "powerpulse_refresh_token",
            "bogus-invalid-token",
            domain="powerpulse-web.onrender.com",
            path="/api/v1/auth",
        )
        bad_rot = client.post("/api/v1/auth/refresh", headers={"Origin": origin})
        assert bad_rot.status_code == 401
        bad_del_cookie = bad_rot.headers.get("set-cookie", "")
        assert "Max-Age=0" in bad_del_cookie
        assert "Path=/api/v1/auth" in bad_del_cookie
        assert f"SameSite={samesite_policy}" in bad_del_cookie


def test_health_check_host_header_validation(seeded_engine: Engine) -> None:
    settings = _make_prod_settings(
        ALLOWED_HOSTS=["powerpulse-api.onrender.com", "127.0.0.1"],
    )
    app = create_app(settings=settings, db_engine=seeded_engine)
    app.dependency_overrides[get_db] = lambda: (yield from _yield_sess(seeded_engine))

    with TestClient(app, raise_server_exceptions=False) as client:
        assert client.get("/health/ready", headers={"Host": "127.0.0.1:8000"}).status_code == 200
        assert (
            client.get("/health/ready", headers={"Host": "powerpulse-api.onrender.com"}).status_code
            == 200
        )
        assert client.get("/health/ready", headers={"Host": "untrusted.example"}).status_code == 400


def test_admin_deactivation_revokes_refresh_tokens_atomically(seeded_engine: Engine) -> None:
    origin = "https://powerpulse-web.onrender.com"
    settings = _make_prod_settings(
        CORS_ORIGINS=[origin],
        CSRF_TRUSTED_ORIGINS=[origin],
        ALLOWED_HOSTS=["powerpulse-web.onrender.com"],
    )
    app = create_app(settings=settings, db_engine=seeded_engine)
    app.dependency_overrides[get_db] = lambda: (yield from _yield_sess(seeded_engine))

    from app.db.create_admin import bootstrap_admin

    admin_email = f"adm_deact_{uuid.uuid4().hex[:8]}@powerpulse.local"
    admin_pw = "AdminSecret123"
    bootstrap_admin(
        email=admin_email,
        full_name="Deact Admin",
        password=admin_pw,
        target_engine=seeded_engine,
    )

    user_email = f"target_deact_{uuid.uuid4().hex[:8]}@powerpulse.local"
    user_pw = "TargetPass123"

    with TestClient(app, base_url=origin, raise_server_exceptions=False) as user_client:
        reg = user_client.post(
            "/api/v1/auth/register",
            json={"email": user_email, "full_name": "Target User", "password": user_pw},
        )
        assert reg.status_code == 201
        user_id = reg.json()["user"]["id"]
        user_access = reg.json()["access_token"]
        user_refresh = user_client.cookies.get("powerpulse_refresh_token")
        assert user_refresh

        with TestClient(app, base_url=origin, raise_server_exceptions=False) as admin_client:
            adm_login = admin_client.post(
                "/api/v1/auth/login",
                json={"email": admin_email, "password": admin_pw},
            )
            assert adm_login.status_code == 200
            adm_id = adm_login.json()["user"]["id"]
            adm_headers = {"Authorization": f"Bearer {adm_login.json()['access_token']}"}

            # Self-deactivation blocked
            self_deact = admin_client.patch(
                f"/api/v1/admin/users/{adm_id}",
                json={"role": "admin", "is_active": False},
                headers=adm_headers,
            )
            assert self_deact.status_code == 403

            # Non-admin attempt blocked
            non_admin_deact = user_client.patch(
                f"/api/v1/admin/users/{user_id}",
                json={"role": "user", "is_active": False},
                headers={"Authorization": f"Bearer {user_access}"},
            )
            assert non_admin_deact.status_code == 403

            # Admin deactivates target user -> refresh tokens revoked in DB transaction
            deact = admin_client.patch(
                f"/api/v1/admin/users/{user_id}",
                json={"role": "user", "is_active": False},
                headers=adm_headers,
            )
            assert deact.status_code == 200
            assert deact.json()["is_active"] is False

        with Session(seeded_engine) as s:
            open_tokens = s.scalars(
                select(RefreshToken).where(
                    RefreshToken.user_id == uuid.UUID(user_id),
                    RefreshToken.revoked_at.is_(None),
                )
            ).all()
            assert open_tokens == []

        # Subsequent authenticated access and refresh are rejected
        assert (
            user_client.get(
                "/api/v1/auth/me",
                headers={"Authorization": f"Bearer {user_access}"},
            ).status_code
            == 401
        )
        assert user_client.post("/api/v1/auth/refresh", headers={"Origin": origin}).status_code == 401


def test_postgresql_concurrent_refresh_and_sequential_replay(
    seeded_engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify PostgreSQL FOR UPDATE NOWAIT prevents concurrent session-family revocation
    while preserving strict sequential replay detection and logout behavior.
    """
    if seeded_engine.dialect.name != "postgresql":
        pytest.skip("PostgreSQL required for FOR UPDATE NOWAIT row-lock verification.")

    origin = "https://powerpulse-web.onrender.com"
    settings = _make_prod_settings(
        CORS_ORIGINS=[origin],
        CSRF_TRUSTED_ORIGINS=[origin],
        ALLOWED_HOSTS=["powerpulse-web.onrender.com"],
    )
    app = create_app(settings=settings, db_engine=seeded_engine)
    app.dependency_overrides[get_db] = lambda: (yield from _yield_sess(seeded_engine))

    email = f"pg_conc_{uuid.uuid4().hex[:8]}@powerpulse.local"
    pw = "PgConcurrency123"

    with TestClient(app, base_url=origin, raise_server_exceptions=False) as client:
        reg = client.post(
            "/api/v1/auth/register",
            json={"email": email, "full_name": "PG Concurrency", "password": pw},
        )
        assert reg.status_code == 201
        refresh_1 = client.cookies.get("powerpulse_refresh_token")
        assert refresh_1

    lock_acquired = threading.Event()
    release_first = threading.Event()
    orig_create_access_token = auth_service_mod.create_access_token
    hook_state = {"armed": True}

    def slow_create_access_token(**kwargs):
        if hook_state["armed"]:
            hook_state["armed"] = False
            lock_acquired.set()
            assert release_first.wait(timeout=5), "Timed out waiting for concurrent test request"
        return orig_create_access_token(**kwargs)

    monkeypatch.setattr(auth_service_mod, "create_access_token", slow_create_access_token)

    t1_result: dict[str, object] = {}

    def _run_first_refresh() -> None:
        with TestClient(app, base_url=origin, raise_server_exceptions=False) as c1:
            c1.cookies.set(
                "powerpulse_refresh_token",
                refresh_1,
                domain="powerpulse-web.onrender.com",
                path="/api/v1/auth",
            )
            r1 = c1.post("/api/v1/auth/refresh", headers={"Origin": origin})
            t1_result["status"] = r1.status_code
            t1_result["cookie"] = c1.cookies.get("powerpulse_refresh_token")

    t1 = threading.Thread(target=_run_first_refresh, daemon=True)
    t1.start()
    assert lock_acquired.wait(timeout=5)

    # Concurrent duplicate refresh hits PostgreSQL row lock -> 409 refresh_in_progress,
    # does NOT revoke the session family, and does NOT delete the cookie.
    with TestClient(app, base_url=origin, raise_server_exceptions=False) as c2:
        c2.cookies.set(
            "powerpulse_refresh_token",
            refresh_1,
            domain="powerpulse-web.onrender.com",
            path="/api/v1/auth",
        )
        r2 = c2.post("/api/v1/auth/refresh", headers={"Origin": origin})
        assert r2.status_code == 409
        assert r2.json()["error"]["code"] == "refresh_in_progress"
        assert "Max-Age=0" not in r2.headers.get("set-cookie", "")

    release_first.set()
    t1.join(timeout=5)
    assert t1_result["status"] == 200
    refresh_2 = str(t1_result["cookie"])
    assert refresh_2 and refresh_2 != refresh_1

    # Valid rotated token refresh_2 still works (session family was NOT revoked)
    with TestClient(app, base_url=origin, raise_server_exceptions=False) as c3:
        c3.cookies.set(
            "powerpulse_refresh_token",
            refresh_2,
            domain="powerpulse-web.onrender.com",
            path="/api/v1/auth",
        )
        r3 = c3.post("/api/v1/auth/refresh", headers={"Origin": origin})
        assert r3.status_code == 200
        refresh_3 = c3.cookies.get("powerpulse_refresh_token")
        assert refresh_3 and refresh_3 != refresh_2

        # Sequential replay of stale refresh_1 triggers token_reuse_detected and revokes family
        c3.cookies.clear()
        c3.cookies.set(
            "powerpulse_refresh_token",
            refresh_1,
            domain="powerpulse-web.onrender.com",
            path="/api/v1/auth",
        )
        replay = c3.post("/api/v1/auth/refresh", headers={"Origin": origin})
        assert replay.status_code == 401
        assert replay.json()["error"]["code"] == "token_reuse_detected"

        # Now refresh_3 is also revoked due to replay
        c3.cookies.clear()
        c3.cookies.set(
            "powerpulse_refresh_token",
            refresh_3,
            domain="powerpulse-web.onrender.com",
            path="/api/v1/auth",
        )
        assert c3.post("/api/v1/auth/refresh", headers={"Origin": origin}).status_code == 401

        # Fresh login + sequential rotation + logout clears & revokes cleanly
        c3.cookies.clear()
        assert (
            c3.post("/api/v1/auth/login", json={"email": email, "password": pw}).status_code == 200
        )
        assert c3.post("/api/v1/auth/refresh", headers={"Origin": origin}).status_code == 200
        logout = c3.post("/api/v1/auth/logout", headers={"Origin": origin})
        assert logout.status_code == 200
        assert "Max-Age=0" in logout.headers.get("set-cookie", "")
