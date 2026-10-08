"""Database and migration acceptance checks using a real PostgreSQL database."""

import json
import os
import subprocess
import sys
from collections.abc import Iterator
from pathlib import Path
from typing import Annotated
from uuid import uuid4

import pytest
from alembic import command
from alembic.config import Config
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient
from pydantic import SecretStr
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.db.session import Database, get_session
from app.main import create_app

pytestmark = pytest.mark.postgres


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


def test_migrations_upgrade_downgrade_and_upgrade_again(database: Database) -> None:
    config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    with database.engine.connect() as connection:
        assert inspect(connection).get_table_names() == []
        connection.rollback()
        config.attributes["connection"] = connection
        command.upgrade(config, "head")
        assert connection.scalar(text("SELECT version_num FROM alembic_version")) == "0001_baseline"
        connection.rollback()
        command.check(config)
        connection.rollback()
        command.downgrade(config, "-1")
        assert connection.scalar(text("SELECT COUNT(*) FROM alembic_version")) == 0
        connection.rollback()
        command.upgrade(config, "head")
        assert connection.scalar(text("SELECT version_num FROM alembic_version")) == "0001_baseline"


def test_sessions_commit_and_rollback_unfinished_work(database: Database) -> None:
    with database.engine.begin() as connection:
        connection.execute(text("CREATE TABLE transaction_probe (id INTEGER PRIMARY KEY)"))

    with database.sessions() as session:
        session.execute(text("INSERT INTO transaction_probe VALUES (1)"))
    with database.engine.connect() as connection:
        assert connection.scalar(text("SELECT COUNT(*) FROM transaction_probe")) == 0

    with database.sessions.begin() as session:
        session.execute(text("INSERT INTO transaction_probe VALUES (2)"))
    with pytest.raises(ValueError, match="rollback"), database.sessions.begin() as session:
        session.execute(text("INSERT INTO transaction_probe VALUES (3)"))
        raise ValueError("rollback")
    with database.engine.connect() as connection:
        assert connection.execute(text("SELECT id FROM transaction_probe")).scalars().all() == [2]


def test_connections_use_utc_and_return_to_pool(database: Database) -> None:
    with database.sessions() as first, database.sessions() as second:
        assert first is not second
        assert first.scalar(text("SHOW TIME ZONE")) == "UTC"
        assert second.scalar(text("SHOW TIME ZONE")) == "UTC"
    with database.engine.connect() as connection:
        assert connection.scalar(text("SELECT 1")) == 1


def test_request_session_cleanup_after_success_and_exception(database_settings: Settings) -> None:
    app = create_app(database_settings)
    register_probe_routes(app)
    with TestClient(app, raise_server_exceptions=False) as client:
        database: Database = app.state.database
        with database.engine.begin() as connection:
            connection.execute(text("CREATE TABLE transaction_probe (id INTEGER PRIMARY KEY)"))
        assert client.post("/probe/1").status_code == 200
        assert client.post("/probe/2?fail=true").status_code == 500
        assert client.post("/probe/3?commit=true").status_code == 200
        with database.engine.connect() as connection:
            assert connection.execute(text("SELECT id FROM transaction_probe")).scalars().all() == [
                3
            ]


def test_readiness_uses_postgres_and_returns_connections(database_settings: Settings) -> None:
    settings = database_settings.model_copy(update={"db_pool_size": 1, "db_max_overflow": 0})
    app = create_app(settings)
    with TestClient(app) as client:
        for _ in range(3):
            response = client.get("/api/v1/health/ready")
            assert response.status_code == 200
            assert response.json() == {"status": "ok"}
            assert response.headers["Cache-Control"] == "no-store"

        # The single pool slot remains available after each readiness request.
        database: Database = app.state.database
        with database.engine.connect() as connection:
            assert connection.scalar(text("SELECT 1")) == 1


def test_readiness_recovers_after_pool_exhaustion(database_settings: Settings) -> None:
    settings = database_settings.model_copy(
        update={"db_pool_size": 1, "db_max_overflow": 0, "db_pool_timeout": 1}
    )
    app = create_app(settings)
    with TestClient(app) as client:
        database: Database = app.state.database
        with database.engine.connect():
            assert client.get("/api/v1/health/live").status_code == 200
            response = client.get("/api/v1/health/ready")
            assert response.status_code == 503
            assert response.json()["error"]["code"] == "UNAVAILABLE"
            assert response.json()["request_id"] == response.headers["X-Request-ID"]
            assert client.get("/api/v1/health/live").status_code == 200
        assert client.get("/api/v1/health/ready").status_code == 200


def test_readiness_fails_for_missing_database(database_settings: Settings) -> None:
    database_name = f"missing_{uuid4().hex}"
    url = make_url(database_settings.database_url.get_secret_value()).set(database=database_name)
    settings = database_settings.model_copy(
        update={"database_url": SecretStr(url.render_as_string(hide_password=False))}
    )
    with TestClient(create_app(settings)) as client:
        response = client.get("/api/v1/health/ready")
        assert response.status_code == 503
        assert response.json()["error"]["code"] == "UNAVAILABLE"
        assert response.json()["request_id"] == response.headers["X-Request-ID"]
        assert client.get("/api/v1/health/live").status_code == 200
        assert database_name not in response.text


def test_migration_command_uses_environment_and_exits_cleanly(
    database: Database, database_settings: Settings
) -> None:
    environment = os.environ.copy()
    url = database_settings.database_url.get_secret_value()
    environment["DATABASE_URL"] = url
    for arguments, expected_revision in (
        (["upgrade", "head"], "0001_baseline"),
        (["check"], "0001_baseline"),
        (["current"], "0001_baseline"),
        (["downgrade", "-1"], None),
        (["upgrade", "head"], "0001_baseline"),
    ):
        result = subprocess.run(
            [sys.executable, "-m", "app.management.migrate", *arguments],
            cwd=Path(__file__).resolve().parents[1],
            env=environment,
            capture_output=True,
            text=True,
            timeout=15,
            check=False,
        )
        assert result.returncode == 0
        assert not result.stderr
        assert url not in result.stdout
        events = [json.loads(line) for line in result.stdout.splitlines() if line.startswith("{")]
        assert any(entry["event"] == "migration_completed" for entry in events)
        with database.engine.connect() as connection:
            assert (
                connection.scalar(text("SELECT version_num FROM alembic_version"))
                == expected_revision
            )

    # An unknown revision must fail without printing an exception traceback or connection URL.
    result = subprocess.run(
        [sys.executable, "-m", "app.management.migrate", "upgrade", "missing_revision"],
        cwd=Path(__file__).resolve().parents[1],
        env=environment,
        capture_output=True,
        text=True,
        timeout=15,
        check=False,
    )
    assert result.returncode == 1
    assert "migration_failed" in result.stdout
    assert url not in result.stdout + result.stderr
    assert "Traceback" not in result.stderr


def register_probe_routes(app: FastAPI) -> None:
    @app.post("/probe/{number}")
    def insert_probe(
        number: int,
        session: Annotated[Session, Depends(get_session)],
        fail: bool = False,
        commit: bool = False,
    ) -> dict[str, int]:
        session.execute(text("INSERT INTO transaction_probe VALUES (:id)"), {"id": number})
        if fail:
            raise ValueError("Test transaction failure")
        if commit:
            session.commit()
        return {"id": number}
