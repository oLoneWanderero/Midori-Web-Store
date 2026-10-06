import pytest
from pydantic import ValidationError

from app.core.config import Settings


def test_database_url_is_required(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("DATABASE_URL")
    with pytest.raises(ValidationError, match="database_url"):
        Settings()


@pytest.mark.parametrize(
    "url",
    [
        "",
        "invalid-secret",
        "sqlite:///test.db",
        "postgresql+asyncpg://user:private-password@localhost/test",
        "postgresql://user:private-password@localhost/test",
        "postgresql+psycopg://user@localhost/test",
        "postgresql+psycopg://user:private-password@localhost/",
        "postgresql+psycopg://user:private-password@localhost:0/test",
        "postgresql+psycopg://user:private-password@localhost:65536/test",
        "postgresql+psycopg://user:private-password@localhost:bad/test",
    ],
)
def test_invalid_database_url_is_rejected_and_hidden(
    url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("DATABASE_URL", url)
    with pytest.raises(ValidationError) as caught:
        Settings()
    assert "private-password" not in str(caught.value)
    assert "invalid-secret" not in str(caught.value)


def test_database_url_is_redacted(monkeypatch: pytest.MonkeyPatch) -> None:
    url = "postgresql+psycopg://user:private-password%25@localhost/test"
    monkeypatch.setenv("DATABASE_URL", url)
    settings = Settings()
    assert settings.database_url.get_secret_value() == url
    assert "private-password" not in repr(settings)
    assert "private-password" not in settings.model_dump_json()


@pytest.mark.parametrize(
    ("name", "value"),
    [
        ("DB_POOL_SIZE", "0"),
        ("DB_POOL_SIZE", "51"),
        ("DB_MAX_OVERFLOW", "-1"),
        ("DB_MAX_OVERFLOW", "51"),
        ("DB_POOL_TIMEOUT", "0"),
        ("DB_CONNECT_TIMEOUT", "0"),
    ],
)
def test_database_limits_are_validated(
    name: str, value: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv(name, value)
    with pytest.raises(ValidationError):
        Settings()
