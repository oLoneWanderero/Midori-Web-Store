"""Migration failures must not expose configuration or database error details."""

import os
import subprocess
import sys
from pathlib import Path

import pytest


@pytest.mark.parametrize("database_url", ["private-secret", ""])
def test_invalid_configuration_exits_without_disclosure(database_url: str) -> None:
    environment = os.environ.copy()
    environment["DATABASE_URL"] = database_url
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
