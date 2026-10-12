"""Seed arguments and configuration fail without exposing secrets or connecting early."""

from unittest.mock import MagicMock

import pytest
from sqlalchemy.exc import SQLAlchemyError

from app.core.config import get_settings
from app.management.seed_catalog import main
from app.services.catalog_seed import SeedResult, seed_catalog


@pytest.mark.parametrize("value", ["0", "-1", "100001", "1.5", "private-password"])
def test_invalid_size_does_not_read_settings(
    value: str, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def unexpected_settings() -> None:
        pytest.fail("Invalid arguments must fail before reading settings")

    monkeypatch.setattr("app.management.seed_catalog.get_settings", unexpected_settings)
    with pytest.raises(SystemExit) as result:
        main(["--products", value])
    assert result.value.code == 2
    assert "private-password" not in capsys.readouterr().err


def test_production_is_rejected_before_database_connection(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("ENVIRONMENT", "production")
    factory = MagicMock()
    monkeypatch.setattr("app.management.seed_catalog.Database.from_settings", factory)
    assert main([]) == 1
    factory.assert_not_called()
    assert "disabled in production" in capsys.readouterr().err


def test_invalid_configuration_does_not_disclose_values(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("DATABASE_URL", "private-invalid-database")
    assert main([]) == 1
    output = capsys.readouterr().err
    assert "Invalid seed configuration" in output
    assert "private-invalid-database" not in output


@pytest.mark.parametrize("arguments,count", [([], 60), (["--products", "10000"], 10000)])
def test_seed_dispatches_count_and_disposes_engine(
    arguments: list[str],
    count: int,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    database = MagicMock()
    seed = MagicMock(return_value=SeedResult(created=2, skipped=count - 2))
    monkeypatch.setattr("app.management.seed_catalog.Database.from_settings", lambda _: database)
    monkeypatch.setattr("app.management.seed_catalog.seed_catalog", seed)
    assert main(arguments) == 0
    seed.assert_called_once_with(
        database.sessions.return_value.__enter__.return_value, product_count=count
    )
    database.dispose.assert_called_once()
    assert "created: 2" in capsys.readouterr().out


@pytest.mark.parametrize(
    "failure,code", [(SQLAlchemyError("private-sql"), 1), (KeyboardInterrupt(), 130)]
)
def test_seed_failure_is_sanitized_and_disposes_engine(
    failure: BaseException,
    code: int,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    database = MagicMock()
    monkeypatch.setattr("app.management.seed_catalog.Database.from_settings", lambda _: database)
    monkeypatch.setattr("app.management.seed_catalog.seed_catalog", MagicMock(side_effect=failure))
    assert main([]) == code
    database.dispose.assert_called_once()
    output = capsys.readouterr().err
    assert "rolled back" in output
    assert "private-sql" not in output


@pytest.mark.parametrize("count", [0, -1, 100001, True])
def test_service_rejects_unsupported_count_without_transaction(count: int) -> None:
    session = MagicMock()
    with pytest.raises(ValueError):
        seed_catalog(session, product_count=count)
    session.begin.assert_not_called()


def test_help_does_not_require_configuration(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("DATABASE_URL")
    get_settings.cache_clear()
    with pytest.raises(SystemExit) as result:
        main(["--help"])
    assert result.value.code == 0
