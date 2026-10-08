"""Run container commands using the Compose database credentials."""

import argparse
import os
import sys
from pathlib import Path

from sqlalchemy import URL


def database_url() -> str:
    values = {
        name: os.environ.get(name, "")
        for name in ("POSTGRES_USER", "POSTGRES_PASSWORD", "POSTGRES_DB")
    }
    if not all(values.values()):
        raise ValueError("Missing container database credentials")
    return URL.create(
        "postgresql+psycopg",
        username=values["POSTGRES_USER"],
        password=values["POSTGRES_PASSWORD"],
        host="postgres",
        port=5432,
        database=values["POSTGRES_DB"],
    ).render_as_string(hide_password=False)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Run a local container command")
    parser.add_argument("operation", choices=("serve", "migrate", "check"))
    operation = parser.parse_args(argv).operation
    try:
        os.environ["DATABASE_URL"] = database_url()
    except ValueError:
        print("Set POSTGRES_USER, POSTGRES_PASSWORD and POSTGRES_DB.", file=sys.stderr)
        return 1

    commands = {
        "serve": ["-m", "app"],
        "migrate": ["-m", "app.management.migrate", "upgrade", "head"],
        "check": [str(Path(__file__).resolve().parents[2] / "scripts" / "check.py")],
    }
    if operation == "check":
        os.environ["TEST_DATABASE_URL"] = os.environ["DATABASE_URL"]
    os.execv(sys.executable, [sys.executable, *commands[operation]])


if __name__ == "__main__":
    raise SystemExit(main())
