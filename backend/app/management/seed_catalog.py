"""Explicit local-only catalog seeding; no accounts or passwords are created."""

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
from app.services.catalog_seed import DEFAULT_PRODUCT_COUNT, MAX_PRODUCT_COUNT, seed_catalog


def parse_product_count(value: str) -> int:
    try:
        count = int(value)
    except ValueError:
        raise argparse.ArgumentTypeError("Product count must be an integer") from None
    if not 1 <= count <= MAX_PRODUCT_COUNT:
        raise argparse.ArgumentTypeError("Product count is outside the supported range")
    return count


def main(argv: list[str] | None = None) -> int:
    parser = SafeArgumentParser(description="Append reproducible local catalog data")
    parser.add_argument(
        "--products",
        type=parse_product_count,
        default=DEFAULT_PRODUCT_COUNT,
        metavar="COUNT",
        help=f"dataset size, 1..{MAX_PRODUCT_COUNT} (default: {DEFAULT_PRODUCT_COUNT})",
    )
    args = parser.parse_args(argv)
    try:
        settings = get_settings()
    except ValidationError, SettingsError:
        print("Invalid seed configuration. Check DATABASE_URL and settings.", file=sys.stderr)
        return 1
    if settings.environment == "production":
        print("Catalog seeding is disabled in production.", file=sys.stderr)
        return 1

    dictConfig(build_logging_config(settings))
    database: Database | None = None
    try:
        database = Database.from_settings(settings)
        with database.sessions() as session:
            result = seed_catalog(session, product_count=args.products)
    except SQLAlchemyError:
        print(
            "Catalog seeding failed; additions were rolled back. "
            "Check database access, migrations and demo slug/article conflicts.",
            file=sys.stderr,
        )
        return 1
    except KeyboardInterrupt:
        print("Catalog seeding interrupted; additions were rolled back.", file=sys.stderr)
        return 130
    finally:
        if database is not None:
            database.dispose()
    print(
        f"Catalog products created: {result.created}; existing products skipped: {result.skipped}."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
