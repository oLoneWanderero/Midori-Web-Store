"""Keep tests independent from the developer's environment and local secrets."""

import os
from collections.abc import Callable, Iterator
from email.message import EmailMessage
from pathlib import Path
from uuid import uuid4

import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from pydantic import SecretStr
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url

from app.core.config import Settings, get_settings
from app.db.session import Database
from app.services.email_delivery import MailSender

pytest_plugins = ("catalog_test_helpers", "admin_helpers", "review_test_helpers")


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
        "CSRF_SECRET_KEY",
        "SESSION_COOKIE_NAME",
        "SESSION_EXPIRE_HOURS",
        "LOGIN_ACCOUNT_LIMIT",
        "LOGIN_IP_LIMIT",
        "LOGIN_WINDOW_SECONDS",
        "PUBLIC_SITE_URL",
        "SMTP_ENABLED",
        "SMTP_HOST",
        "SMTP_PORT",
        "SMTP_USER",
        "SMTP_PASSWORD",
        "SMTP_TIMEOUT_SECONDS",
        "EMAIL_VERIFICATION_HOURS",
        "PASSWORD_RESET_MINUTES",
        "EMAIL_COOLDOWN_SECONDS",
        "EMAIL_IP_LIMIT",
        "EMAIL_WINDOW_SECONDS",
        "GUEST_SESSION_COOKIE_NAME",
        "GUEST_SESSION_EXPIRE_HOURS",
        "ORDER_INITIAL_RESERVATION_HOURS",
        "ORDER_PICKUP_RESERVATION_HOURS",
        "ORDER_EXPIRATION_INTERVAL_SECONDS",
        "ORDER_EXPIRATION_BATCH_SIZE",
        "ORDER_LOOKUP_LIMIT",
        "ORDER_LOOKUP_WINDOW_SECONDS",
        "UPLOAD_DIR",
        "MAX_UPLOAD_SIZE",
        "MAX_UPLOAD_PIXELS",
        "CSRF_COOKIE_NAME",
    ):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("DATABASE_URL", "postgresql+psycopg://test:test-password@127.0.0.1/test")
    monkeypatch.setenv("TRUSTED_HOSTS", '["localhost", "127.0.0.1", "[::1]", "testserver"]')
    monkeypatch.setenv("CORS_ORIGINS", '["http://testserver"]')
    monkeypatch.setenv("CSRF_SECRET_KEY", "test-only-secret-key-not-for-deployment")
    monkeypatch.setitem(Settings.model_config, "env_file", None)
    get_settings.cache_clear()
    yield
    get_settings.cache_clear()


@pytest.fixture
def mail_outbox() -> list[EmailMessage]:
    return []


@pytest.fixture
def mail_sender(mail_outbox: list[EmailMessage]) -> MailSender:
    class RecordingSender:
        def send(self, message: EmailMessage) -> None:
            mail_outbox.append(message)

    return RecordingSender()


@pytest.fixture
def mutation_headers() -> Callable[[TestClient], dict[str, str]]:
    def prepare(client: TestClient) -> dict[str, str]:
        response = client.get("/api/v1/auth/csrf")
        assert response.status_code == 204
        return {"Origin": "http://testserver", "X-CSRF-Token": client.cookies["csrf_token"]}

    return prepare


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
