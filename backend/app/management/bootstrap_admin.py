"""Initialize the first administrator from local environment settings."""

import sys

from pydantic import SecretStr, ValidationError
from pydantic_settings import BaseSettings, SettingsConfigDict, SettingsError
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import ENV_FILE, get_settings
from app.core.errors import ApiError
from app.db.session import Database
from app.management.arguments import SafeArgumentParser
from app.models import User, UserRole
from app.services.admin_bootstrap import create_first_admin


class AdminSettings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=ENV_FILE,
        env_file_encoding="utf-8",
        extra="ignore",
        hide_input_in_errors=True,
        env_prefix="ADMIN_",
    )
    name: str = "Администратор"
    email: str = ""
    password: SecretStr = SecretStr("")


def initialize_admin(session: Session, account: AdminSettings) -> bool:
    existing = session.scalar(select(User.id).where(User.role == UserRole.ADMIN).limit(1))
    # Release the read transaction before validating and hashing a new password.
    session.rollback()
    if existing is not None:
        return False
    password = account.password.get_secret_value()
    if not account.email.strip() and not password:
        return False
    if not account.email.strip() or not password:
        raise ValueError("Set both ADMIN_EMAIL and ADMIN_PASSWORD")
    try:
        create_first_admin(session, name=account.name, email=account.email, password=password)
    except ApiError as error:
        if error.code != "ADMIN_ALREADY_EXISTS":
            raise
        # Another startup process may have created the administrator meanwhile.
        return False
    return True


def main(argv: list[str] | None = None) -> int:
    SafeArgumentParser(description=__doc__).parse_args(argv)
    database: Database | None = None
    try:
        account = AdminSettings()
        database = Database.from_settings(get_settings())
        with database.sessions() as session:
            created = initialize_admin(session, account)
    except ValidationError, SettingsError, ValueError, ApiError:
        print(
            "Check ADMIN_EMAIL, ADMIN_PASSWORD and ADMIN_NAME. No account was changed.",
            file=sys.stderr,
        )
        return 1
    except Exception:
        print("Administrator initialization failed. Check database availability.", file=sys.stderr)
        return 1
    finally:
        if database is not None:
            database.dispose()
    print("Administrator created." if created else "Administrator initialization skipped.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
