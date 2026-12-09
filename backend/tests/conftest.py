"""Pytest fixtures for PowerPulse Milestone 1 tests."""

import os
import sys
from pathlib import Path

import pytest
from sqlalchemy import Engine
from sqlalchemy.orm import Session


BACKEND_DIR = Path(__file__).resolve().parents[1]
PROJECT_ROOT = BACKEND_DIR.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.core.config import get_settings  # noqa: E402
from app.db.base import Base  # noqa: E402
from app.db.seed import seed_database  # noqa: E402
from app.db.session import create_db_engine  # noqa: E402


@pytest.fixture(scope="session")
def data_processed_dir() -> Path:
    return get_settings().DATA_PROCESSED_DIR


@pytest.fixture(scope="session")
def ml_models_dir() -> Path:
    return get_settings().ML_MODELS_DIR


@pytest.fixture(scope="module")
def seeded_engine(tmp_path_factory: pytest.TempPathFactory, data_processed_dir: Path) -> Engine:
    """Provide an isolated database engine seeded once per test module.

    Uses TEST_DATABASE_URL if provided (e.g. PostgreSQL), otherwise an isolated SQLite file.
    """
    test_db_url = os.getenv("TEST_DATABASE_URL")
    if test_db_url:
        engine = create_db_engine(test_db_url)
        Base.metadata.drop_all(bind=engine)
    else:
        db_file = tmp_path_factory.mktemp("db") / "powerpulse_test.sqlite3"
        engine = create_db_engine(f"sqlite+pysqlite:///{db_file}")

    seed_database(target_engine=engine, data_dir=data_processed_dir)
    yield engine
    engine.dispose()


@pytest.fixture()
def db_session(seeded_engine: Engine) -> Session:
    with Session(seeded_engine) as session:
        yield session
