"""Expired-session maintenance preserves active accounts and bounded transactions."""

import argparse
import os
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from pathlib import Path
from threading import Barrier

import pytest
from sqlalchemy import event, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.passwords import hash_password
from app.db.session import Database
from app.management import cleanup_sessions
from app.models import LoginRateLimit, User, UserSession
from app.services import session_cleanup
from app.services.session_cleanup import MAX_BATCH_SIZE, cleanup_expired_sessions


@pytest.fixture(scope="module")
def password_hash() -> str:
    return hash_password("cleanup-test-password")


@pytest.fixture
def account(migrated_database: Database, password_hash: str) -> User:
    with migrated_database.sessions.begin() as session:
        user = User(name="Анна", email="cleanup@example.com", password_hash=password_hash)
        session.add(user)
    return user


def add_sessions(database: Database, account: User, expiries: list[datetime]) -> list[int]:
    with database.sessions.begin() as session:
        rows = [
            UserSession(
                user_id=account.id,
                token_hash=f"{number:064x}",
                created_at=expiry - timedelta(days=1),
                expires_at=expiry,
            )
            for number, expiry in enumerate(expiries, start=1)
        ]
        session.add_all(rows)
        session.flush()
        return [row.id for row in rows]


def session_ids(database: Database) -> set[int]:
    with database.sessions() as session:
        return set(session.scalars(select(UserSession.id)))


@pytest.mark.postgres
def test_cleanup_uses_one_inclusive_cutoff_and_preserves_other_data(
    migrated_database: Database, account: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    cutoff = datetime.now(UTC)
    ids = add_sessions(
        migrated_database,
        account,
        [cutoff - timedelta(seconds=1), cutoff, cutoff + timedelta(microseconds=1)],
    )
    calls: list[Session] = []

    def clock(session: Session) -> datetime:
        calls.append(session)
        return cutoff

    monkeypatch.setattr(session_cleanup, "_database_time", clock)
    with migrated_database.sessions.begin() as session:
        session.add(LoginRateLimit(key_hash="a" * 64, attempts=1, expires_at=cutoff))
    with migrated_database.sessions() as session:
        assert cleanup_expired_sessions(session, batch_size=1) == 2
        assert len(calls) == 1
        assert session.get(User, account.id) is not None
        assert session.get(LoginRateLimit, "a" * 64) is not None
    assert session_ids(migrated_database) == {ids[2]}


@pytest.mark.postgres
@pytest.mark.parametrize("active", [False, True])
def test_cleanup_is_idempotent_when_no_expired_sessions_exist(
    migrated_database: Database, account: User, active: bool
) -> None:
    expected = (
        set(add_sessions(migrated_database, account, [datetime.now(UTC) + timedelta(days=1)]))
        if active
        else set()
    )
    with migrated_database.sessions() as session:
        assert cleanup_expired_sessions(session) == 0
        assert cleanup_expired_sessions(session) == 0
    assert session_ids(migrated_database) == expected


@pytest.mark.postgres
def test_cleanup_commits_each_bounded_batch(migrated_database: Database, account: User) -> None:
    now = datetime.now(UTC)
    ids = add_sessions(
        migrated_database, account, [now - timedelta(seconds=1)] * 7 + [now + timedelta(days=1)]
    )
    changes: list[int] = []
    previous = set(ids)

    def before_commit(session: Session) -> None:
        nonlocal previous
        remaining = set(session.scalars(select(UserSession.id)))
        changes.append(len(previous - remaining))
        previous = remaining

    with migrated_database.sessions() as session:
        event.listen(session, "before_commit", before_commit)
        assert cleanup_expired_sessions(session, batch_size=2) == 7
    assert changes == [2, 2, 2, 1, 0]
    assert session_ids(migrated_database) == {ids[-1]}


@pytest.mark.postgres
@pytest.mark.parametrize("failing_commit", [1, 2])
def test_failed_batch_rolls_back_without_reverting_completed_batches(
    migrated_database: Database,
    account: User,
    monkeypatch: pytest.MonkeyPatch,
    failing_commit: int,
) -> None:
    ids = add_sessions(migrated_database, account, [datetime.now(UTC) - timedelta(seconds=1)] * 5)
    with migrated_database.sessions() as session:
        original_commit = session.commit
        calls = 0

        def commit() -> None:
            nonlocal calls
            calls += 1
            if calls == failing_commit:
                raise SQLAlchemyError("private-database-failure")
            original_commit()

        monkeypatch.setattr(session, "commit", commit)
        with pytest.raises(SQLAlchemyError):
            cleanup_expired_sessions(session, batch_size=2)
        assert not session.in_transaction()
        # The same session can be used after the failed transaction was rolled back.
        assert set(session.scalars(select(UserSession.id))) == set(ids[2 * (failing_commit - 1) :])
    assert session_ids(migrated_database) == set(ids[2 * (failing_commit - 1) :])


@pytest.mark.postgres
def test_cleanup_skips_busy_expired_rows_and_removes_them_on_a_later_run(
    migrated_database: Database, account: User
) -> None:
    expired = datetime.now(UTC) - timedelta(seconds=1)
    ids = add_sessions(migrated_database, account, [expired, expired])

    def cleanup() -> int:
        with migrated_database.sessions() as session:
            return cleanup_expired_sessions(session, batch_size=1)

    # The locking transaction exits before executor shutdown even if an assertion fails.
    with (
        ThreadPoolExecutor(max_workers=1) as executor,
        migrated_database.sessions.begin() as locking,
    ):
        locking.execute(select(UserSession.id).where(UserSession.id == ids[0]).with_for_update())
        future = executor.submit(cleanup)
        assert future.result(timeout=10) == 1
        assert session_ids(migrated_database) == {ids[0]}
    assert cleanup() == 1
    assert session_ids(migrated_database) == set()


@pytest.mark.postgres
def test_concurrent_cleanup_runs_count_each_deleted_session_once(
    migrated_database: Database, account: User
) -> None:
    add_sessions(migrated_database, account, [datetime.now(UTC) - timedelta(seconds=1)] * 12)
    barrier = Barrier(2)

    def cleanup() -> int:
        with migrated_database.sessions() as session:
            barrier.wait(timeout=10)
            return cleanup_expired_sessions(session, batch_size=2)

    with ThreadPoolExecutor(max_workers=2) as executor:
        futures = [executor.submit(cleanup) for _ in range(2)]
        assert sum(future.result(timeout=10) for future in futures) == 12
    assert session_ids(migrated_database) == set()


@pytest.mark.parametrize("size", [0, -1, MAX_BATCH_SIZE + 1, True])
def test_service_rejects_invalid_batch_sizes_before_querying(size: int) -> None:
    with Session() as session, pytest.raises(ValueError, match="batch_size"):
        cleanup_expired_sessions(session, batch_size=size)
    assert not session.in_transaction()


@pytest.mark.parametrize("value", ["0", "-1", str(MAX_BATCH_SIZE + 1), "private-secret", "1.5"])
def test_batch_parser_does_not_include_invalid_values_in_its_error(value: str) -> None:
    with pytest.raises(argparse.ArgumentTypeError) as caught:
        cleanup_sessions.parse_batch_size(value)
    assert value not in str(caught.value) or value in {"0", "-1", str(MAX_BATCH_SIZE + 1)}


@pytest.mark.parametrize("value", ["1", "1000", str(MAX_BATCH_SIZE)])
def test_batch_parser_accepts_supported_sizes(value: str) -> None:
    assert cleanup_sessions.parse_batch_size(value) == int(value)


@pytest.mark.parametrize(
    "arguments", [["--password", "private-secret"], ["--batch-size", "private-secret"]]
)
def test_cli_rejects_private_unknown_or_invalid_arguments(
    arguments: list[str], capsys: pytest.CaptureFixture[str]
) -> None:
    with pytest.raises(SystemExit) as caught:
        cleanup_sessions.main(arguments)
    assert caught.value.code == 2
    output = capsys.readouterr()
    assert "private-secret" not in output.out + output.err
    assert "Traceback" not in output.err


def test_cli_help_works_without_configuration(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.delenv("DATABASE_URL")
    with pytest.raises(SystemExit) as caught:
        cleanup_sessions.main(["--help"])
    assert caught.value.code == 0
    assert "--batch-size" in capsys.readouterr().out


@pytest.mark.parametrize("variable", ["DATABASE_URL", "CORS_ORIGINS", "CSRF_SECRET_KEY"])
def test_invalid_cleanup_configuration_exits_without_disclosure(variable: str) -> None:
    environment = os.environ.copy()
    environment[variable] = "private-secret"
    result = subprocess.run(
        [sys.executable, "-m", "app.management.cleanup_sessions"],
        cwd=Path(__file__).resolve().parents[1],
        env=environment,
        capture_output=True,
        text=True,
        timeout=10,
        check=False,
    )
    assert result.returncode == 1
    assert "Invalid cleanup configuration" in result.stderr
    assert "private-secret" not in result.stdout + result.stderr
    assert "Traceback" not in result.stderr


@pytest.mark.postgres
@pytest.mark.parametrize("failure", [False, True])
def test_cli_reports_only_successful_counts_and_always_disposes_database(
    migrated_database: Database,
    account: User,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    failure: bool,
) -> None:
    add_sessions(migrated_database, account, [datetime.now(UTC) - timedelta(seconds=1)] * 3)
    disposed: list[Database] = []
    original_dispose = Database.dispose

    def dispose(database: Database) -> None:
        disposed.append(database)
        original_dispose(database)

    monkeypatch.setattr(Database, "from_settings", lambda settings: migrated_database)
    monkeypatch.setattr(Database, "dispose", dispose)
    if failure:

        def fail_cleanup(session: Session, *, batch_size: int) -> int:
            raise SQLAlchemyError("private-database-failure")

        monkeypatch.setattr(cleanup_sessions, "cleanup_expired_sessions", fail_cleanup)
    assert cleanup_sessions.main(["--batch-size", "2"]) == (1 if failure else 0)
    output = capsys.readouterr()
    assert "private-" not in output.out + output.err
    assert "Traceback" not in output.err
    if failure:
        assert "Session cleanup failed" in output.err
        assert "Expired sessions removed" not in output.out
    else:
        assert "Expired sessions removed: 3." in output.out
        assert output.err == ""
    assert disposed == [migrated_database]


def test_cli_database_creation_failure_does_not_expose_exception_details(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def fail_database(*args: object) -> Database:
        raise SQLAlchemyError("private-database-failure")

    monkeypatch.setattr(Database, "from_settings", fail_database)
    assert cleanup_sessions.main([]) == 1
    output = capsys.readouterr()
    assert "Session cleanup failed" in output.err
    assert "private-" not in output.out + output.err


def test_cli_interrupt_disposes_database_without_traceback(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    disposed: list[Database] = []
    database = Database.from_settings(get_settings())

    def interrupt(session: Session, *, batch_size: int) -> int:
        raise KeyboardInterrupt

    def dispose(database: Database) -> None:
        disposed.append(database)
        database.engine.dispose()

    monkeypatch.setattr(Database, "from_settings", lambda settings: database)
    monkeypatch.setattr(Database, "dispose", dispose)
    monkeypatch.setattr(cleanup_sessions, "cleanup_expired_sessions", interrupt)
    assert cleanup_sessions.main([]) == 130
    assert disposed == [database]
    assert "interrupted" in capsys.readouterr().err
