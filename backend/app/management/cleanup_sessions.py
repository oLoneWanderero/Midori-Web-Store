"""Delete expired sessions without exposing database configuration or SQL details."""

import argparse
import sys
from logging.config import dictConfig

from pydantic import ValidationError
from pydantic_settings import SettingsError
from sqlalchemy.exc import SQLAlchemyError

from app.core.config import get_settings
from app.core.logging import build_logging_config
from app.db.session import Database
from app.management.arguments import SafeArgumentParser
from app.services.session_cleanup import (
    DEFAULT_BATCH_SIZE,
    MAX_BATCH_SIZE,
    cleanup_expired_sessions,
)


def parse_batch_size(value: str) -> int:
    try:
        size = int(value)
    except ValueError:
        raise argparse.ArgumentTypeError("Batch size must be an integer") from None
    if not 1 <= size <= MAX_BATCH_SIZE:
        raise argparse.ArgumentTypeError(f"Batch size must be between 1 and {MAX_BATCH_SIZE}")
    return size


def main(argv: list[str] | None = None) -> int:
    parser = SafeArgumentParser(description="Remove expired browser sessions")
    parser.add_argument(
        "--batch-size",
        type=parse_batch_size,
        default=DEFAULT_BATCH_SIZE,
        metavar="COUNT",
        help=f"sessions per transaction, 1..{MAX_BATCH_SIZE} (default: {DEFAULT_BATCH_SIZE})",
    )
    args = parser.parse_args(argv)
    try:
        settings = get_settings()
    except ValidationError, SettingsError:
        print("Invalid cleanup configuration. Check DATABASE_URL and settings.", file=sys.stderr)
        return 1

    dictConfig(build_logging_config(settings))
    database: Database | None = None
    try:
        database = Database.from_settings(settings)
        with database.sessions() as session:
            removed = cleanup_expired_sessions(session, batch_size=args.batch_size)
    except SQLAlchemyError:
        print(
            "Session cleanup failed. Check database access and migrations; "
            "completed batches remain committed.",
            file=sys.stderr,
        )
        return 1
    except KeyboardInterrupt:
        print("Session cleanup interrupted; completed batches remain committed.", file=sys.stderr)
        return 130
    finally:
        if database is not None:
            database.dispose()

    print(f"Expired sessions removed: {removed}.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
