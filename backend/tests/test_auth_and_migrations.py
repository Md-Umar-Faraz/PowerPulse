"""Tests for authentication, Argon2id hashing, JWT rotation/reuse, RBAC, ownership, admin CLI, and Alembic."""

import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

import jwt
import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import inspect, select
from sqlalchemy.orm import Session

from app.core.config import Settings, get_settings
from app.core.security import hash_refresh_token
from app.db.create_admin import bootstrap_admin
from app.db.models import RefreshToken, User
from app.db.session import create_db_engine, get_db
from app.main import create_app


@pytest.fixture(scope="module")
def auth_settings() -> Settings:
    return Settings(
        DATA_PROCESSED_DIR=get_settings().DATA_PROCESSED_DIR,
        ML_MODELS_DIR=get_settings().ML_MODELS_DIR,
        PRELOAD_GRADIENT_BOOSTING=True,
        RF_CACHE_MAX_SIZE=2,
        JWT_SECRET_KEY="test-jwt-secret-key-for-milestone-6-suite",
        ACCESS_TOKEN_EXPIRE_MINUTES=15,
        REFRESH_TOKEN_EXPIRE_DAYS=7,
    )


@pytest.fixture()
def auth_client(seeded_engine, auth_settings: Settings) -> TestClient:
    app = create_app(settings=auth_settings, db_engine=seeded_engine)

    def _override_get_db():
        with Session(seeded_engine) as session:
            yield session

    app.dependency_overrides[get_db] = _override_get_db
    with TestClient(app, raise_server_exceptions=False) as client:
        yield client


def test_register_login_and_argon2id_hashing(
    auth_client: TestClient,
    db_session: Session,
) -> None:
    email = f"alice_{uuid.uuid4().hex[:8]}@powerpulse.local"
    pw = "SecurePass123"

    # Attempting to pass role="admin" during registration must be ignored; always assigned 'user'
    reg = auth_client.post(
        "/api/v1/auth/register",
        json={
            "email": email,
            "full_name": "Alice Tester",
            "password": pw,
            "role": "admin",
        },
    )
    assert reg.status_code == 201
    body = reg.json()
    assert body["user"]["email"] == email
    assert body["user"]["role"] == "user"
    assert body["token_type"] == "bearer"
    assert body["access_token"]
    assert auth_client.cookies.get("powerpulse_refresh_token")

    # Verify DB stores Argon2id hash, never plaintext
    db_user = db_session.scalar(select(User).where(User.email == email))
    assert db_user is not None
    assert db_user.hashed_password != pw
    assert db_user.hashed_password.startswith("$argon2id$")

    # Duplicate registration -> 409 Conflict
    dup = auth_client.post(
        "/api/v1/auth/register",
        json={"email": email, "full_name": "Alice Dup", "password": pw},
    )
    assert dup.status_code == 409

    # Login with valid credentials
    login_ok = auth_client.post("/api/v1/auth/login", json={"email": email, "password": pw})
    assert login_ok.status_code == 200
    token = login_ok.json()["access_token"]

    me = auth_client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert me.status_code == 200
    assert me.json()["email"] == email
    assert me.json()["role"] == "user"

    # Invalid credentials -> 401
    bad_pw = auth_client.post("/api/v1/auth/login", json={"email": email, "password": "WrongPassword1"})
    assert bad_pw.status_code == 401
    unknown = auth_client.post("/api/v1/auth/login", json={"email": "nobody@powerpulse.local", "password": pw})
    assert unknown.status_code == 401


def test_expired_access_token_rejected(auth_client: TestClient, auth_settings: Settings) -> None:
    expired_payload = {
        "sub": str(uuid.uuid4()),
        "email": "expired@powerpulse.local",
        "role": "user",
        "type": "access",
        "iat": int((datetime.now(timezone.utc) - timedelta(minutes=30)).timestamp()),
        "exp": int((datetime.now(timezone.utc) - timedelta(minutes=5)).timestamp()),
    }
    expired_jwt = jwt.encode(
        expired_payload,
        auth_settings.JWT_SECRET_KEY,
        algorithm=auth_settings.JWT_ALGORITHM,
    )
    resp = auth_client.get(
        "/api/v1/auth/me",
        headers={"Authorization": f"Bearer {expired_jwt}"},
    )
    assert resp.status_code == 401
    assert resp.json()["error"]["code"] == "token_expired"


def test_refresh_rotation_reuse_detection_and_logout(
    seeded_engine,
    auth_settings: Settings,
) -> None:
    app = create_app(settings=auth_settings, db_engine=seeded_engine)
    app.dependency_overrides[get_db] = lambda: (yield from _yield_sess(seeded_engine))

    email = f"rotate_{uuid.uuid4().hex[:8]}@powerpulse.local"
    with TestClient(app, raise_server_exceptions=False) as c:
        reg = c.post(
            "/api/v1/auth/register",
            json={"email": email, "full_name": "Rotate User", "password": "RotatePass123"},
        )
        assert reg.status_code == 201
        refresh_1 = c.cookies.get("powerpulse_refresh_token")
        assert refresh_1

        # Verify refresh token is stored hashed in DB, never plaintext
        with Session(seeded_engine) as s:
            rt1 = s.scalar(select(RefreshToken).where(RefreshToken.token_hash == hash_refresh_token(refresh_1)))
            assert rt1 is not None
            assert rt1.token_hash != refresh_1
            assert rt1.revoked_at is None

        # Rotate token -> issues refresh_2
        rot = c.post("/api/v1/auth/refresh")
        assert rot.status_code == 200
        refresh_2 = c.cookies.get("powerpulse_refresh_token")
        assert refresh_2 and refresh_2 != refresh_1

        # Replay old refresh_1 -> triggers reuse detection & revokes entire family (including refresh_2!)
        c.cookies.clear()
        c.cookies.set("powerpulse_refresh_token", refresh_1)
        replay = c.post("/api/v1/auth/refresh")
        assert replay.status_code == 401
        assert replay.json()["error"]["code"] == "token_reuse_detected"

        # Now even refresh_2 must fail because entire family was revoked
        c.cookies.clear()
        c.cookies.set("powerpulse_refresh_token", refresh_2)
        post_revoke = c.post("/api/v1/auth/refresh")
        assert post_revoke.status_code == 401

        # Fresh login + explicit logout revocation
        c.cookies.clear()
        login = c.post("/api/v1/auth/login", json={"email": email, "password": "RotatePass123"})
        assert login.status_code == 200
        refresh_3 = c.cookies.get("powerpulse_refresh_token")
        assert refresh_3

        logout = c.post("/api/v1/auth/logout")
        assert logout.status_code == 200
        assert logout.json()["status"] == "logged_out"

        c.cookies.clear()
        c.cookies.set("powerpulse_refresh_token", refresh_3)
        after_logout = c.post("/api/v1/auth/refresh")
        assert after_logout.status_code == 401


def test_role_authorization_forecast_ownership_and_admin_bootstrap(
    seeded_engine,
    auth_settings: Settings,
) -> None:
    app = create_app(settings=auth_settings, db_engine=seeded_engine)
    app.dependency_overrides[get_db] = lambda: (yield from _yield_sess(seeded_engine))

    admin_email = f"admin_{uuid.uuid4().hex[:8]}@powerpulse.local"
    admin_pw = "AdminSecret123"
    admin_user = bootstrap_admin(
        email=admin_email,
        full_name="Platform Admin",
        password=admin_pw,
        target_engine=seeded_engine,
    )
    assert admin_user.role == "admin"

    with TestClient(app, raise_server_exceptions=False) as client:
        # Register two independent normal users
        u1 = client.post(
            "/api/v1/auth/register",
            json={
                "email": f"u1_{uuid.uuid4().hex[:8]}@powerpulse.local",
                "full_name": "User One",
                "password": "UserOnePass123",
            },
        )
        u2 = client.post(
            "/api/v1/auth/register",
            json={
                "email": f"u2_{uuid.uuid4().hex[:8]}@powerpulse.local",
                "full_name": "User Two",
                "password": "UserTwoPass123",
            },
        )
        h1 = {"Authorization": f"Bearer {u1.json()['access_token']}"}
        h2 = {"Authorization": f"Bearer {u2.json()['access_token']}"}
        u1_id = u1.json()["user"]["id"]

        # Normal user cannot access admin endpoints -> 403
        assert client.get("/api/v1/admin/users", headers=h1).status_code == 403
        assert (
            client.patch(
                f"/api/v1/admin/users/{u1_id}",
                json={"role": "admin"},
                headers=h1,
            ).status_code
            == 403
        )

        # User 1 generates a forecast -> owned by User 1
        gen = client.post(
            "/api/v1/forecast/generate",
            json={"forecast_origin": "2010-11-26T20:00:00", "model": "auto"},
            headers=h1,
        )
        assert gen.status_code == 201
        u1_run_id = gen.json()["run_id"]
        assert gen.json()["user_id"] == u1_id

        # User 1 sees their run; User 2 does NOT see User 1's run and gets 403 on direct lookup
        u1_hist_ids = {r["run_id"] for r in client.get("/api/v1/forecast", headers=h1).json()["items"]}
        u2_hist_ids = {r["run_id"] for r in client.get("/api/v1/forecast", headers=h2).json()["items"]}
        assert u1_run_id in u1_hist_ids
        assert u1_run_id not in u2_hist_ids

        forbidden_fetch = client.get(f"/api/v1/forecast/{u1_run_id}", headers=h2)
        assert forbidden_fetch.status_code == 403

        # Admin logs in -> can access admin endpoints and all forecast runs
        admin_login = client.post("/api/v1/auth/login", json={"email": admin_email, "password": admin_pw})
        assert admin_login.status_code == 200
        h_admin = {"Authorization": f"Bearer {admin_login.json()['access_token']}"}

        users_list = client.get("/api/v1/admin/users", headers=h_admin)
        assert users_list.status_code == 200
        assert users_list.json()["total"] >= 3

        admin_fetch_u1 = client.get(f"/api/v1/forecast/{u1_run_id}", headers=h_admin)
        assert admin_fetch_u1.status_code == 200


def test_alembic_upgrade_downgrade_cycle(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Verify Alembic migrations upgrade cleanly from empty DB, downgrade to 0001, and re-upgrade."""
    backend_dir = Path(__file__).resolve().parents[1]
    db_file = tmp_path / "alembic_cycle.sqlite3"
    db_url = f"sqlite+pysqlite:///{db_file}"

    monkeypatch.setenv("ALEMBIC_DATABASE_URL", db_url)
    cfg = Config(str(backend_dir / "alembic.ini"))
    cfg.set_main_option("script_location", str(backend_dir / "alembic"))

    command.upgrade(cfg, "head")
    eng = create_db_engine(db_url)
    insp = inspect(eng)
    assert {"hourly_consumption", "model_evaluations", "evaluation_summaries", "forecast_runs", "forecast_points", "users", "refresh_tokens"}.issubset(
        set(insp.get_table_names())
    )
    fr_cols = {c["name"] for c in insp.get_columns("forecast_runs")}
    fr_idx = {i["name"] for i in insp.get_indexes("forecast_runs")}
    assert "user_id" in fr_cols
    assert "ix_forecast_runs_created_at" in fr_idx
    eng.dispose()

    command.downgrade(cfg, "0001_baseline")
    eng2 = create_db_engine(db_url)
    insp2 = inspect(eng2)
    tables_after_down = set(insp2.get_table_names())
    assert "users" not in tables_after_down
    assert "refresh_tokens" not in tables_after_down
    assert "forecast_runs" in tables_after_down
    assert "user_id" not in {c["name"] for c in insp2.get_columns("forecast_runs")}
    eng2.dispose()

    command.upgrade(cfg, "head")


def test_alembic_resolves_script_location_from_any_cwd(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify alembic.ini resolves script_location reliably regardless of working directory."""
    backend_dir = Path(__file__).resolve().parents[1]
    other_dir = tmp_path / "arbitrary_cwd"
    other_dir.mkdir()
    monkeypatch.chdir(other_dir)

    db_file = tmp_path / "alembic_cwd.sqlite3"
    monkeypatch.setenv("ALEMBIC_DATABASE_URL", f"sqlite+pysqlite:///{db_file}")

    cfg = Config(str(backend_dir / "alembic.ini"))
    command.upgrade(cfg, "head")
    eng = create_db_engine(f"sqlite+pysqlite:///{db_file}")
    assert "users" in set(inspect(eng).get_table_names())
    eng.dispose()


def test_alembic_database_url_normalization_and_secret_safety(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify ALEMBIC_DATABASE_URL normalizes postgres/postgresql URLs without leaking secrets."""
    import importlib.util
    import alembic.context as alembic_ctx

    backend_dir = Path(__file__).resolve().parents[1]
    env_path = backend_dir / "alembic" / "env.py"

    # Load env.py helper directly without invoking Alembic runtime context
    monkeypatch.setattr(alembic_ctx, "is_offline_mode", lambda: True)
    monkeypatch.setattr(alembic_ctx, "configure", lambda **_kwargs: None)
    monkeypatch.setattr(
        alembic_ctx,
        "begin_transaction",
        lambda: type("_NoopCtx", (), {"__enter__": lambda s: None, "__exit__": lambda s, *a: False})(),
    )
    monkeypatch.setattr(alembic_ctx, "run_migrations", lambda: None)

    class _MockConfig:
        config_file_name = None
        config_ini_section = "alembic"

        def get_section(self, _name: str, _default: dict[str, object]) -> dict[str, object]:
            return {}

    monkeypatch.setattr(alembic_ctx, "config", _MockConfig(), raising=False)

    spec = importlib.util.spec_from_file_location("test_alembic_env_mod", env_path)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)

    monkeypatch.setenv(
        "ALEMBIC_DATABASE_URL",
        "postgres://direct_user:TopSecret99@ep-direct.neon.tech/neondb?sslmode=require",
    )
    assert (
        mod.get_database_url()
        == "postgresql+psycopg://direct_user:TopSecret99@ep-direct.neon.tech/neondb?sslmode=require"
    )

    monkeypatch.setenv(
        "ALEMBIC_DATABASE_URL",
        "postgresql://direct_user:TopSecret99@ep-direct.neon.tech:5432/neondb?sslmode=require",
    )
    assert (
        mod.get_database_url()
        == "postgresql+psycopg://direct_user:TopSecret99@ep-direct.neon.tech:5432/neondb?sslmode=require"
    )

    # Verify already-driver-qualified URL + URL-encoded credentials (%40) + query/SSL preservation
    driver_url = (
        "postgresql+psycopg://direct_user:Top%40Secret99@ep-direct.neon.tech:5432/neondb"
        "?sslmode=require&connect_timeout=10"
    )
    monkeypatch.setenv("ALEMBIC_DATABASE_URL", driver_url)
    assert mod.get_database_url() == driver_url

    encoded_postgres_url = "postgres://direct_user:Top%40Secret99@ep-direct.neon.tech/neondb?sslmode=require&channel_binding=require"
    monkeypatch.setenv("ALEMBIC_DATABASE_URL", encoded_postgres_url)
    assert (
        mod.get_database_url()
        == "postgresql+psycopg://direct_user:Top%40Secret99@ep-direct.neon.tech/neondb?sslmode=require&channel_binding=require"
    )

    # Confirm Alembic online mode retains pool.NullPool and preserves URL-encoded %40 credentials cleanly
    from sqlalchemy import pool as sa_pool

    captured_engine_args: list[dict[str, object]] = []

    class _DummyConn:
        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

    class _DummyEngine:
        def connect(self):
            return _DummyConn()

    def _fake_engine_from_config(section, *, prefix, poolclass, **_kwargs):
        captured_engine_args.append({"url": section["sqlalchemy.url"], "prefix": prefix, "poolclass": poolclass})
        return _DummyEngine()

    monkeypatch.setattr(mod, "engine_from_config", _fake_engine_from_config)
    mod.run_migrations_online()
    assert captured_engine_args[-1]["poolclass"] is sa_pool.NullPool
    assert captured_engine_args[-1]["url"] == (
        "postgresql+psycopg://direct_user:Top%40Secret99@ep-direct.neon.tech/neondb"
        "?sslmode=require&channel_binding=require"
    )

    for bad_url in (
        "   ",
        "mysql://direct_user:Top%40Secret99@ep-direct.neon.tech:3306/neondb",
        "postgresql://direct_user:Top%40Secret99@ep-direct.neon.tech:badport/neondb",
        "postgres://direct_user:Top%40Secret99@ep-direct.neon.tech/",
    ):
        monkeypatch.setenv("ALEMBIC_DATABASE_URL", bad_url)
        with pytest.raises(ValueError) as exc_info:
            mod.get_database_url()
        assert "Top%40Secret99" not in str(exc_info.value)
        assert "direct_user" not in str(exc_info.value)


def _yield_sess(engine):
    with Session(engine) as session:
        yield session
