"""Account and session invariants are enforced by the migrated PostgreSQL schema."""

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import delete, inspect, select, text
from sqlalchemy.exc import DBAPIError, IntegrityError

from app.core.passwords import hash_password, verify_password
from app.core.session_tokens import generate_session_token, hash_session_token
from app.db.session import Database
from app.models import User, UserRole, UserSession

pytestmark = pytest.mark.postgres


@pytest.fixture(scope="module")
def password_hash() -> str:
    return hash_password("test-password-123")


def add_user(database: Database, password_hash: str) -> User:
    with database.sessions.begin() as session:
        user = User(name="Анна", email="anna@example.com", password_hash=password_hash)
        session.add(user)
    return user


def test_account_roundtrip_preserves_hashes_roles_and_utc_dates(
    migrated_database: Database, password_hash: str
) -> None:
    user = add_user(migrated_database, password_hash)
    with migrated_database.sessions() as session:
        saved = session.get(User, user.id)
        assert saved is not None
        assert saved.name == "Анна"
        assert saved.email == "anna@example.com"
        assert saved.role is UserRole.CUSTOMER
        assert not saved.is_blocked
        assert saved.password_hash == password_hash
        assert verify_password("test-password-123", saved.password_hash)
        assert saved.created_at.utcoffset() == timedelta(0)
        assert saved.updated_at == saved.created_at
        assert "test-password-123" not in repr(saved)

    with migrated_database.sessions.begin() as session:
        changed = session.get(User, user.id)
        assert changed is not None
        changed.name = "Анна Орлова"
        changed.role = UserRole.STAFF
        changed.is_blocked = True
    with migrated_database.sessions() as session:
        saved = session.get(User, user.id)
        assert saved is not None
        assert saved.role is UserRole.STAFF
        assert saved.is_blocked
        assert saved.updated_at > saved.created_at


def test_defaults_also_apply_to_direct_sql(migrated_database: Database, password_hash: str) -> None:
    with migrated_database.engine.begin() as connection:
        row = (
            connection.execute(
                text(
                    "INSERT INTO users (name, email, password_hash) VALUES (:name, :email, :hash) "
                    "RETURNING id, role, is_blocked, created_at, updated_at"
                ),
                {"name": "Анна", "email": "anna@example.com", "hash": password_hash},
            )
            .mappings()
            .one()
        )
        assert row["id"] > 0
        assert row["role"] == "CUSTOMER"
        assert row["is_blocked"] is False
        assert row["created_at"] == row["updated_at"]


@pytest.mark.parametrize(
    "changes",
    [
        {"name": ""},
        {"name": " "},
        {"name": "   "},
        {"name": "x" * 101},
        {"email": ""},
        {"email": "Anna@example.com"},
        {"email": " anna@example.com "},
        {"email": "a" * 255},
        {"password_hash": "raw-password-123"},
        {"password_hash": "$argon2id$raw-password-123"},
        {"role": "ANONYMOUS"},
    ],
)
def test_database_rejects_invalid_account_updates(
    changes: dict[str, str], migrated_database: Database, password_hash: str
) -> None:
    user = add_user(migrated_database, password_hash)
    # Column names come only from these test cases, never from request input.
    column, value = next(iter(changes.items()))
    assert column in {"name", "email", "password_hash", "role"}
    with pytest.raises(DBAPIError) as error, migrated_database.engine.begin() as connection:
        connection.execute(
            text(f'UPDATE users SET "{column}" = :value WHERE id = :id'),
            {"value": value, "id": user.id},
        )
    assert getattr(error.value.orig, "sqlstate", None) in {"23514", "22001"}
    with migrated_database.sessions() as session:
        saved = session.get(User, user.id)
        assert saved is not None
        assert saved.password_hash == password_hash
        assert saved.email == "anna@example.com"
        assert saved.role is UserRole.CUSTOMER


def test_email_is_unique(migrated_database: Database, password_hash: str) -> None:
    add_user(migrated_database, password_hash)
    with pytest.raises(IntegrityError), migrated_database.sessions.begin() as session:
        session.add(User(name="Другая Анна", email="anna@example.com", password_hash=password_hash))


def test_sessions_roundtrip_lookup_expiry_and_independent_revocation(
    migrated_database: Database, password_hash: str
) -> None:
    user = add_user(migrated_database, password_hash)
    raw_token = generate_session_token()
    first_hash = hash_session_token(raw_token)
    second_hash = hash_session_token(generate_session_token())
    expiry = datetime.now(UTC) + timedelta(days=1)
    with migrated_database.sessions.begin() as session:
        session.add_all(
            [
                UserSession(user_id=user.id, token_hash=first_hash, expires_at=expiry),
                UserSession(user_id=user.id, token_hash=second_hash, expires_at=expiry),
            ]
        )
    with migrated_database.sessions() as session:
        saved = session.scalar(select(UserSession).where(UserSession.token_hash == first_hash))
        assert saved is not None
        assert saved.user.id == user.id
        assert saved.expires_at == expiry
        assert saved.created_at.utcoffset() == timedelta(0)
        assert saved.token_hash == first_hash
        assert raw_token not in repr(saved)
        assert len(saved.user.sessions) == 2

    with migrated_database.sessions.begin() as session:
        session.execute(delete(UserSession).where(UserSession.token_hash == first_hash))
    with migrated_database.sessions() as session:
        assert session.scalars(select(UserSession.token_hash)).all() == [second_hash]
        assert session.get(User, user.id) is not None


@pytest.mark.parametrize("token_hash", ["raw-token", "a" * 43, "a" * 63, "g" * 64, "A" * 64])
def test_database_rejects_raw_and_invalid_session_tokens(
    token_hash: str, migrated_database: Database, password_hash: str
) -> None:
    user = add_user(migrated_database, password_hash)
    with pytest.raises(IntegrityError), migrated_database.sessions.begin() as session:
        session.add(
            UserSession(
                user_id=user.id,
                token_hash=token_hash,
                expires_at=datetime.now(UTC) + timedelta(days=1),
            )
        )


def test_session_hash_is_unique(migrated_database: Database, password_hash: str) -> None:
    user = add_user(migrated_database, password_hash)
    digest = hash_session_token(generate_session_token())
    expiry = datetime.now(UTC) + timedelta(days=1)
    with migrated_database.sessions.begin() as session:
        session.add(UserSession(user_id=user.id, token_hash=digest, expires_at=expiry))
    with pytest.raises(IntegrityError), migrated_database.sessions.begin() as session:
        session.add(UserSession(user_id=user.id, token_hash=digest, expires_at=expiry))


def test_expired_sessions_remain_representable_for_cleanup(
    migrated_database: Database, password_hash: str
) -> None:
    user = add_user(migrated_database, password_hash)
    now = datetime.now(UTC)
    with migrated_database.sessions.begin() as session:
        session.add(
            UserSession(
                user_id=user.id,
                token_hash=hash_session_token(generate_session_token()),
                created_at=now - timedelta(days=2),
                expires_at=now - timedelta(days=1),
            )
        )
    with migrated_database.sessions() as session:
        expired = session.scalar(select(UserSession).where(UserSession.expires_at <= now))
        assert expired is not None
        assert expired.user_id == user.id


def test_sessions_cannot_belong_to_an_unknown_user(migrated_database: Database) -> None:
    with pytest.raises(IntegrityError), migrated_database.sessions.begin() as session:
        session.add(
            UserSession(
                user_id=123,
                token_hash=hash_session_token(generate_session_token()),
                expires_at=datetime.now(UTC) + timedelta(days=1),
            )
        )


@pytest.mark.parametrize("offset", [timedelta(0), -timedelta(seconds=1)])
def test_expiry_must_follow_creation(
    offset: timedelta, migrated_database: Database, password_hash: str
) -> None:
    user = add_user(migrated_database, password_hash)
    created = datetime.now(UTC)
    with pytest.raises(IntegrityError), migrated_database.sessions.begin() as session:
        session.add(
            UserSession(
                user_id=user.id,
                token_hash=hash_session_token(generate_session_token()),
                created_at=created,
                expires_at=created + offset,
            )
        )


def test_deleting_an_account_removes_its_sessions_in_postgres(
    migrated_database: Database, password_hash: str
) -> None:
    user = add_user(migrated_database, password_hash)
    with migrated_database.sessions.begin() as session:
        session.add(
            UserSession(
                user_id=user.id,
                token_hash=hash_session_token(generate_session_token()),
                expires_at=datetime.now(UTC) + timedelta(days=1),
            )
        )
    # Core delete proves that the foreign key itself cascades, without ORM assistance.
    with migrated_database.engine.begin() as connection:
        connection.execute(delete(User).where(User.id == user.id))
    with migrated_database.sessions() as session:
        assert session.scalars(select(UserSession)).all() == []


def test_lookup_and_cleanup_indexes_and_hash_only_columns(migrated_database: Database) -> None:
    inspector = inspect(migrated_database.engine)
    assert {tuple(index["column_names"]) for index in inspector.get_indexes("user_sessions")} >= {
        ("user_id",),
        ("expires_at",),
        ("token_hash",),
    }
    assert {column["name"] for column in inspector.get_columns("user_sessions")} == {
        "id",
        "user_id",
        "token_hash",
        "created_at",
        "expires_at",
    }
    assert "password" not in {column["name"] for column in inspector.get_columns("users")}
