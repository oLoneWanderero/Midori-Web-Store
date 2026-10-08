"""Keep tests independent from the developer's environment and local secrets."""

import os
from collections.abc import Iterator
from pathlib import Path
from uuid import uuid4

import pytest
from alembic import command
from alembic.config import Config
from pydantic import SecretStr
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url

from app.core.config import Settings, get_settings
from app.db.session import Database


@pytest.fixture(autouse=True)
def isolated_settings(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    for name in (
        "ENVIRONMENT",
        "APP_HOST",
        "APP_PORT",
        "LOG_LEVEL",
        "DATABASE_URL",
        "DB_POOL_SIZE",
        "DB_MAX_OVERFLOW",
        "DB_POOL_TIMEOUT",
        "DB_CONNECT_TIMEOUT",
        "CORS_ORIGINS",
        "TRUSTED_HOSTS",
    ):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("DATABASE_URL", "postgresql+psycopg://test:test-password@127.0.0.1/test")
    monkeypatch.setenv("TRUSTED_HOSTS", '["localhost", "127.0.0.1", "[::1]", "testserver"]')
    monkeypatch.setitem(Settings.model_config, "env_file", None)
    get_settings.cache_clear()
    yield
    get_settings.cache_clear()


@pytest.fixture
def database_settings() -> Iterator[Settings]:
    configured_url = os.environ.get("TEST_DATABASE_URL")
    if not configured_url:
        pytest.skip("Use scripts/check_postgres.py or set TEST_DATABASE_URL")
    admin_url = make_url(configured_url)
    if admin_url.drivername != "postgresql+psycopg":
        pytest.fail("TEST_DATABASE_URL must use postgresql+psycopg")

    database_name = f"midori_test_{uuid4().hex}"
    admin = create_engine(admin_url, isolation_level="AUTOCOMMIT", hide_parameters=True)
    created = False
    try:
        with admin.connect() as connection:
            connection.execute(text(f'CREATE DATABASE "{database_name}"'))
        created = True
        url = admin_url.set(database=database_name)
        yield Settings(database_url=SecretStr(url.render_as_string(hide_password=False)))
    finally:
        if created:
            with admin.connect() as connection:
                connection.execute(text(f'DROP DATABASE "{database_name}" WITH (FORCE)'))
        admin.dispose()


@pytest.fixture
def database(database_settings: Settings) -> Iterator[Database]:
    database = Database.from_settings(database_settings)
    try:
        yield database
    finally:
        database.dispose()


@pytest.fixture
def migrated_database(database: Database) -> Database:
    config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    with database.engine.connect() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, "head")
    return database
