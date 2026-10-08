"""Apply or revert migrations without exposing connection or SQL error details."""

import argparse
import logging
import sys
from logging.config import dictConfig
from pathlib import Path

from alembic import command
from alembic.config import Config
from pydantic import ValidationError
from pydantic_settings import SettingsError

from app.core.config import get_settings
from app.core.logging import build_logging_config

logger = logging.getLogger("midori.migrations")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Apply or revert the database schema")
    parser.add_argument("operation", choices=["upgrade", "downgrade", "current", "check"])
    parser.add_argument("revision", nargs="?")
    args = parser.parse_args(argv)
    if args.operation in {"upgrade", "downgrade"} and args.revision is None:
        parser.error("upgrade and downgrade require a revision")
    if args.operation in {"current", "check"} and args.revision is not None:
        parser.error("current and check do not accept a revision")

    try:
        settings = get_settings()
    except ValidationError, SettingsError:
        print("Invalid migration configuration. Check DATABASE_URL and settings.", file=sys.stderr)
        return 1

    dictConfig(build_logging_config(settings))
    config = Config(str(Path(__file__).resolve().parents[2] / "alembic.ini"))
    try:
        if args.operation == "upgrade":
            command.upgrade(config, args.revision)
        elif args.operation == "downgrade":
            command.downgrade(config, args.revision)
        elif args.operation == "current":
            command.current(config)
        else:
            command.check(config)
    except Exception as error:
        logger.error(
            "Migration failed",
            extra={"event": "migration_failed", "exception_type": type(error).__name__},
        )
        return 1

    logger.info("Migration completed", extra={"event": "migration_completed"})
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
