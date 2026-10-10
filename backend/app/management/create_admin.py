"""Interactively bootstrap the first administrator without exposing credentials."""

import logging
import sys
import warnings
from getpass import GetPassWarning, getpass
from logging.config import dictConfig

from pydantic import ValidationError
from pydantic_settings import SettingsError

from app.core.config import get_settings
from app.core.errors import ApiError
from app.core.logging import build_logging_config
from app.db.session import Database
from app.management.arguments import SafeArgumentParser
from app.schemas.auth import RegisterRequest
from app.services.admin_bootstrap import create_first_admin

logger = logging.getLogger("midori.admin_bootstrap")


def read_account() -> RegisterRequest:
    name = input("Name: ")
    email = input("Email: ")
    with warnings.catch_warnings():
        # getpass must stop before its fallback can read an echoed password.
        warnings.simplefilter("error", GetPassWarning)
        password = getpass("Password: ")
        confirmation = getpass("Confirm password: ")
    if password != confirmation:
        raise ValueError("Password confirmation does not match.")
    return RegisterRequest(name=name, email=email, password=password)


def main(argv: list[str] | None = None) -> int:
    parser = SafeArgumentParser(description="Interactively create the first administrator")
    parser.parse_args(argv)
    try:
        return create_admin()
    except EOFError, KeyboardInterrupt:
        print("Administrator creation cancelled.", file=sys.stderr)
        return 1


def create_admin() -> int:
    try:
        settings = get_settings()
    except ValidationError, SettingsError:
        print("Invalid administrator command configuration. Check settings.", file=sys.stderr)
        return 1

    dictConfig(build_logging_config(settings))
    try:
        account = read_account()
    except GetPassWarning:
        print(
            "Cannot hide password input. Run this command in an interactive terminal.",
            file=sys.stderr,
        )
        return 1
    except OSError:
        print("Cannot read account fields securely. Use an interactive terminal.", file=sys.stderr)
        return 1
    except ValidationError as error:
        fields = sorted(
            {
                str(item["loc"][0])
                for item in error.errors(include_input=False)
                if item["loc"] and item["loc"][0] in RegisterRequest.model_fields
            }
        )
        print("Invalid account fields: " + ", ".join(fields) + ".", file=sys.stderr)
        return 1
    except ValueError:
        print("Password confirmation does not match.", file=sys.stderr)
        return 1

    database: Database | None = None
    try:
        database = Database.from_settings(settings)
        with database.sessions() as session:
            create_first_admin(
                session,
                name=account.name,
                email=account.email,
                password=account.password.get_secret_value(),
            )
    except ApiError as error:
        messages = {
            "ADMIN_ALREADY_EXISTS": "An administrator already exists. No account was changed.",
            "EMAIL_ALREADY_USED": "Email is already used. No account was changed.",
        }
        print(messages.get(error.code, "Administrator creation failed."), file=sys.stderr)
        return 1
    except Exception as error:
        logger.error(
            "Administrator creation failed",
            extra={"event": "admin_bootstrap_failed", "exception_type": type(error).__name__},
        )
        print(
            "Administrator creation failed. Check database availability and migrations.",
            file=sys.stderr,
        )
        return 1
    finally:
        if database is not None:
            database.dispose()

    logger.info("Administrator created", extra={"event": "admin_bootstrap_completed"})
    print("Administrator created. Sign in with the provided credentials.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
