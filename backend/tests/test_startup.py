from typing import Any

import pytest

from app.__main__ import main
from app.core.config import get_settings


def test_server_receives_validated_settings(monkeypatch: pytest.MonkeyPatch) -> None:
    arguments: dict[str, Any] = {}

    def capture_run(app: str, **kwargs: Any) -> None:
        arguments.update(kwargs)
        arguments["app"] = app

    monkeypatch.setenv("APP_PORT", "8001")
    monkeypatch.setenv("APP_HOST", "0.0.0.0")
    monkeypatch.setenv("FORWARDED_ALLOW_IPS", "*")
    monkeypatch.setattr("app.__main__.uvicorn.run", capture_run)
    assert main() == 0
    assert arguments["app"] == "app.main:create_app"
    assert arguments["factory"] is True
    assert arguments["host"] == "0.0.0.0"
    assert arguments["port"] == 8001
    assert arguments["access_log"] is False
    assert arguments["proxy_headers"] is False
    assert arguments["log_config"]["root"]["level"] == get_settings().log_level


def test_invalid_settings_prevent_server_start_and_do_not_leak_input(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def unexpected_run(*args: Any, **kwargs: Any) -> None:
        pytest.fail("Server must not start with invalid settings")

    monkeypatch.setenv("APP_PORT", "private-secret")
    monkeypatch.setattr("app.__main__.uvicorn.run", unexpected_run)
    assert main() == 1
    output = capsys.readouterr()
    assert "APP_PORT" in output.err
    assert "private-secret" not in output.err
    assert not output.out


@pytest.mark.parametrize("name", ["CORS_ORIGINS", "TRUSTED_HOSTS"])
def test_malformed_json_settings_prevent_start_without_disclosure(
    name: str,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    def unexpected_run(*args: Any, **kwargs: Any) -> None:
        pytest.fail("Server must not start with malformed JSON settings")

    monkeypatch.setenv(name, "private-secret")
    monkeypatch.setattr("app.__main__.uvicorn.run", unexpected_run)
    assert main() == 1
    output = capsys.readouterr()
    assert name in output.err
    assert "private-secret" not in output.err
    assert not output.out
