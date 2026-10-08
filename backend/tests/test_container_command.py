"""Container startup encodes credentials and dispatches explicit commands."""

import os
import sys

import pytest
from sqlalchemy.engine import make_url

from app.management.container import main


@pytest.mark.parametrize("operation", ["serve", "migrate", "check"])
def test_container_command_uses_internal_database_address_and_encoded_password(
    operation: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured: list[str] = []

    def capture_exec(path: str, arguments: list[str]) -> None:
        assert path == sys.executable
        captured.extend(arguments)

    password = "private:@/ #%$password"
    monkeypatch.setenv("POSTGRES_USER", "midori")
    monkeypatch.setenv("POSTGRES_PASSWORD", password)
    monkeypatch.setenv("POSTGRES_DB", "midori")
    monkeypatch.setenv("TEST_DATABASE_URL", "previous-test-database")
    monkeypatch.setattr("app.management.container.os.execv", capture_exec)
    main([operation])
    url = make_url(os.environ["DATABASE_URL"])
    assert url.password == password
    assert url.host == "postgres"
    assert url.port == 5432
    assert url.username == "midori"
    assert url.database == "midori"
    assert captured[0] == sys.executable
    if operation == "check":
        assert captured[1].endswith("check.py")
        assert os.environ["TEST_DATABASE_URL"] == os.environ["DATABASE_URL"]
    elif operation == "migrate":
        assert captured[1:] == ["-m", "app.management.migrate", "upgrade", "head"]
    else:
        assert captured[1:] == ["-m", "app"]


@pytest.mark.parametrize("missing", ["POSTGRES_USER", "POSTGRES_PASSWORD", "POSTGRES_DB"])
def test_incomplete_credentials_prevent_start_without_disclosure(
    missing: str,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    for name in ("POSTGRES_USER", "POSTGRES_PASSWORD", "POSTGRES_DB"):
        monkeypatch.setenv(name, "private-value")
    monkeypatch.delenv(missing)

    def unexpected_exec(path: str, arguments: list[str]) -> None:
        pytest.fail("An incomplete database configuration must not start")

    monkeypatch.setattr("app.management.container.os.execv", unexpected_exec)
    assert main(["serve"]) == 1
    assert "private-value" not in capsys.readouterr().err
