"""Administrator bootstrapping is interactive, atomic and cannot promote accounts."""

import os
import subprocess
import sys
import warnings
from concurrent.futures import ThreadPoolExecutor
from getpass import GetPassWarning
from pathlib import Path
from threading import Barrier
from unittest.mock import MagicMock

import pytest
from sqlalchemy import func, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.errors import ApiError
from app.core.passwords import hash_password, verify_password
from app.db.session import Database
from app.management import create_admin
from app.models import User, UserRole, UserSession
from app.schemas.auth import RegisterRequest
from app.services import admin_bootstrap, auth

PASSWORD = "private-test-password-123"
EMAIL = "admin@example.com"


@pytest.fixture(scope="module")
def password_hash() -> str:
    return hash_password(PASSWORD)


@pytest.mark.postgres
def test_first_admin_is_normalized_hashed_and_can_sign_in(migrated_database: Database) -> None:
    with migrated_database.sessions() as session:
        user = admin_bootstrap.create_first_admin(
            session, name="  Администратор  ", email=" ADMIN@EXAMPLE.COM ", password=PASSWORD
        )
        assert (user.name, user.email, user.role, user.is_blocked) == (
            "Администратор",
            EMAIL,
            UserRole.ADMIN,
            False,
        )
        assert user.password_hash.startswith("$argon2id$")
        assert verify_password(PASSWORD, user.password_hash)
        assert PASSWORD not in user.password_hash
        assert session.scalar(select(func.count()).select_from(User)) == 1
        assert session.scalar(select(func.count()).select_from(UserSession)) == 0
        token = auth.login(
            session, email=EMAIL, password=PASSWORD, expire_hours=24, previous_token=None
        ).token
        assert auth.current_user(session, token).role is UserRole.ADMIN


@pytest.mark.postgres
@pytest.mark.parametrize("role", list(UserRole))
def test_existing_email_is_never_promoted_or_overwritten(
    migrated_database: Database, password_hash: str, role: UserRole
) -> None:
    with migrated_database.sessions.begin() as session:
        user = User(name="Исходное имя", email=EMAIL, password_hash=password_hash, role=role)
        session.add(user)
    with migrated_database.sessions() as session:
        with pytest.raises(ApiError) as caught:
            admin_bootstrap.create_first_admin(
                session, name="Новое имя", email=" ADMIN@example.com ", password=PASSWORD + "new"
            )
        assert caught.value.status_code == 409
        assert caught.value.code == (
            "ADMIN_ALREADY_EXISTS" if role is UserRole.ADMIN else "EMAIL_ALREADY_USED"
        )
        assert not session.in_transaction()
        saved = session.get(User, user.id)
        assert saved is not None
        assert (saved.name, saved.email, saved.role, saved.password_hash) == (
            "Исходное имя",
            EMAIL,
            role,
            password_hash,
        )
        assert session.scalar(select(func.count()).select_from(User)) == 1
        assert session.scalar(select(func.count()).select_from(UserSession)) == 0


@pytest.mark.postgres
@pytest.mark.parametrize("blocked", [False, True])
def test_existing_admin_even_blocked_prevents_another_one(
    migrated_database: Database, password_hash: str, blocked: bool
) -> None:
    with migrated_database.sessions.begin() as session:
        session.add(
            User(
                name="Первый администратор",
                email=EMAIL,
                password_hash=password_hash,
                role=UserRole.ADMIN,
                is_blocked=blocked,
            )
        )
    with migrated_database.sessions() as session:
        with pytest.raises(ApiError) as caught:
            admin_bootstrap.create_first_admin(
                session, name="Другой", email="second@example.com", password=PASSWORD
            )
        assert caught.value.code == "ADMIN_ALREADY_EXISTS"
        assert session.scalar(select(func.count()).select_from(User)) == 1


@pytest.mark.postgres
def test_hashing_happens_before_the_database_lock(
    migrated_database: Database, monkeypatch: pytest.MonkeyPatch, password_hash: str
) -> None:
    with migrated_database.sessions() as session:

        def hash_before_transaction(password: str) -> str:
            assert password == PASSWORD
            assert not session.in_transaction()
            return password_hash

        monkeypatch.setattr(admin_bootstrap, "hash_password", hash_before_transaction)
        admin_bootstrap.create_first_admin(session, name="Админ", email=EMAIL, password=PASSWORD)


@pytest.mark.postgres
def test_concurrent_bootstraps_create_exactly_one_admin(migrated_database: Database) -> None:
    barrier = Barrier(2)

    def attempt(index: int) -> str:
        with migrated_database.sessions() as session:
            barrier.wait(timeout=5)
            try:
                admin_bootstrap.create_first_admin(
                    session,
                    name="Администратор",
                    email=f"admin{index}@example.com",
                    password=PASSWORD,
                )
                return "created"
            except ApiError as error:
                return error.code

    with ThreadPoolExecutor(max_workers=2) as executor:
        results = list(executor.map(attempt, range(2)))
    assert sorted(results) == ["ADMIN_ALREADY_EXISTS", "created"]
    with migrated_database.sessions() as session:
        assert session.scalar(select(func.count()).select_from(User)) == 1
        assert session.scalar(select(func.count()).select_from(UserSession)) == 0


@pytest.mark.postgres
def test_failed_commit_rolls_back_the_new_account_and_releases_lock(
    migrated_database: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    def fail_commit() -> None:
        raise SQLAlchemyError("private-database-error")

    with migrated_database.sessions() as session:
        original_commit = session.commit
        monkeypatch.setattr(session, "commit", fail_commit)
        with pytest.raises(SQLAlchemyError):
            admin_bootstrap.create_first_admin(
                session, name="Администратор", email=EMAIL, password=PASSWORD
            )
        assert not session.in_transaction()
        assert session.scalar(select(func.count()).select_from(User)) == 0
        monkeypatch.setattr(session, "commit", original_commit)
        admin_bootstrap.create_first_admin(
            session, name="Администратор", email=EMAIL, password=PASSWORD
        )


def run_command(
    *arguments: str, environment: dict[str, str] | None = None
) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, "-m", "app.management.create_admin", *arguments],
        cwd=Path(__file__).resolve().parents[1],
        env=environment,
        capture_output=True,
        text=True,
        timeout=10,
        check=False,
    )


def test_help_does_not_read_account_or_connect_to_database() -> None:
    result = run_command("--help")
    assert result.returncode == 0
    assert "Interactively create the first administrator" in result.stdout
    assert "--password" not in result.stdout


@pytest.mark.parametrize("argument", ["--password", "--email", "--name", "private-value"])
def test_unknown_arguments_never_echo_the_supplied_value(argument: str) -> None:
    result = run_command(argument, "private-value")
    assert result.returncode == 2
    assert "private-value" not in result.stdout + result.stderr
    assert "Traceback" not in result.stdout + result.stderr


@pytest.mark.parametrize("field", ["DATABASE_URL", "CORS_ORIGINS", "CSRF_SECRET_KEY"])
def test_invalid_configuration_is_safe_and_does_not_prompt(field: str) -> None:
    environment = os.environ.copy()
    environment[field] = "private-invalid-setting"
    result = run_command(environment=environment)
    assert result.returncode == 1
    assert "Invalid administrator command configuration" in result.stderr
    assert "private-invalid-setting" not in result.stdout + result.stderr
    assert "Name:" not in result.stdout
    assert "Traceback" not in result.stderr


@pytest.fixture
def cli_database(monkeypatch: pytest.MonkeyPatch) -> MagicMock:
    database = MagicMock(spec=Database)
    database.sessions = MagicMock()
    database.sessions.return_value.__enter__.return_value = MagicMock(spec=Session)
    monkeypatch.setattr(Database, "from_settings", lambda settings: database)
    monkeypatch.setattr(create_admin, "dictConfig", lambda config: None)
    return database


def prepare_input(
    monkeypatch: pytest.MonkeyPatch,
    *,
    name: str = "  Администратор  ",
    email: str = " ADMIN@EXAMPLE.COM ",
    password: str = PASSWORD,
    confirmation: str | None = None,
) -> None:
    public_fields = iter([name, email])
    passwords = iter([password, password if confirmation is None else confirmation])
    monkeypatch.setattr("builtins.input", lambda prompt: next(public_fields))
    monkeypatch.setattr(create_admin, "getpass", lambda prompt: next(passwords))


def test_cli_success_uses_hidden_input_and_disposes_database_without_creating_session(
    monkeypatch: pytest.MonkeyPatch, cli_database: MagicMock, capsys: pytest.CaptureFixture[str]
) -> None:
    prepare_input(monkeypatch)
    monkeypatch.setenv("ADMIN_PASSWORD", "ignored-environment-password")
    calls: list[tuple[str, str, str]] = []

    def capture(session: Session, *, name: str, email: str, password: str) -> None:
        calls.append((name, email, password))

    monkeypatch.setattr(create_admin, "create_first_admin", capture)
    assert create_admin.main([]) == 0
    assert calls == [("Администратор", EMAIL, PASSWORD)]
    cli_database.dispose.assert_called_once_with()
    output = capsys.readouterr()
    assert "Administrator created" in output.out
    assert PASSWORD not in output.out + output.err
    assert EMAIL not in output.out + output.err
    assert "ignored-environment-password" not in output.out + output.err


@pytest.mark.parametrize(
    ("name", "email", "password", "expected"),
    [
        ("x", EMAIL, PASSWORD, "name"),
        ("Админ", "private-invalid-email", PASSWORD, "email"),
        ("Админ", EMAIL, "tiny", "password"),
    ],
)
def test_cli_validation_names_only_the_invalid_field(
    monkeypatch: pytest.MonkeyPatch,
    cli_database: MagicMock,
    capsys: pytest.CaptureFixture[str],
    name: str,
    email: str,
    password: str,
    expected: str,
) -> None:
    prepare_input(monkeypatch, name=name, email=email, password=password)
    assert create_admin.main([]) == 1
    output = capsys.readouterr()
    assert output.err == f"Invalid account fields: {expected}.\n"
    assert email not in output.err and password not in output.err
    cli_database.sessions.assert_not_called()
    cli_database.dispose.assert_not_called()


def test_cli_password_mismatch_never_connects(
    monkeypatch: pytest.MonkeyPatch, cli_database: MagicMock, capsys: pytest.CaptureFixture[str]
) -> None:
    prepare_input(monkeypatch, confirmation="private-different-password")
    assert create_admin.main([]) == 1
    output = capsys.readouterr()
    assert "confirmation does not match" in output.err
    assert PASSWORD not in output.err
    cli_database.sessions.assert_not_called()


@pytest.mark.parametrize("error_type", [EOFError, KeyboardInterrupt, OSError])
def test_unavailable_interactive_input_fails_without_traceback(
    monkeypatch: pytest.MonkeyPatch,
    cli_database: MagicMock,
    capsys: pytest.CaptureFixture[str],
    error_type: type[BaseException],
) -> None:
    def fail(prompt: str) -> str:
        raise error_type("private-input-error")

    monkeypatch.setattr("builtins.input", fail)
    assert create_admin.main([]) == 1
    output = capsys.readouterr()
    assert "private-input-error" not in output.err
    assert "Traceback" not in output.err
    cli_database.sessions.assert_not_called()


def test_getpass_warning_stops_before_echo_fallback(
    monkeypatch: pytest.MonkeyPatch, cli_database: MagicMock, capsys: pytest.CaptureFixture[str]
) -> None:
    prepare_input(monkeypatch)

    def cannot_hide(prompt: str) -> str:
        warnings.warn("private-getpass-error", GetPassWarning, stacklevel=2)
        pytest.fail("getpass fallback must never execute")

    monkeypatch.setattr(create_admin, "getpass", cannot_hide)
    assert create_admin.main([]) == 1
    output = capsys.readouterr()
    assert "Cannot hide password input" in output.err
    assert "private-getpass-error" not in output.err
    cli_database.sessions.assert_not_called()


@pytest.mark.parametrize("code", ["ADMIN_ALREADY_EXISTS", "EMAIL_ALREADY_USED", "UNKNOWN"])
def test_expected_service_errors_dispose_database_without_echoing_fields(
    monkeypatch: pytest.MonkeyPatch,
    cli_database: MagicMock,
    capsys: pytest.CaptureFixture[str],
    code: str,
) -> None:
    prepare_input(monkeypatch)

    def fail(session: Session, *, name: str, email: str, password: str) -> None:
        raise ApiError(409, code, "private-public-message", details={"private-field": PASSWORD})

    monkeypatch.setattr(create_admin, "create_first_admin", fail)
    assert create_admin.main([]) == 1
    output = capsys.readouterr()
    assert "private-public-message" not in output.out + output.err
    assert PASSWORD not in output.out + output.err
    assert EMAIL not in output.out + output.err
    cli_database.dispose.assert_called_once_with()


@pytest.mark.parametrize("stage", ["engine", "service", "interrupt"])
def test_database_failures_are_safe_and_every_created_engine_is_disposed(
    monkeypatch: pytest.MonkeyPatch,
    cli_database: MagicMock,
    capsys: pytest.CaptureFixture[str],
    caplog: pytest.LogCaptureFixture,
    stage: str,
) -> None:
    prepare_input(monkeypatch)

    if stage == "engine":

        def fail_engine(settings: Settings) -> Database:
            raise SQLAlchemyError("private-database-password")

        monkeypatch.setattr(Database, "from_settings", fail_engine)
    else:

        def fail_service(session: Session, *, name: str, email: str, password: str) -> None:
            if stage == "interrupt":
                raise KeyboardInterrupt("private-database-password")
            raise SQLAlchemyError("private-database-password")

        monkeypatch.setattr(create_admin, "create_first_admin", fail_service)
    assert create_admin.main([]) == 1
    output = capsys.readouterr()
    assert "private-database-password" not in output.out + output.err + caplog.text
    assert "Traceback" not in output.out + output.err
    if stage == "engine":
        cli_database.dispose.assert_not_called()
    else:
        cli_database.dispose.assert_called_once_with()


def test_invalid_service_input_does_not_start_a_transaction() -> None:
    session = MagicMock(spec=Session)
    with pytest.raises(ValueError):
        admin_bootstrap.create_first_admin(session, name="x", email=EMAIL, password=PASSWORD)
    session.execute.assert_not_called()
    session.rollback.assert_called_once_with()


def test_password_is_not_trimmed_by_registration_schema() -> None:
    account = RegisterRequest(name="Админ", email=EMAIL, password="  valid-password  ")
    assert account.password.get_secret_value() == "  valid-password  "
