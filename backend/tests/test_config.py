from pathlib import Path

import pytest
from pydantic import ValidationError

from app.core.config import ENV_FILE, Settings, get_settings


def test_defaults() -> None:
    settings = Settings()
    assert settings.environment == "development"
    assert str(settings.host) == "127.0.0.1"
    assert settings.port == 8000
    assert settings.log_level == "INFO"
    assert settings.docs_enabled
    assert settings.login_account_limit == 5
    assert settings.login_ip_limit == 30
    assert settings.login_window_seconds == 900
    assert settings.max_upload_size == 5 * 1024 * 1024
    assert settings.max_upload_pixels == 16_000_000
    assert settings.upload_dir == ENV_FILE.parent / "uploads"


@pytest.mark.parametrize(
    "name,value",
    [
        ("MAX_UPLOAD_SIZE", "0"),
        ("MAX_UPLOAD_SIZE", str(20 * 1024 * 1024 + 1)),
        ("MAX_UPLOAD_PIXELS", "0"),
        ("MAX_UPLOAD_PIXELS", "32000001"),
    ],
)
def test_upload_limits_are_bounded(name: str, value: str, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(name, value)
    with pytest.raises(ValidationError):
        Settings()


def test_relative_upload_directory_does_not_depend_on_working_directory(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.chdir(tmp_path)
    assert Settings(upload_dir=Path("uploads")).upload_dir == ENV_FILE.parent / "uploads"


@pytest.mark.parametrize("environment", ["development", "test", "production"])
def test_environments(environment: str, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ENVIRONMENT", environment)
    assert Settings().docs_enabled is (environment != "production")


def test_environment_overrides_dotenv(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    env_file = tmp_path / ".env"
    env_file.write_text("ENVIRONMENT=development\nAPP_PORT=8001\nLOG_LEVEL=DEBUG\n")
    monkeypatch.setitem(Settings.model_config, "env_file", env_file)
    monkeypatch.setenv("APP_PORT", "8002")
    settings = Settings()
    assert settings.port == 8002
    assert settings.log_level == "DEBUG"


def test_env_file_path_does_not_depend_on_working_directory(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    expected_path = Path(__file__).resolve().parents[2] / ".env"
    monkeypatch.chdir(tmp_path)
    assert expected_path == ENV_FILE


def test_future_dotenv_settings_are_ignored(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    env_file = tmp_path / ".env"
    env_file.write_text("APP_PORT=8001\nSECRET_KEY=secret-value\nPOSTGRES_PASSWORD=password\n")
    monkeypatch.setitem(Settings.model_config, "env_file", env_file)
    settings = Settings()
    assert settings.port == 8001
    assert "secret-value" not in repr(settings)
    assert "password" not in settings.model_dump().values()
    assert "postgres_password" not in Settings.model_fields


@pytest.mark.parametrize(
    ("name", "value"),
    [
        ("ENVIRONMENT", "unknown"),
        ("APP_PORT", "0"),
        ("APP_PORT", "65536"),
        ("APP_PORT", "invalid-secret"),
        ("APP_HOST", "invalid-secret"),
        ("LOG_LEVEL", "invalid-secret"),
        ("LOGIN_ACCOUNT_LIMIT", "0"),
        ("LOGIN_ACCOUNT_LIMIT", "1001"),
        ("LOGIN_ACCOUNT_LIMIT", "invalid-secret"),
        ("LOGIN_IP_LIMIT", "0"),
        ("LOGIN_IP_LIMIT", "10001"),
        ("LOGIN_IP_LIMIT", "invalid-secret"),
        ("LOGIN_WINDOW_SECONDS", "0"),
        ("LOGIN_WINDOW_SECONDS", "86401"),
        ("LOGIN_WINDOW_SECONDS", "invalid-secret"),
    ],
)
def test_invalid_configuration_is_rejected_without_echoing_input(
    name: str, value: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv(name, value)
    with pytest.raises(ValidationError) as caught:
        Settings()
    assert "input_value" not in str(caught.value)
    assert "invalid-secret" not in str(caught.value)


def test_settings_are_cached_and_immutable(monkeypatch: pytest.MonkeyPatch) -> None:
    settings = get_settings()
    monkeypatch.setenv("APP_PORT", "8001")
    assert get_settings() is settings
    with pytest.raises(ValidationError, match="frozen"):
        settings.port = 8002  # type: ignore[misc]  # Verify runtime immutability as well.
