"""Login quota migrations preserve accounts and enforce their PostgreSQL schema."""

from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from migration_helpers import historical_tables, insert_historical_user
from psycopg.errors import CheckViolation
from sqlalchemy import inspect, select, text
from sqlalchemy.exc import IntegrityError

from app.core.passwords import hash_password
from app.core.session_tokens import generate_session_token, hash_session_token
from app.db.session import Database
from app.models import LoginRateLimit, UserRole, UserSession

pytestmark = pytest.mark.postgres
HEAD = "0003_login_rate_limits"
PREVIOUS = "0002_users_sessions"
KEY_HASH = "0123456789abcdef" * 4


def test_login_quota_upgrade_and_downgrade_preserve_existing_accounts_and_sessions(
    database: Database,
) -> None:
    config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    with database.engine.connect() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, PREVIOUS)

    now = datetime.now(UTC)
    with database.sessions.begin() as session:
        user_id = insert_historical_user(
            session,
            name="Анна",
            email="anna@example.com",
            password_hash=hash_password("test-password-123"),
            role=UserRole.ADMIN,
            is_blocked=True,
        )
        session.add(
            UserSession(
                user_id=user_id,
                token_hash=hash_session_token(generate_session_token()),
                created_at=now,
                expires_at=now + timedelta(days=1),
            )
        )
    with database.engine.connect() as connection:
        users_table = next(
            table for table in historical_tables(connection) if table.name == "users"
        )
        before_users = connection.execute(select(users_table)).all()
        before_sessions = connection.execute(select(UserSession.__table__)).all()
        assert "login_rate_limits" not in inspect(connection).get_table_names()

    with database.engine.connect() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, HEAD)
        assert connection.scalar(text("SELECT version_num FROM alembic_version")) == HEAD
        assert "login_rate_limits" in inspect(connection).get_table_names()
        assert connection.execute(select(users_table)).all() == before_users
        assert connection.execute(select(UserSession.__table__)).all() == before_sessions
    with database.sessions.begin() as session:
        session.add(LoginRateLimit(key_hash=KEY_HASH, attempts=1, expires_at=now))

    with database.engine.connect() as connection:
        config.attributes["connection"] = connection
        command.downgrade(config, PREVIOUS)
        assert connection.scalar(text("SELECT version_num FROM alembic_version")) == PREVIOUS
        assert set(inspect(connection).get_table_names()) == {
            "alembic_version",
            "users",
            "user_sessions",
        }
        assert connection.execute(select(users_table)).all() == before_users
        assert connection.execute(select(UserSession.__table__)).all() == before_sessions


@pytest.mark.parametrize(
    ("key_hash", "attempts", "constraint"),
    [
        ("", 1, "ck_login_rate_limits_key_hash"),
        ("a" * 63, 1, "ck_login_rate_limits_key_hash"),
        ("A" * 64, 1, "ck_login_rate_limits_key_hash"),
        ("g" * 64, 1, "ck_login_rate_limits_key_hash"),
        (KEY_HASH, 0, "ck_login_rate_limits_positive_attempts"),
        (KEY_HASH, -1, "ck_login_rate_limits_positive_attempts"),
    ],
)
def test_login_quota_constraints_reject_invalid_rows_in_postgresql(
    migrated_database: Database, key_hash: str, attempts: int, constraint: str
) -> None:
    with pytest.raises(IntegrityError) as caught, migrated_database.sessions.begin() as session:
        session.add(
            LoginRateLimit(key_hash=key_hash, attempts=attempts, expires_at=datetime.now(UTC))
        )
    assert isinstance(caught.value.orig, CheckViolation)
    assert caught.value.orig.diag.constraint_name == constraint
    with migrated_database.sessions() as session:
        assert list(session.scalars(select(LoginRateLimit))) == []


def test_expiry_index_supports_expired_quota_lookup_and_positive_attempts_are_valid(
    migrated_database: Database,
) -> None:
    now = datetime.now(UTC)
    with migrated_database.sessions.begin() as session:
        session.add_all(
            [
                LoginRateLimit(key_hash=KEY_HASH, attempts=1, expires_at=now - timedelta(days=1)),
                LoginRateLimit(key_hash="f" * 64, attempts=2, expires_at=now + timedelta(days=1)),
            ]
        )
    with migrated_database.engine.begin() as connection:
        indexes = inspect(connection).get_indexes("login_rate_limits")
        assert any(
            index["name"] == "ix_login_rate_limits_expires_at"
            and index["column_names"] == ["expires_at"]
            and not index["unique"]
            for index in indexes
        )
        # A tiny fixture otherwise makes a sequential scan cheaper. Execute the indexed plan.
        connection.execute(text("SET LOCAL enable_seqscan = off"))
        plan = "\n".join(
            connection.scalars(
                text(
                    "EXPLAIN (ANALYZE, FORMAT TEXT) SELECT key_hash FROM login_rate_limits "
                    "WHERE expires_at <= :now"
                ),
                {"now": now},
            )
        )
        assert "ix_login_rate_limits_expires_at" in plan
        assert connection.scalars(
            text("SELECT key_hash FROM login_rate_limits WHERE expires_at <= :now"),
            {"now": now},
        ).all() == [KEY_HASH]
