"""One engine per application and one synchronous session per request."""

from collections.abc import Iterator
from dataclasses import dataclass

from fastapi import Request
from sqlalchemy import Engine, create_engine
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import Settings


def create_database_engine(settings: Settings) -> Engine:
    return create_engine(
        make_url(settings.database_url.get_secret_value()),
        pool_pre_ping=True,
        pool_size=settings.db_pool_size,
        max_overflow=settings.db_max_overflow,
        pool_timeout=settings.db_pool_timeout,
        connect_args={"connect_timeout": settings.db_connect_timeout, "options": "-c timezone=UTC"},
        echo=False,
        hide_parameters=True,
    )


@dataclass(frozen=True)
class Database:
    engine: Engine
    sessions: sessionmaker[Session]

    @classmethod
    def from_settings(cls, settings: Settings) -> Database:
        engine = create_database_engine(settings)
        return cls(engine=engine, sessions=sessionmaker(bind=engine, expire_on_commit=False))

    def dispose(self) -> None:
        self.engine.dispose()


def get_session(request: Request) -> Iterator[Session]:
    database: Database = request.app.state.database
    # Closing rolls back unfinished transactions. Services explicitly choose when to commit.
    with database.sessions() as session:
        yield session
