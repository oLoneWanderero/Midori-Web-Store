"""Run container commands using the Compose database credentials."""

import os
import sys
from pathlib import Path

from sqlalchemy import URL

from app.management.arguments import SafeArgumentParser
from app.management.cleanup_sessions import parse_batch_size
from app.management.seed_catalog import parse_product_count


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
    parser = SafeArgumentParser(description="Run a local container command")
    operations = parser.add_subparsers(dest="operation", required=True)
    for operation, description in (
        ("serve", "Start the API"),
        ("migrate", "Apply database migrations"),
        ("check", "Run local backend checks"),
        ("create-admin", "Create the first administrator interactively"),
        ("bootstrap-admin", "Initialize the first administrator from environment settings"),
    ):
        operations.add_parser(operation, help=description)
    cleanup = operations.add_parser("cleanup-sessions", help="Delete expired sessions")
    cleanup.add_argument(
        "--batch-size",
        type=parse_batch_size,
        help="Sessions per transaction (1..10000; default: 1000)",
    )
    seed = operations.add_parser("seed-catalog", help="Append local catalog fixtures")
    seed.add_argument("--products", type=parse_product_count, help="Dataset size (default: 60)")
    expiration = operations.add_parser("expire-orders", help="Run reservation expiration")
    expiration.add_argument("--once", action="store_true", help="Run one bounded pass")
    arguments = parser.parse_args(argv)
    operation = arguments.operation
    try:
        os.environ["DATABASE_URL"] = database_url()
    except ValueError:
        print("Set POSTGRES_USER, POSTGRES_PASSWORD and POSTGRES_DB.", file=sys.stderr)
        return 1

    commands = {
        "serve": ["-m", "app"],
        "migrate": ["-m", "app.management.migrate", "upgrade", "head"],
        "check": [str(Path(__file__).resolve().parents[2] / "scripts" / "check.py")],
        "create-admin": ["-m", "app.management.create_admin"],
        "bootstrap-admin": ["-m", "app.management.bootstrap_admin"],
        "cleanup-sessions": ["-m", "app.management.cleanup_sessions"],
        "seed-catalog": ["-m", "app.management.seed_catalog"],
        "expire-orders": ["-m", "app.management.expire_orders"],
    }
    if operation == "cleanup-sessions" and arguments.batch_size is not None:
        commands[operation].extend(["--batch-size", str(arguments.batch_size)])
    if operation == "seed-catalog" and arguments.products is not None:
        commands[operation].extend(["--products", str(arguments.products)])
    if operation == "check":
        os.environ["TEST_DATABASE_URL"] = os.environ["DATABASE_URL"]
    if operation == "expire-orders" and arguments.once:
        commands[operation].append("--once")
    os.execv(sys.executable, [sys.executable, *commands[operation]])


if __name__ == "__main__":
    raise SystemExit(main())
