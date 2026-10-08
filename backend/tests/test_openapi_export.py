"""The saved contract is deterministic and can be regenerated without deployment settings."""

import json
from pathlib import Path

import pytest

from app.core.config import Settings
from app.db.session import Database
from app.main import create_app
from app.management.export_openapi import OPENAPI_FILE, main, schema_json


def test_export_matches_application_and_committed_snapshot() -> None:
    exported = schema_json()
    assert json.loads(exported) == create_app(Settings()).openapi()
    assert OPENAPI_FILE.read_text(encoding="utf-8") == exported
    assert schema_json() == exported


def test_export_does_not_load_settings_or_start_database(monkeypatch: pytest.MonkeyPatch) -> None:
    def unexpected_call(*args: object, **kwargs: object) -> None:
        pytest.fail("Export must not load deployment settings or connect to PostgreSQL")

    monkeypatch.setattr(Settings, "__init__", unexpected_call)
    monkeypatch.setattr(Database, "from_settings", unexpected_call)
    monkeypatch.setenv("DATABASE_URL", "private-invalid-url")
    monkeypatch.setenv("CORS_ORIGINS", "invalid-json")
    monkeypatch.setenv("ENVIRONMENT", "invalid-environment")
    assert json.loads(schema_json())["info"]["title"] == "Midori API"
    assert "private-invalid-url" not in schema_json()


def test_output_can_be_exported_and_checked(tmp_path: Path) -> None:
    output = tmp_path / "nested" / "contract.json"
    assert main(["--output", str(output)]) == 0
    assert output.read_text(encoding="utf-8") == schema_json()
    before = output.stat().st_mtime_ns
    assert main(["--output", str(output), "--check"]) == 0
    assert output.stat().st_mtime_ns == before


@pytest.mark.parametrize("saved", [None, "{}\n"])
def test_check_rejects_missing_or_stale_files_without_changing_them(
    saved: str | None, tmp_path: Path
) -> None:
    output = tmp_path / "contract.json"
    if saved is not None:
        output.write_text(saved, encoding="utf-8")
    assert main(["--output", str(output), "--check"]) == 1
    if saved is not None:
        assert output.read_text(encoding="utf-8") == saved
    else:
        assert not output.exists()
