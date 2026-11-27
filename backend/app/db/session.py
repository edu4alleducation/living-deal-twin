from collections.abc import Generator

from sqlalchemy import create_engine
from sqlalchemy.engine import Engine, make_url
from sqlalchemy.orm import Session, sessionmaker

from app.config import get_settings


def create_db_engine(database_url: str) -> Engine:
    connect_args = {"check_same_thread": False} if database_url.startswith("sqlite") else {}
    parsed = make_url(database_url)
    if parsed.get_backend_name() == "postgresql" and parsed.port == 6543:
        return create_engine(
            database_url,
            hide_parameters=True,
            pool_pre_ping=True,
            pool_size=1,
            # Hosted chat processing can hold a connection during provider calls.
            # Leave room for concurrent authenticated reads without retaining idle connections.
            max_overflow=2,
            connect_args={"prepare_threshold": None},
        )
    return create_engine(
        database_url, hide_parameters=True, pool_pre_ping=True, connect_args=connect_args
    )


engine = create_db_engine(get_settings().database_url)
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)


def get_db() -> Generator[Session]:
    session = SessionLocal()
    try:
        yield session
    finally:
        session.close()
