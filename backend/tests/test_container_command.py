"""Container startup encodes credentials and dispatches explicit commands."""

import os
import sys

import pytest
from sqlalchemy.engine import make_url

from app.management.container import main


@pytest.mark.parametrize(
    "operation",
    [
        "serve",
        "migrate",
        "check",
        "create-admin",
        "bootstrap-admin",
        "cleanup-sessions",
        "seed-catalog",
        "expire-orders",
    ],
)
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
    else:
        expected = {
            "serve": ["-m", "app"],
            "migrate": ["-m", "app.management.migrate", "upgrade", "head"],
            "create-admin": ["-m", "app.management.create_admin"],
            "bootstrap-admin": ["-m", "app.management.bootstrap_admin"],
            "cleanup-sessions": ["-m", "app.management.cleanup_sessions"],
            "seed-catalog": ["-m", "app.management.seed_catalog"],
            "expire-orders": ["-m", "app.management.expire_orders"],
        }
        assert captured[1:] == expected[operation]
        assert os.environ["TEST_DATABASE_URL"] == "previous-test-database"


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


@pytest.mark.parametrize("batch_size", ["1", "500", "10000"])
def test_cleanup_forwards_only_validated_batch_size(
    batch_size: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    for name in ("POSTGRES_USER", "POSTGRES_PASSWORD", "POSTGRES_DB"):
        monkeypatch.setenv(name, "midori")
    captured: list[str] = []
    monkeypatch.setattr(
        "app.management.container.os.execv",
        lambda path, arguments: captured.extend(arguments),
    )

    main(["cleanup-sessions", "--batch-size", batch_size])

    assert captured == [
        sys.executable,
        "-m",
        "app.management.cleanup_sessions",
        "--batch-size",
        batch_size,
    ]


def test_expiration_forwards_the_one_shot_flag(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in ("POSTGRES_USER", "POSTGRES_PASSWORD", "POSTGRES_DB"):
        monkeypatch.setenv(name, "midori")
    captured: list[str] = []
    monkeypatch.setattr(
        "app.management.container.os.execv", lambda path, arguments: captured.extend(arguments)
    )
    main(["expire-orders", "--once"])
    assert captured == [sys.executable, "-m", "app.management.expire_orders", "--once"]


@pytest.mark.parametrize(
    "arguments",
    [
        ["private-value"],
        ["create-admin", "--password", "private-value"],
        ["create-admin", "--email", "private-value"],
        ["create-admin", "--batch-size", "100"],
        ["serve", "--batch-size", "100"],
        ["cleanup-sessions", "--batch-size", "private-value"],
        ["cleanup-sessions", "--batch-size", "0"],
        ["cleanup-sessions", "--batch-size", "10001"],
        ["cleanup-sessions", "private-value"],
        ["seed-catalog", "--products", "private-value"],
        ["seed-catalog", "--products", "0"],
        ["seed-catalog", "--products", "100001"],
    ],
)
def test_container_rejects_arguments_before_reading_credentials_without_echoing_input(
    arguments: list[str], monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def unexpected_database_url() -> str:
        pytest.fail("Invalid arguments must not read credentials or execute a command")

    monkeypatch.setattr("app.management.container.database_url", unexpected_database_url)
    with pytest.raises(SystemExit) as failure:
        main(arguments)

    assert failure.value.code == 2
    output = capsys.readouterr()
    assert "private-value" not in output.out + output.err
    assert "Invalid command arguments" in output.err


@pytest.mark.parametrize("operation", ["create-admin", "cleanup-sessions", "seed-catalog"])
def test_maintenance_help_does_not_require_database_credentials(
    operation: str, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def unexpected_database_url() -> str:
        pytest.fail("Help must not read database credentials")

    monkeypatch.setattr("app.management.container.database_url", unexpected_database_url)
    with pytest.raises(SystemExit) as result:
        main([operation, "--help"])

    assert result.value.code == 0
    assert "usage:" in capsys.readouterr().out


def test_container_forwards_validated_catalog_size(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in ("POSTGRES_USER", "POSTGRES_PASSWORD", "POSTGRES_DB"):
        monkeypatch.setenv(name, "midori")
    captured: list[str] = []
    monkeypatch.setattr(
        "app.management.container.os.execv", lambda path, arguments: captured.extend(arguments)
    )
    main(["seed-catalog", "--products", "10000"])
    assert captured == [sys.executable, "-m", "app.management.seed_catalog", "--products", "10000"]
