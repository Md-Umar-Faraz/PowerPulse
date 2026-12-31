"""Integration tests for FastAPI endpoints, ML prediction parity, error handling, and DB transactions."""

import uuid
from datetime import datetime
from pathlib import Path

import pandas as pd
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete, func, select
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from app.core.config import Settings, get_settings
from app.db.models import ForecastPoint, ForecastRun, HourlyConsumption
from app.db.seed import seed_database
from app.db.session import create_db_engine, get_db
from app.main import create_app


def _register_and_get_headers(client: TestClient, email: str, password: str = "PowerPulse123") -> dict[str, str]:
    resp = client.post(
        "/api/v1/auth/register",
        json={"email": email, "full_name": "Test User", "password": password},
    )
    assert resp.status_code == 201, resp.text
    token = resp.json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture(scope="module")
def api_client(seeded_engine) -> TestClient:
    """Create a TestClient backed by the seeded test database and real ModelRegistry."""
    settings = Settings(
        DATA_PROCESSED_DIR=get_settings().DATA_PROCESSED_DIR,
        ML_MODELS_DIR=get_settings().ML_MODELS_DIR,
        PRELOAD_GRADIENT_BOOSTING=True,
        RF_CACHE_MAX_SIZE=3,
    )
    app = create_app(settings=settings, db_engine=seeded_engine)

    def _override_get_db():
        with Session(seeded_engine) as session:
            yield session

    app.dependency_overrides[get_db] = _override_get_db

    with TestClient(app, raise_server_exceptions=False) as client:
        yield client


@pytest.fixture(scope="module")
def auth_headers(api_client: TestClient) -> dict[str, str]:
    return _register_and_get_headers(api_client, f"api_tester_{uuid.uuid4().hex[:8]}@powerpulse.local")


def test_health_live_and_ready(api_client: TestClient) -> None:
    live = api_client.get("/health/live")
    assert live.status_code == 200
    assert live.json()["status"] == "ok"

    ready = api_client.get("/health/ready")
    assert ready.status_code == 200
    body = ready.json()
    assert body["status"] == "ready"
    assert body["database_connected"] is True
    assert body["models_ready"] is True
    assert body["gb_loaded_count"] == 24
    assert body["rf_cache_max_size"] == 3
    assert "models_dir" not in body


def test_health_ready_returns_503_when_db_unavailable(seeded_engine) -> None:
    settings = get_settings()
    app = create_app(settings=settings, db_engine=seeded_engine)

    class _BrokenSession:
        def execute(self, *_args, **_kwargs):
            raise OperationalError("SELECT 1", {}, Exception("db down"))

    def _broken_db():
        yield _BrokenSession()

    app.dependency_overrides[get_db] = _broken_db
    with TestClient(app, raise_server_exceptions=False) as client:
        resp = client.get("/health/ready")
        assert resp.status_code == 503
        assert resp.json()["status"] == "unavailable"
        assert resp.json()["database_connected"] is False


def test_openapi_swagger_accessible(api_client: TestClient) -> None:
    assert api_client.get("/openapi.json").status_code == 200
    assert api_client.get("/docs").status_code == 200


def test_consumption_history_and_latest(api_client: TestClient) -> None:
    latest = api_client.get("/api/v1/consumption/latest")
    assert latest.status_code == 200
    latest_data = latest.json()
    assert latest_data["timestamp"] == "2010-11-26T20:00:00"
    assert latest_data["is_valid"] is True
    assert latest_data["energy_kwh"] == pytest.approx(1.1637, abs=1e-6)

    page = api_client.get(
        "/api/v1/consumption",
        params={
            "start": "2010-11-26T17:00:00",
            "end": "2010-11-26T21:00:00",
            "include_invalid": "true",
            "limit": 3,
            "offset": 0,
        },
    )
    assert page.status_code == 200
    body = page.json()
    assert body["total"] == 5
    assert len(body["items"]) == 3
    assert body["items"][0]["timestamp"] == "2010-11-26T17:00:00"

    bad_range = api_client.get(
        "/api/v1/consumption",
        params={"start": "2010-11-26T20:00:00", "end": "2010-11-26T10:00:00"},
    )
    assert bad_range.status_code == 422
    assert bad_range.json()["error"]["code"] == "invalid_date_range"


def test_forecast_endpoints_require_authentication(api_client: TestClient) -> None:
    assert (
        api_client.post(
            "/api/v1/forecast/generate",
            json={"forecast_origin": "2010-11-26T20:00:00", "model": "auto"},
        ).status_code
        == 401
    )
    assert api_client.get("/api/v1/forecast").status_code == 401
    assert api_client.get(f"/api/v1/forecast/{uuid.uuid4()}").status_code == 401


def test_forecast_generate_parity_with_forecast_24h_csv(
    api_client: TestClient,
    auth_headers: dict[str, str],
    data_processed_dir: Path,
) -> None:
    resp = api_client.post(
        "/api/v1/forecast/generate",
        json={"forecast_origin": "2010-11-26T20:00:00", "model": "auto"},
        headers=auth_headers,
    )
    assert resp.status_code == 201
    data = resp.json()

    assert data["model_name"] == "GradientBoosting"
    assert data["is_selected_default"] is True
    assert data["forecast_origin"] == "2010-11-26T20:00:00"
    assert data["horizon_count"] == 24
    assert data["user_id"] is not None
    assert len(data["points"]) == 24

    expected_df = pd.read_csv(data_processed_dir / "forecast_24h.csv")
    for idx, pt in enumerate(data["points"]):
        assert pt["horizon_hours"] == idx + 1
        assert pt["horizon"] == f"{idx + 1}h"
        assert pt["target_hour"] == expected_df.loc[idx, "target_hour"].replace(" ", "T")
        assert pt["predicted_energy_kwh"] == pytest.approx(
            float(expected_df.loc[idx, "predicted_energy_kwh"]),
            abs=1e-9,
        )

    run_id = data["run_id"]
    fetched = api_client.get(f"/api/v1/forecast/{run_id}", headers=auth_headers)
    assert fetched.status_code == 200
    assert fetched.json()["run_id"] == run_id
    assert len(fetched.json()["points"]) == 24


def test_forecast_generate_random_forest_respects_bounded_cache(
    api_client: TestClient,
    auth_headers: dict[str, str],
) -> None:
    resp = api_client.post(
        "/api/v1/forecast/generate",
        json={"forecast_origin": "2010-11-26T20:00:00", "model": "RandomForest"},
        headers=auth_headers,
    )
    assert resp.status_code == 201
    data = resp.json()
    assert data["model_name"] == "RandomForest"
    assert data["is_selected_default"] is False
    assert len(data["points"]) == 24
    assert all(pt["predicted_energy_kwh"] >= 0.0 for pt in data["points"])

    ready = api_client.get("/health/ready").json()
    assert ready["rf_cached_count"] <= 3


def test_forecast_generate_error_conditions(
    api_client: TestClient,
    auth_headers: dict[str, str],
) -> None:
    r_404 = api_client.post(
        "/api/v1/forecast/generate",
        json={"forecast_origin": "2020-01-01T00:00:00", "model": "auto"},
        headers=auth_headers,
    )
    assert r_404.status_code == 404
    assert r_404.json()["error"]["code"] == "origin_not_found"

    r_invalid = api_client.post(
        "/api/v1/forecast/generate",
        json={"forecast_origin": "2010-11-26T21:00:00", "model": "auto"},
        headers=auth_headers,
    )
    assert r_invalid.status_code == 422
    assert r_invalid.json()["error"]["code"] == "insufficient_history"

    r_early = api_client.post(
        "/api/v1/forecast/generate",
        json={"forecast_origin": "2006-12-23T16:00:00", "model": "auto"},
        headers=auth_headers,
    )
    assert r_early.status_code == 422
    assert r_early.json()["error"]["code"] == "insufficient_history"

    r_tz = api_client.post(
        "/api/v1/forecast/generate",
        json={"forecast_origin": "2010-11-26T20:00:00Z", "model": "auto"},
        headers=auth_headers,
    )
    assert r_tz.status_code == 422


def test_forecast_history_and_missing_run(
    api_client: TestClient,
    auth_headers: dict[str, str],
) -> None:
    hist = api_client.get("/api/v1/forecast", params={"limit": 10, "offset": 0}, headers=auth_headers)
    assert hist.status_code == 200
    assert hist.json()["total"] >= 1

    missing = api_client.get(f"/api/v1/forecast/{uuid.uuid4()}", headers=auth_headers)
    assert missing.status_code == 404
    assert missing.json()["error"]["code"] == "forecast_run_not_found"


def test_models_and_evaluations_endpoints(api_client: TestClient) -> None:
    models_resp = api_client.get("/api/v1/models")
    assert models_resp.status_code == 200
    m_data = models_resp.json()
    assert m_data["selected_model"] == "GradientBoosting"
    assert set(m_data["supported_models"]) == {"GradientBoosting", "RandomForest"}
    assert len(m_data["supported_horizons"]) == 24
    assert "models_dir" not in str(m_data)

    eval_resp = api_client.get("/api/v1/models/evaluations")
    assert eval_resp.status_code == 200
    e_data = eval_resp.json()
    assert e_data["selected_model"] == "GradientBoosting"
    assert len(e_data["summaries"]) == 2
    assert len(e_data["evaluations"]) == 48

    bad_filter = api_client.get("/api/v1/models/evaluations", params={"model": "XGBoost"})
    assert bad_filter.status_code == 400
    assert bad_filter.json()["error"]["code"] == "invalid_model"


def test_forecast_transaction_rollback_on_persistence_failure(
    tmp_path: Path,
    data_processed_dir: Path,
    ml_models_dir: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify DB rollback leaves zero partial ForecastRun or ForecastPoint rows on failure."""
    db_file = tmp_path / "rollback_test.sqlite3"
    engine = create_db_engine(f"sqlite+pysqlite:///{db_file}")
    seed_database(target_engine=engine, data_dir=data_processed_dir)

    settings = Settings(
        DATA_PROCESSED_DIR=data_processed_dir,
        ML_MODELS_DIR=ml_models_dir,
        PRELOAD_GRADIENT_BOOSTING=True,
        RF_CACHE_MAX_SIZE=2,
    )
    app = create_app(settings=settings, db_engine=engine)
    app.dependency_overrides[get_db] = lambda: (yield from _yield_session(engine))

    with TestClient(app, raise_server_exceptions=False) as client:
        headers = _register_and_get_headers(client, "rollback@powerpulse.local")

    with Session(engine) as check_sess:
        initial_runs = check_sess.scalar(select(func.count()).select_from(ForecastRun))
        initial_points = check_sess.scalar(select(func.count()).select_from(ForecastPoint))

    def _failing_commit_db():
        with Session(engine) as session:
            monkeypatch.setattr(
                session,
                "commit",
                lambda: (_ for _ in ()).throw(RuntimeError("Simulated DB commit failure")),
            )
            yield session

    app.dependency_overrides[get_db] = _failing_commit_db
    with TestClient(app, raise_server_exceptions=False) as client:
        resp = client.post(
            "/api/v1/forecast/generate",
            json={"forecast_origin": "2010-11-26T20:00:00", "model": "auto"},
            headers=headers,
        )
        assert resp.status_code == 500
        assert resp.json()["error"]["code"] == "internal_error"

    with Session(engine) as check_sess:
        assert check_sess.scalar(select(func.count()).select_from(ForecastRun)) == initial_runs
        assert check_sess.scalar(select(func.count()).select_from(ForecastPoint)) == initial_points

    engine.dispose()


def test_forecast_api_detects_timestamp_gap(
    tmp_path: Path,
    data_processed_dir: Path,
    ml_models_dir: Path,
) -> None:
    """Verify API returns 422 when a timestamp row is missing inside the 168h window."""
    db_file = tmp_path / "api_gap_test.sqlite3"
    engine = create_db_engine(f"sqlite+pysqlite:///{db_file}")
    seed_database(target_engine=engine, data_dir=data_processed_dir)

    with Session(engine) as session:
        session.execute(
            delete(HourlyConsumption).where(HourlyConsumption.timestamp == datetime(2010, 11, 25, 10, 0, 0))
        )
        session.commit()

    settings = Settings(
        DATA_PROCESSED_DIR=data_processed_dir,
        ML_MODELS_DIR=ml_models_dir,
        PRELOAD_GRADIENT_BOOSTING=True,
        RF_CACHE_MAX_SIZE=2,
    )
    app = create_app(settings=settings, db_engine=engine)
    app.dependency_overrides[get_db] = lambda: (yield from _yield_session(engine))

    with TestClient(app, raise_server_exceptions=False) as client:
        headers = _register_and_get_headers(client, "gap@powerpulse.local")
        resp = client.post(
            "/api/v1/forecast/generate",
            json={"forecast_origin": "2010-11-26T20:00:00", "model": "auto"},
            headers=headers,
        )
        assert resp.status_code == 422
        assert resp.json()["error"]["code"] == "insufficient_history"

    engine.dispose()


@pytest.mark.parametrize(
    ("bad_pred", "should_fail"),
    [
        (float("nan"), True),
        (float("inf"), True),
        (float("-inf"), True),
        (-0.001, True),
        (0.0, False),
        (1.25, False),
    ],
)
def test_forecast_rejects_non_finite_and_negative_predictions(
    seeded_engine,
    data_processed_dir: Path,
    ml_models_dir: Path,
    monkeypatch: pytest.MonkeyPatch,
    bad_pred: float,
    should_fail: bool,
) -> None:
    """Verify generate_forecast rejects NaN, +inf, -inf, and negative outputs while accepting >= 0 finite values."""
    import numpy as np
    from app.ml.model_registry import LoadedModelEntry, ModelRegistry

    settings = Settings(
        DATA_PROCESSED_DIR=data_processed_dir,
        ML_MODELS_DIR=ml_models_dir,
        PRELOAD_GRADIENT_BOOSTING=True,
        RF_CACHE_MAX_SIZE=2,
    )
    app = create_app(settings=settings, db_engine=seeded_engine)
    app.dependency_overrides[get_db] = lambda: (yield from _yield_session(seeded_engine))

    class _StubModel:
        def __init__(self, val: float) -> None:
            self.val = val

        def predict(self, _X):
            return np.array([self.val], dtype=float)

    with TestClient(app, raise_server_exceptions=False) as client:
        headers = _register_and_get_headers(
            client,
            f"finite_{str(bad_pred).replace('-', 'neg').replace('.', '_')}@powerpulse.local",
        )
        registry: ModelRegistry = app.state.model_registry
        orig_get_model = registry.get_model

        def _patched_get_model(model_name: str, horizon: int) -> LoadedModelEntry:
            real_entry = orig_get_model(model_name, horizon)
            if horizon == 1:
                return LoadedModelEntry(model=_StubModel(bad_pred), metadata=real_entry.metadata)
            return real_entry

        monkeypatch.setattr(registry, "get_model", _patched_get_model)
        resp = client.post(
            "/api/v1/forecast/generate",
            json={"forecast_origin": "2010-11-26T20:00:00", "model": "GradientBoosting"},
            headers=headers,
        )
        if should_fail:
            assert resp.status_code == 503
            assert resp.json()["error"]["code"] == "model_artifact_error"
        else:
            assert resp.status_code == 201
            assert len(resp.json()["points"]) == 24
            assert resp.json()["points"][0]["predicted_energy_kwh"] == pytest.approx(bad_pred)


def test_gb_only_api_mode_preserves_comparisons_and_rejects_rf_forecast(
    seeded_engine,
    data_processed_dir: Path,
    ml_models_dir: Path,
    tmp_path: Path,
) -> None:
    """Verify GradientBoosting-only deployment serves /models comparisons and rejects RF forecast cleanly."""
    import shutil

    gb_only_dir = tmp_path / "gb_only_models"
    gb_only_dir.mkdir()
    for h in range(1, 25):
        shutil.copy2(ml_models_dir / f"GradientBoosting_horizon_{h}h.joblib", gb_only_dir)
        shutil.copy2(ml_models_dir / f"GradientBoosting_horizon_{h}h_meta.json", gb_only_dir)
        shutil.copy2(ml_models_dir / f"RandomForest_horizon_{h}h_meta.json", gb_only_dir)

    settings = Settings(
        DATA_PROCESSED_DIR=data_processed_dir,
        ML_MODELS_DIR=gb_only_dir,
        ENABLED_FORECAST_MODELS=["GradientBoosting"],
        PRELOAD_GRADIENT_BOOSTING=True,
        RF_CACHE_MAX_SIZE=1,
    )
    app = create_app(settings=settings, db_engine=seeded_engine)
    app.dependency_overrides[get_db] = lambda: (yield from _yield_session(seeded_engine))

    with TestClient(app, raise_server_exceptions=False) as client:
        ready = client.get("/health/ready")
        assert ready.status_code == 200
        assert ready.json()["supported_models"] == ["GradientBoosting"]
        assert ready.json()["gb_loaded_count"] == 24

        models_resp = client.get("/api/v1/models")
        assert models_resp.status_code == 200
        m_data = models_resp.json()
        assert m_data["supported_models"] == ["GradientBoosting"]
        assert {m["model_name"] for m in m_data["models"]} == {"GradientBoosting", "RandomForest"}

        eval_resp = client.get("/api/v1/models/evaluations")
        assert eval_resp.status_code == 200
        assert len(eval_resp.json()["summaries"]) == 2
        assert len(eval_resp.json()["evaluations"]) == 48

        headers = _register_and_get_headers(client, f"gbonly_{uuid.uuid4().hex[:8]}@powerpulse.local")

        gb_resp = client.post(
            "/api/v1/forecast/generate",
            json={"forecast_origin": "2010-11-26T20:00:00", "model": "auto"},
            headers=headers,
        )
        assert gb_resp.status_code == 201
        assert gb_resp.json()["model_name"] == "GradientBoosting"
        assert len(gb_resp.json()["points"]) == 24

        with Session(seeded_engine) as verify_sess:
            runs_before = verify_sess.scalar(select(func.count()).select_from(ForecastRun))
            points_before = verify_sess.scalar(select(func.count()).select_from(ForecastPoint))

        rf_resp = client.post(
            "/api/v1/forecast/generate",
            json={"forecast_origin": "2010-11-26T20:00:00", "model": "RandomForest"},
            headers=headers,
        )
        assert rf_resp.status_code == 400
        assert rf_resp.json()["error"]["code"] == "invalid_model"
        assert "disabled" in rf_resp.json()["error"]["message"].lower()

        with Session(seeded_engine) as verify_sess:
            runs_after = verify_sess.scalar(select(func.count()).select_from(ForecastRun))
            points_after = verify_sess.scalar(select(func.count()).select_from(ForecastPoint))
        assert runs_after == runs_before
        assert points_after == points_before


def test_rf_only_api_mode_auto_fallback_and_gb_rejection(
    seeded_engine,
    data_processed_dir: Path,
    ml_models_dir: Path,
    tmp_path: Path,
) -> None:
    """Verify RF-only mode falls back safely for model='auto' and rejects GB with zero DB writes."""
    import shutil

    rf_only_dir = tmp_path / "rf_only_models_api"
    rf_only_dir.mkdir()
    for h in range(1, 25):
        shutil.copy2(ml_models_dir / f"RandomForest_horizon_{h}h.joblib", rf_only_dir)
        shutil.copy2(ml_models_dir / f"RandomForest_horizon_{h}h_meta.json", rf_only_dir)
        shutil.copy2(ml_models_dir / f"GradientBoosting_horizon_{h}h_meta.json", rf_only_dir)

    settings = Settings(
        DATA_PROCESSED_DIR=data_processed_dir,
        ML_MODELS_DIR=rf_only_dir,
        ENABLED_FORECAST_MODELS=["RandomForest"],
        DEFAULT_MODEL="auto",
        PRELOAD_GRADIENT_BOOSTING=True,
        RF_CACHE_MAX_SIZE=2,
    )
    app = create_app(settings=settings, db_engine=seeded_engine)
    app.dependency_overrides[get_db] = lambda: (yield from _yield_session(seeded_engine))

    with TestClient(app, raise_server_exceptions=False) as client:
        headers = _register_and_get_headers(client, f"rfonly_{uuid.uuid4().hex[:8]}@powerpulse.local")

        auto_resp = client.post(
            "/api/v1/forecast/generate",
            json={"forecast_origin": "2010-11-26T20:00:00", "model": "auto"},
            headers=headers,
        )
        assert auto_resp.status_code == 201
        assert auto_resp.json()["model_name"] == "RandomForest"
        assert auto_resp.json()["is_selected_default"] is False
        assert len(auto_resp.json()["points"]) == 24

        with Session(seeded_engine) as verify_sess:
            runs_before = verify_sess.scalar(select(func.count()).select_from(ForecastRun))
            points_before = verify_sess.scalar(select(func.count()).select_from(ForecastPoint))

        gb_resp = client.post(
            "/api/v1/forecast/generate",
            json={"forecast_origin": "2010-11-26T20:00:00", "model": "GradientBoosting"},
            headers=headers,
        )
        assert gb_resp.status_code == 400
        assert gb_resp.json()["error"]["code"] == "invalid_model"
        assert "disabled" in gb_resp.json()["error"]["message"].lower()

        with Session(seeded_engine) as verify_sess:
            runs_after = verify_sess.scalar(select(func.count()).select_from(ForecastRun))
            points_after = verify_sess.scalar(select(func.count()).select_from(ForecastPoint))
        assert runs_after == runs_before
        assert points_after == points_before


def test_rf_capacity_exhaustion_returns_503_while_gb_remains_responsive(
    seeded_engine,
    data_processed_dir: Path,
    ml_models_dir: Path,
) -> None:
    """Verify saturated RF inference fails cleanly with 503 Retry-After while GB still succeeds."""
    settings = Settings(
        DATA_PROCESSED_DIR=data_processed_dir,
        ML_MODELS_DIR=ml_models_dir,
        ENABLED_FORECAST_MODELS=["GradientBoosting", "RandomForest"],
        PRELOAD_GRADIENT_BOOSTING=True,
        RF_CACHE_MAX_SIZE=1,
        RF_MAX_CONCURRENT_FORECASTS=1,
        RF_MAX_QUEUED_FORECASTS=0,
    )
    app = create_app(settings=settings, db_engine=seeded_engine)
    app.dependency_overrides[get_db] = lambda: (yield from _yield_session(seeded_engine))

    with TestClient(app, raise_server_exceptions=False) as client:
        headers = _register_and_get_headers(client, f"rfbusy_{uuid.uuid4().hex[:8]}@powerpulse.local")
        registry = app.state.model_registry

        # Simulate active RF slot already occupied
        with registry.rf_execution_slot():
            rf_busy = client.post(
                "/api/v1/forecast/generate",
                json={"forecast_origin": "2010-11-26T20:00:00", "model": "RandomForest"},
                headers=headers,
            )
            assert rf_busy.status_code == 503
            assert rf_busy.json()["error"]["code"] == "model_busy"
            assert rf_busy.headers.get("Retry-After") == "15"

            # GradientBoosting stays completely responsive while RF is saturated
            gb_ok = client.post(
                "/api/v1/forecast/generate",
                json={"forecast_origin": "2010-11-26T20:00:00", "model": "GradientBoosting"},
                headers=headers,
            )
            assert gb_ok.status_code == 201
            assert gb_ok.json()["model_name"] == "GradientBoosting"

        # Once RF slot frees, RandomForest works normally again
        rf_ok = client.post(
            "/api/v1/forecast/generate",
            json={"forecast_origin": "2010-11-26T20:00:00", "model": "RandomForest"},
            headers=headers,
        )
        assert rf_ok.status_code == 201
        assert rf_ok.json()["model_name"] == "RandomForest"
        assert len(rf_ok.json()["points"]) == 24
        assert client.get("/health/ready").json()["rf_cached_count"] == 1


def test_forecast_session_lifecycle_cancellation_and_abandon_on_cancel_false(
    seeded_engine,
    data_processed_dir: Path,
    ml_models_dir: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify abandon_on_cancel=False, DB read rollback before inference, and clean RF abort."""
    from app.core.exceptions import ClientDisconnectedError
    from app.services.forecast_service import generate_forecast

    settings = Settings(
        DATA_PROCESSED_DIR=data_processed_dir,
        ML_MODELS_DIR=ml_models_dir,
        ENABLED_FORECAST_MODELS=["GradientBoosting", "RandomForest"],
        PRELOAD_GRADIENT_BOOSTING=True,
        RF_CACHE_MAX_SIZE=1,
    )
    app = create_app(settings=settings, db_engine=seeded_engine)

    lifecycle_events: list[str] = []

    def _tracked_db():
        with Session(seeded_engine) as session:
            orig_rollback = session.rollback
            orig_commit = session.commit
            orig_close = session.close

            def _rollback():
                lifecycle_events.append("rollback")
                return orig_rollback()

            def _commit():
                lifecycle_events.append("commit")
                return orig_commit()

            def _close():
                lifecycle_events.append("close")
                return orig_close()

            monkeypatch.setattr(session, "rollback", _rollback)
            monkeypatch.setattr(session, "commit", _commit)
            monkeypatch.setattr(session, "close", _close)
            yield session

    app.dependency_overrides[get_db] = _tracked_db

    with TestClient(app, raise_server_exceptions=False) as client:
        headers = _register_and_get_headers(client, f"lifecycle_{uuid.uuid4().hex[:8]}@powerpulse.local")
        lifecycle_events.clear()

        import anyio.to_thread as to_thread_mod
        seen_abandon_flags: list[tuple[str, bool]] = []
        orig_run_sync = to_thread_mod.run_sync

        async def _spy_run_sync(func, *args, abandon_on_cancel=False, **kwargs):
            seen_abandon_flags.append((getattr(func, "__name__", str(func)), abandon_on_cancel))
            return await orig_run_sync(func, *args, abandon_on_cancel=abandon_on_cancel, **kwargs)

        monkeypatch.setattr(to_thread_mod, "run_sync", _spy_run_sync)

        resp = client.post(
            "/api/v1/forecast/generate",
            json={"forecast_origin": "2010-11-26T20:00:00", "model": "GradientBoosting"},
            headers=headers,
        )
        assert resp.status_code == 201
        assert ("_execute", False) in seen_abandon_flags
        assert all(flag is False for _, flag in seen_abandon_flags)
        assert lifecycle_events == ["rollback", "commit", "close"]

        # Verify RF mid-inference disconnect raises ClientDisconnectedError without DB writes or slot leaks
        registry = app.state.model_registry
        with Session(seeded_engine) as sess:
            runs_before = sess.scalar(select(func.count()).select_from(ForecastRun))
            points_before = sess.scalar(select(func.count()).select_from(ForecastPoint))

            cancel_calls = 0

            def _cancel_after_two_checks() -> bool:
                nonlocal cancel_calls
                cancel_calls += 1
                return cancel_calls >= 3

            with pytest.raises(ClientDisconnectedError):
                generate_forecast(
                    sess,
                    registry,
                    forecast_origin=datetime(2010, 11, 26, 20, 0, 0),
                    requested_model="RandomForest",
                    cancel_check=_cancel_after_two_checks,
                )

            runs_after = sess.scalar(select(func.count()).select_from(ForecastRun))
            points_after = sess.scalar(select(func.count()).select_from(ForecastPoint))
            assert runs_after == runs_before
            assert points_after == points_before
            with registry._rf_queue_lock:
                assert registry._rf_in_flight == 0


def _yield_session(engine):
    with Session(engine) as session:
        yield session
