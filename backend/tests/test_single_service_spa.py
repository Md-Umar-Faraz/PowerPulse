"""Tests for single-service FastAPI static SPA serving, CSP headers, and traversal protections."""

import os
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.core.config import Settings, get_settings
from app.db.session import get_db
from app.main import create_app


def _make_dist(tmp_path: Path) -> Path:
    dist_dir = tmp_path / "dist"
    assets_dir = dist_dir / "assets"
    assets_dir.mkdir(parents=True)
    (dist_dir / "index.html").write_text(
        "<!doctype html><html><body><div id='root'>PowerPulse SPA</div></body></html>",
        encoding="utf-8",
    )
    (assets_dir / "index-abc123.js").write_text("console.log('powerpulse');", encoding="utf-8")
    (assets_dir / "index-abc123.css").write_text("body { margin: 0; }", encoding="utf-8")
    (dist_dir / "robots.txt").write_text("User-agent: *\nAllow: /\n", encoding="utf-8")
    return dist_dir


def _make_spa_settings(dist_dir: Path, **overrides) -> Settings:
    base = dict(
        DATA_PROCESSED_DIR=get_settings().DATA_PROCESSED_DIR,
        ML_MODELS_DIR=get_settings().ML_MODELS_DIR,
        PRELOAD_GRADIENT_BOOSTING=True,
        RF_CACHE_MAX_SIZE=2,
        JWT_SECRET_KEY="test-spa-jwt-secret-at-least-32-bytes-long",
        LOGIN_THROTTLE_SECRET="test-spa-throttle-secret-at-least-32-bytes",
        SERVE_FRONTEND_DIST=True,
        FRONTEND_DIST_DIR=dist_dir,
    )
    base.update(overrides)
    return Settings(**base)


def test_frontend_serving_disabled_by_default(seeded_engine) -> None:
    default_settings = Settings(
        DATA_PROCESSED_DIR=get_settings().DATA_PROCESSED_DIR,
        ML_MODELS_DIR=get_settings().ML_MODELS_DIR,
        PRELOAD_GRADIENT_BOOSTING=True,
        JWT_SECRET_KEY="test-default-jwt-secret-at-least-32-bytes",
        LOGIN_THROTTLE_SECRET="test-default-throttle-secret-at-least-32",
    )
    assert default_settings.SERVE_FRONTEND_DIST is False

    app = create_app(settings=default_settings, db_engine=seeded_engine)
    app.dependency_overrides[get_db] = lambda: (yield from _yield_sess(seeded_engine))
    with TestClient(app, raise_server_exceptions=False) as client:
        r_root = client.get("/")
        assert r_root.status_code == 404
        assert "Content-Security-Policy" not in r_root.headers

        r_health = client.get("/health/live")
        assert r_health.status_code == 200
        assert "Content-Security-Policy" not in r_health.headers


def test_spa_enabled_requires_valid_dist_index(tmp_path: Path, seeded_engine) -> None:
    missing_dir = tmp_path / "nonexistent_dist"
    settings = _make_spa_settings(missing_dir)
    with pytest.raises(RuntimeError, match="index.html"):
        create_app(settings=settings, db_engine=seeded_engine)


def test_spa_routes_assets_cache_csp_and_api_priority(tmp_path: Path, seeded_engine) -> None:
    dist_dir = _make_dist(tmp_path)
    app = create_app(settings=_make_spa_settings(dist_dir), db_engine=seeded_engine)
    app.dependency_overrides[get_db] = lambda: (yield from _yield_sess(seeded_engine))

    expected_csp_directives = (
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data:",
        "font-src 'self' data:",
        "connect-src 'self'",
        "frame-ancestors 'none'",
        "base-uri 'self'",
        "form-action 'self'",
    )

    with TestClient(app, raise_server_exceptions=False) as client:
        # 1. Root & nested React Router paths serve index.html with no-cache + CSP + security headers
        for route in ("/", "/login", "/register", "/consumption", "/models", "/forecast", "/history", "/admin/users"):
            resp = client.get(route)
            assert resp.status_code == 200, route
            assert "text/html" in resp.headers["content-type"]
            assert "PowerPulse SPA" in resp.text
            assert resp.headers.get("Cache-Control") == "no-cache"
            assert resp.headers.get("X-Content-Type-Options") == "nosniff"
            assert resp.headers.get("X-Frame-Options") == "DENY"
            csp = resp.headers.get("Content-Security-Policy", "")
            for directive in expected_csp_directives:
                assert directive in csp

        assert client.head("/forecast").status_code == 200

        # 2. Hashed assets carry immutable 1-year cache + valid MIME types + CSP
        r_js = client.get("/assets/index-abc123.js")
        assert r_js.status_code == 200
        assert "javascript" in r_js.headers["content-type"]
        assert r_js.headers.get("Cache-Control") == "public, max-age=31536000, immutable"
        assert "default-src 'self'" in r_js.headers.get("Content-Security-Policy", "")

        r_css = client.get("/assets/index-abc123.css")
        assert r_css.status_code == 200
        assert "text/css" in r_css.headers["content-type"]
        assert r_css.headers.get("Cache-Control") == "public, max-age=31536000, immutable"

        # Asset 304 Not Modified preserves immutable Cache-Control and CSP
        etag = r_js.headers.get("etag")
        assert etag
        r_js_304 = client.get("/assets/index-abc123.js", headers={"If-None-Match": etag})
        assert r_js_304.status_code == 304
        assert r_js_304.headers.get("Cache-Control") == "public, max-age=31536000, immutable"
        assert "default-src 'self'" in r_js_304.headers.get("Content-Security-Policy", "")

        r_robots = client.get("/robots.txt")
        assert r_robots.status_code == 200
        assert "User-agent:" in r_robots.text

        # 3. API, health, and docs routes retain priority & real method checks (405 preserved on registered routes)
        assert client.get("/health/live").status_code == 200
        assert client.get("/api/v1/consumption/latest").status_code == 200
        assert client.get("/docs").status_code == 200
        assert (
            client.post(
                "/api/v1/auth/login",
                json={"email": "nobody@powerpulse.local", "password": "WrongPassword1"},
            ).status_code
            == 401
        )
        assert client.get("/api/v1/auth/login").status_code == 405
        assert client.post("/health/live").status_code == 405

        # Auth endpoints keep no-store Cache-Control even with SPA CSP active
        r_me = client.get("/api/v1/auth/me")
        assert r_me.status_code == 401
        assert r_me.headers.get("Cache-Control") == "no-store"

        # 4. Unknown /api/* and /health/* paths return JSON 404 across ALL HTTP methods (never 405 or index.html)
        for method in ("GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"):
            for unknown_api_or_health in ("/api/unknown", "/api/v1/nonexistent", "/health/nonexistent"):
                r_unmatched = client.request(method, unknown_api_or_health)
                assert r_unmatched.status_code == 404, f"{method} {unknown_api_or_health}"
                assert "PowerPulse SPA" not in r_unmatched.text
                if method != "HEAD":
                    assert r_unmatched.json() == {"detail": "Not Found"}

        # Missing assets return JSON 404 (never index.html)
        for missing_route in (
            "/assets/missing-chunk.js",
            "/assets/missing-style.css",
            "/favicon.ico",
            "/missing-file.json",
        ):
            r_404 = client.get(missing_route)
            assert r_404.status_code == 404, missing_route
            assert "PowerPulse SPA" not in r_404.text
            assert r_404.json() == {"detail": "Not Found"}


def test_spa_rejects_traversal_null_bytes_symlinks_and_prod_docs(
    tmp_path: Path, seeded_engine
) -> None:
    dist_dir = _make_dist(tmp_path)
    outside_secret = tmp_path / "secret.txt"
    outside_secret.write_text("TOP_SECRET_VALUE", encoding="utf-8")

    # Create symlinks attempting escape from root and /assets (when OS permits symlinks)
    root_symlink = dist_dir / "leak.txt"
    asset_symlink = dist_dir / "assets" / "leak.js"
    symlinks_created = False
    try:
        os.symlink(outside_secret, root_symlink)
        os.symlink(outside_secret, asset_symlink)
        symlinks_created = True
    except (OSError, NotImplementedError):
        symlinks_created = False

    prod_settings = _make_spa_settings(
        dist_dir,
        ENVIRONMENT="production",
        COOKIE_SECURE=True,
        HTTPS_ENABLED=True,
        TRUSTED_PROXY_CIDRS=["127.0.0.1/32"],
        CORS_ORIGINS=["https://app.powerpulse.example"],
        CSRF_TRUSTED_ORIGINS=["https://app.powerpulse.example"],
        ALLOWED_HOSTS=["app.powerpulse.example", "127.0.0.1", "testserver"],
    )
    app = create_app(settings=prod_settings, db_engine=seeded_engine)
    app.dependency_overrides[get_db] = lambda: (yield from _yield_sess(seeded_engine))

    with TestClient(app, raise_server_exceptions=False) as client:
        # Traversal, repeated encoding, backslash, encoded dots, dotfiles, and null bytes must return 404
        for bad_path in (
            "/..%2Fsecret.txt",
            "/%2e%2e/secret.txt",
            "/%252e%252e/secret.txt",
            "/%252e%252e/outside",
            "/sub/%2e%2e/%2e%2e/secret.txt",
            "/sub/%252e%252e/%252e%252e/secret.txt",
            "/%5c..%5csecret.txt",
            "/.env",
            "/.git/config",
            "/bad%00.txt",
            "/assets/..%2Findex.html",
        ):
            r_bad = client.get(bad_path)
            assert r_bad.status_code == 404, bad_path
            assert "TOP_SECRET_VALUE" not in r_bad.text
            assert "PowerPulse SPA" not in r_bad.text

        if symlinks_created:
            for sym_path in ("/leak.txt", "/assets/leak.js"):
                r_sym = client.get(sym_path)
                assert r_sym.status_code == 404, sym_path
                assert "TOP_SECRET_VALUE" not in r_sym.text

        # Production docs remain disabled (404 JSON, never index.html)
        for doc_path in ("/docs", "/redoc", "/openapi.json"):
            r_doc = client.get(doc_path)
            assert r_doc.status_code == 404, doc_path
            assert "PowerPulse SPA" not in r_doc.text
            assert r_doc.json() == {"detail": "Not Found"}

        # Normal production SPA route emits HSTS + CSP + cache-control cleanly
        r_spa = client.get("/forecast")
        assert r_spa.status_code == 200
        assert r_spa.headers.get("Strict-Transport-Security") == "max-age=31536000"
        assert "default-src 'self'" in r_spa.headers.get("Content-Security-Policy", "")
        assert r_spa.headers.get("Cache-Control") == "no-cache"


def _yield_sess(engine):
    with Session(engine) as session:
        yield session


def test_single_service_production_dockerfile_settings() -> None:
    repo_root = Path(__file__).resolve().parents[2]
    dockerfile_path = repo_root / "Dockerfile"
    if not dockerfile_path.exists():
        pytest.skip("Root single-service Dockerfile not mounted in this test environment.")

    content = dockerfile_path.read_text(encoding="utf-8")
    for expected in (
        "FROM node:22-alpine AS frontend-builder",
        "FROM python:3.13-slim AS runtime",
        "RUN npm ci",
        'ARG VITE_API_BASE_URL=""',
        "SERVE_FRONTEND_DIST=true",
        "FRONTEND_DIST_DIR=/app/frontend/dist",
        "ENABLED_FORECAST_MODELS=GradientBoosting,RandomForest",
        "RF_CACHE_MAX_SIZE=1",
        "RF_MAX_CONCURRENT_FORECASTS=1",
        "RF_MAX_QUEUED_FORECASTS=1",
        "DB_DISABLE_PREPARED_STATEMENTS=true",
        "ENVIRONMENT=production",
        'ARG MODEL_ARCHIVE_PROFILE="full"',
        "USER appuser",
        "--workers 1",
        "--port ${PORT:-8000}",
        "/health/live",
        "Missing built frontend index: /app/frontend/dist/index.html",
        "MODEL_ARCHIVE_PROFILE must be 'full' or 'gb-only'.",
        "MODEL_ARCHIVE_URL and MODEL_ARCHIVE_SHA256 build args are required.",
    ):
        assert expected in content

    assert "chown -R appuser:appuser /app" not in content
    for forbidden_secret_env in ("JWT_SECRET_KEY=", "LOGIN_THROTTLE_SECRET=", "DATABASE_URL="):
        assert forbidden_secret_env not in content
