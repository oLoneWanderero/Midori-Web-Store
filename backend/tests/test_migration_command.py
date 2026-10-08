"""Migration failures must not expose configuration or database error details."""

import os
import subprocess
import sys
from pathlib import Path

import pytest


@pytest.mark.parametrize(
    ("name", "value"),
    [
        ("DATABASE_URL", "private-secret"),
        ("DATABASE_URL", ""),
        ("CORS_ORIGINS", "private-secret"),
        ("TRUSTED_HOSTS", "private-secret"),
    ],
)
def test_invalid_configuration_exits_without_disclosure(name: str, value: str) -> None:
    environment = os.environ.copy()
    environment[name] = value
    result = subprocess.run(
        [sys.executable, "-m", "app.management.migrate", "upgrade", "head"],
        cwd=Path(__file__).resolve().parents[1],
        env=environment,
        capture_output=True,
        text=True,
        timeout=10,
        check=False,
    )
    assert result.returncode == 1
    assert "Invalid migration configuration" in result.stderr
    assert "private-secret" not in result.stdout + result.stderr
    assert "Traceback" not in result.stderr
