"""Database engine, session factory, and schema initialization."""

from collections.abc import Generator

from sqlalchemy import Engine, create_engine, event
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import get_settings
from app.db.base import Base


def create_db_engine(
    database_url: str | None = None,
    *,
    disable_prepared_statements: bool | None = None,
) -> Engine:
    """Create a SQLAlchemy engine for PostgreSQL (or SQLite in local tests)."""
    url = database_url or get_settings().DATABASE_URL
    connect_args: dict[str, object] = {}
    engine_kwargs: dict[str, object] = {
        "pool_pre_ping": True,
        "future": True,
    }
    if url.startswith("sqlite"):
        connect_args["check_same_thread"] = False
    else:
        should_disable_prepared = (
            get_settings().DB_DISABLE_PREPARED_STATEMENTS
            if disable_prepared_statements is None
            else disable_prepared_statements
        )
        # Neon Free suspends idle compute after ~5 minutes; recycle pooled connections
        # below that window and enforce bounded connection/checkout timeouts.
        connect_args["connect_timeout"] = 10
        if should_disable_prepared:
            # Optional PgBouncer transaction-pooling compatibility for Neon -pooler hosts.
            connect_args["prepare_threshold"] = None
        engine_kwargs["pool_recycle"] = 240
        engine_kwargs["pool_timeout"] = 15
        engine_kwargs["pool_size"] = 5
        engine_kwargs["max_overflow"] = 5

    engine = create_engine(
        url,
        connect_args=connect_args,
        **engine_kwargs,
    )

    if url.startswith("sqlite"):
        @event.listens_for(engine, "connect")
        def _enable_sqlite_fks(dbapi_connection, _connection_record) -> None:
            cursor = dbapi_connection.cursor()
            cursor.execute("PRAGMA foreign_keys=ON")
            cursor.close()

    return engine


engine = create_db_engine()
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)


def init_db(target_engine: Engine | None = None) -> None:
    """Create database tables if they do not exist. Does NOT auto-seed data."""
    import app.db.models  # noqa: F401  Ensure ORM metadata is registered

    Base.metadata.create_all(bind=target_engine or engine)


def get_db() -> Generator[Session, None, None]:
    """FastAPI dependency yielding a scoped database session."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
