"""Account blocking is atomic and serializes with login and profile changes."""

from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from threading import Event

import pytest
from sqlalchemy import event, select
from sqlalchemy.exc import SQLAlchemyError

from app.core.errors import ApiError
from app.core.passwords import hash_password
from app.core.session_tokens import generate_session_token, hash_session_token
from app.db.session import Database
from app.models import User, UserRole, UserSession
from app.services import auth, profile, users

pytestmark = pytest.mark.postgres
EMAIL = "anna@example.com"
PASSWORD = "test-password-123"


@pytest.fixture(scope="module")
def password_hash() -> str:
    return hash_password(PASSWORD)


@pytest.fixture
def account(migrated_database: Database, password_hash: str) -> User:
    with migrated_database.sessions.begin() as session:
        user = User(name="Анна", email=EMAIL, password_hash=password_hash)
        session.add(user)
    return user


def add_token(database: Database, user_id: int, *, expired: bool = False) -> str:
    token = generate_session_token()
    now = datetime.now(UTC)
    with database.sessions.begin() as session:
        session.add(
            UserSession(
                user_id=user_id,
                token_hash=hash_session_token(token),
                created_at=now - timedelta(days=2),
                expires_at=now - timedelta(days=1) if expired else now + timedelta(days=1),
            )
        )
    return token


def session_hashes(database: Database, user_id: int) -> set[str]:
    with database.sessions() as session:
        return set(
            session.scalars(select(UserSession.token_hash).where(UserSession.user_id == user_id))
        )


@contextmanager
def observing_user_lock(database: Database) -> Iterator[Event]:
    reached_lock = Event()

    def before_lock(
        connection: object,
        cursor: object,
        statement: str,
        parameters: object,
        context: object,
        executemany: bool,
    ) -> None:
        if "FROM users" in statement and "FOR UPDATE" in statement:
            reached_lock.set()

    event.listen(database.engine, "before_cursor_execute", before_lock)
    try:
        yield reached_lock
    finally:
        event.remove(database.engine, "before_cursor_execute", before_lock)


@pytest.mark.parametrize("role", list(UserRole))
def test_block_revokes_every_session_without_affecting_another_account(
    migrated_database: Database, account: User, password_hash: str, role: UserRole
) -> None:
    with migrated_database.sessions.begin() as session:
        saved = session.get(User, account.id)
        assert saved is not None
        saved.role = role
        other = User(name="Другой", email="other@example.com", password_hash=password_hash)
        session.add(other)
    tokens = [add_token(migrated_database, account.id) for _ in range(2)]
    tokens.append(add_token(migrated_database, account.id, expired=True))
    other_token = add_token(migrated_database, other.id)

    with migrated_database.sessions() as session:
        result = users.set_user_blocked(session, account.id, is_blocked=True)
        assert result.is_blocked and result.role is role
        assert (result.name, result.email, result.password_hash) == ("Анна", EMAIL, password_hash)
    assert session_hashes(migrated_database, account.id) == set()
    assert session_hashes(migrated_database, other.id) == {hash_session_token(other_token)}
    with migrated_database.sessions() as session:
        for token in tokens:
            with pytest.raises(ApiError) as caught:
                auth.current_user(session, token)
            assert caught.value.code == "AUTH_REQUIRED"
        assert auth.current_user(session, other_token).id == other.id
        with pytest.raises(ApiError) as caught:
            auth.login(
                session, email=EMAIL, password=PASSWORD, expire_hours=24, previous_token=None
            )
        assert caught.value.status_code == 403 and caught.value.code == "ACCOUNT_BLOCKED"


def test_unblocking_never_restores_tokens_and_repeating_it_keeps_a_fresh_login(
    migrated_database: Database, account: User
) -> None:
    old_token = add_token(migrated_database, account.id)
    with migrated_database.sessions() as session:
        users.set_user_blocked(session, account.id, is_blocked=True)
        assert not users.set_user_blocked(session, account.id, is_blocked=False).is_blocked
        new_token = auth.login(
            session, email=EMAIL, password=PASSWORD, expire_hours=24, previous_token=None
        ).token
        assert not users.set_user_blocked(session, account.id, is_blocked=False).is_blocked
        assert auth.current_user(session, new_token).id == account.id
        with pytest.raises(ApiError) as caught:
            auth.current_user(session, old_token)
        assert caught.value.code == "AUTH_REQUIRED"
    assert session_hashes(migrated_database, account.id) == {hash_session_token(new_token)}


def test_repeated_block_also_removes_any_remaining_sessions(
    migrated_database: Database, account: User
) -> None:
    with migrated_database.sessions() as session:
        users.set_user_blocked(session, account.id, is_blocked=True)
    add_token(migrated_database, account.id)
    with migrated_database.sessions() as session:
        assert users.set_user_blocked(session, account.id, is_blocked=True).is_blocked
    assert session_hashes(migrated_database, account.id) == set()


@pytest.mark.parametrize("is_blocked", [False, True])
def test_missing_account_returns_only_a_safe_not_found_error(
    migrated_database: Database, account: User, is_blocked: bool
) -> None:
    token = add_token(migrated_database, account.id)
    with migrated_database.sessions() as session:
        with pytest.raises(ApiError) as caught:
            users.set_user_blocked(session, account.id + 100, is_blocked=is_blocked)
        assert caught.value.status_code == 404 and caught.value.code == "NOT_FOUND"
        assert caught.value.message == "Запрашиваемый ресурс не найден."
        assert caught.value.details == {}
        assert not auth.current_user(session, token).is_blocked


@pytest.mark.parametrize("is_blocked", [False, True])
def test_failed_commit_rolls_back_both_flag_and_session_revocation(
    migrated_database: Database,
    account: User,
    monkeypatch: pytest.MonkeyPatch,
    is_blocked: bool,
) -> None:
    with migrated_database.sessions.begin() as session:
        saved = session.get(User, account.id)
        assert saved is not None
        saved.is_blocked = not is_blocked
    token = add_token(migrated_database, account.id)

    def fail() -> None:
        raise SQLAlchemyError("private-storage-error")

    with migrated_database.sessions() as session:
        monkeypatch.setattr(session, "commit", fail)
        with pytest.raises(SQLAlchemyError):
            users.set_user_blocked(session, account.id, is_blocked=is_blocked)
        saved = session.get(User, account.id)
        assert saved is not None and saved.is_blocked is not is_blocked
    assert session_hashes(migrated_database, account.id) == {hash_session_token(token)}


def test_login_waiting_for_a_block_cannot_create_a_session(
    migrated_database: Database, account: User
) -> None:
    def sign_in() -> str:
        with migrated_database.sessions() as session:
            return auth.login(
                session, email=EMAIL, password=PASSWORD, expire_hours=24, previous_token=None
            ).token

    with ThreadPoolExecutor(max_workers=1) as executor, migrated_database.sessions() as blocking:
        assert blocking.scalar(select(User.id).where(User.id == account.id).with_for_update())
        with observing_user_lock(migrated_database) as reached_lock:
            future = executor.submit(sign_in)
            assert reached_lock.wait(timeout=5)
            users.set_user_blocked(blocking, account.id, is_blocked=True)
            with pytest.raises(ApiError) as caught:
                future.result(timeout=10)
            assert caught.value.code == "ACCOUNT_BLOCKED"
    assert session_hashes(migrated_database, account.id) == set()


def test_block_waiting_for_a_login_revokes_the_new_session(
    migrated_database: Database, account: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    login_has_lock = Event()
    release_login = Event()

    def pause_after_lock() -> str:
        login_has_lock.set()
        assert release_login.wait(timeout=5)
        return generate_session_token()

    monkeypatch.setattr(auth, "generate_session_token", pause_after_lock)

    def sign_in() -> str:
        with migrated_database.sessions() as session:
            return auth.login(
                session, email=EMAIL, password=PASSWORD, expire_hours=24, previous_token=None
            ).token

    def block() -> User:
        with migrated_database.sessions() as session:
            return users.set_user_blocked(session, account.id, is_blocked=True)

    with ThreadPoolExecutor(max_workers=2) as executor:
        signing_in = executor.submit(sign_in)
        try:
            assert login_has_lock.wait(timeout=5)
            with observing_user_lock(migrated_database) as reached_lock:
                blocking = executor.submit(block)
                assert reached_lock.wait(timeout=5)
                release_login.set()
                token = signing_in.result(timeout=10)
                assert blocking.result(timeout=10).is_blocked
        finally:
            release_login.set()
    assert session_hashes(migrated_database, account.id) == set()
    with migrated_database.sessions() as session:
        with pytest.raises(ApiError) as caught:
            auth.current_user(session, token)
        assert caught.value.code == "AUTH_REQUIRED"


def test_profile_waiting_for_a_block_cannot_update_the_account(
    migrated_database: Database, account: User
) -> None:
    token = add_token(migrated_database, account.id)

    def edit() -> User:
        with migrated_database.sessions() as session:
            return profile.update_profile(
                session, token, name="Другое имя", email="new@example.com"
            )

    with ThreadPoolExecutor(max_workers=1) as executor, migrated_database.sessions() as blocking:
        assert auth.current_user(blocking, token, lock=True).id == account.id
        with observing_user_lock(migrated_database) as reached_lock:
            future = executor.submit(edit)
            assert reached_lock.wait(timeout=5)
            users.set_user_blocked(blocking, account.id, is_blocked=True)
            with pytest.raises(ApiError) as caught:
                future.result(timeout=10)
            assert caught.value.code == "AUTH_REQUIRED"
    with migrated_database.sessions() as session:
        saved = session.get(User, account.id)
        assert saved is not None and saved.is_blocked
        assert (saved.name, saved.email) == ("Анна", EMAIL)
