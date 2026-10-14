"""Environment bootstrap creates one administrator and preserves existing accounts."""

from collections.abc import Iterator
from pathlib import Path

import pytest
from pydantic import SecretStr, ValidationError
from sqlalchemy import func, select

from app.core.config import Settings
from app.core.errors import ApiError
from app.core.passwords import hash_password, verify_password
from app.db.session import Database
from app.management import bootstrap_admin
from app.management.bootstrap_admin import AdminSettings, initialize_admin
from app.models import User, UserRole

PASSWORD = "Bootstrap-test-password-123!"


@pytest.fixture(autouse=True)
def isolated_admin_settings(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    for name in ("ADMIN_NAME", "ADMIN_EMAIL", "ADMIN_PASSWORD"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setitem(AdminSettings.model_config, "env_file", None)
    yield


def account(**overrides: str) -> AdminSettings:
    values = {"name": "Администратор", "email": " ADMIN@EXAMPLE.COM ", "password": PASSWORD}
    values.update(overrides)
    return AdminSettings(
        name=values["name"], email=values["email"], password=SecretStr(values["password"])
    )


@pytest.mark.postgres
def test_creates_normalized_admin_and_keeps_password_on_restart(
    migrated_database: Database,
) -> None:
    with migrated_database.sessions() as session:
        assert initialize_admin(session, account())
        saved = session.scalar(select(User))
        assert saved is not None
        assert saved.email == "admin@example.com"
        assert saved.role is UserRole.ADMIN
        assert verify_password(PASSWORD, saved.password_hash)
        original_hash = saved.password_hash
        assert not initialize_admin(session, account(email="other@example.com", password="tiny"))
        session.expire_all()
        assert saved.password_hash == original_hash
        assert session.scalar(select(func.count()).select_from(User)) == 1


@pytest.mark.postgres
def test_unconfigured_bootstrap_leaves_database_empty(migrated_database: Database) -> None:
    with migrated_database.sessions() as session:
        assert not initialize_admin(session, AdminSettings())
        assert session.scalar(select(func.count()).select_from(User)) == 0


@pytest.mark.postgres
@pytest.mark.parametrize("missing", ["email", "password"])
def test_partial_configuration_fails_without_creating_account(
    migrated_database: Database, missing: str
) -> None:
    with migrated_database.sessions() as session:
        with pytest.raises(ValueError, match="Set both"):
            initialize_admin(session, account(**{missing: ""}))
        assert session.scalar(select(func.count()).select_from(User)) == 0


@pytest.mark.postgres
@pytest.mark.parametrize("invalid", [{"email": "invalid"}, {"password": "tiny"}, {"name": "x"}])
def test_invalid_credentials_are_rejected(
    migrated_database: Database, invalid: dict[str, str]
) -> None:
    with migrated_database.sessions() as session:
        with pytest.raises(ValidationError):
            initialize_admin(session, account(**invalid))
        assert session.scalar(select(func.count()).select_from(User)) == 0


@pytest.mark.postgres
def test_existing_customer_is_never_promoted(migrated_database: Database) -> None:
    original_hash = hash_password("Existing-customer-password")
    with migrated_database.sessions.begin() as session:
        session.add(User(name="Покупатель", email="admin@example.com", password_hash=original_hash))
    with migrated_database.sessions() as session:
        with pytest.raises(ApiError) as caught:
            initialize_admin(session, account())
        assert caught.value.code == "EMAIL_ALREADY_USED"
        saved = session.scalar(select(User))
        assert saved is not None
        assert (saved.role, saved.password_hash) == (UserRole.CUSTOMER, original_hash)


@pytest.mark.postgres
def test_blocked_admin_is_not_replaced_or_unblocked(migrated_database: Database) -> None:
    with migrated_database.sessions() as session:
        initialize_admin(session, account())
        saved = session.scalar(select(User))
        assert saved is not None
        saved.is_blocked = True
        session.commit()
        assert not initialize_admin(session, account())
        session.expire_all()
        assert saved.is_blocked


@pytest.mark.postgres
def test_simultaneous_creation_is_treated_as_already_initialized(
    migrated_database: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    def another_process(*args: object, **kwargs: object) -> None:
        raise ApiError(409, "ADMIN_ALREADY_EXISTS", "Already initialized")

    monkeypatch.setattr(bootstrap_admin, "create_first_admin", another_process)
    with migrated_database.sessions() as session:
        assert not initialize_admin(session, account())


@pytest.mark.postgres
@pytest.mark.parametrize("password, expected", [(PASSWORD, 0), ("tiny", 1)])
def test_command_reads_environment_and_never_prints_credentials(
    database_settings: Settings,
    migrated_database: Database,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    password: str,
    expected: int,
) -> None:
    monkeypatch.setattr(bootstrap_admin, "get_settings", lambda: database_settings)
    monkeypatch.setenv("ADMIN_EMAIL", "admin@example.com")
    monkeypatch.setenv("ADMIN_PASSWORD", password)
    assert bootstrap_admin.main([]) == expected
    output = capsys.readouterr()
    assert password not in output.out + output.err
    assert "admin@example.com" not in output.out + output.err
    assert "Traceback" not in output.err


def test_password_is_hidden_in_settings_representation() -> None:
    settings = account()
    assert isinstance(settings.password, SecretStr)
    assert PASSWORD not in repr(settings)


def test_reads_utf8_name_and_credentials_from_local_env(tmp_path: Path) -> None:
    env_file = tmp_path / ".env"
    env_file.write_text(
        "ADMIN_NAME=Главный администратор Мидори\n"
        "ADMIN_EMAIL=local@example.com\n"
        "ADMIN_PASSWORD='File-local-password-123!'\n",
        encoding="utf-8",
    )
    settings = AdminSettings(_env_file=env_file)
    assert settings.name == "Главный администратор Мидори"
    assert settings.email == "local@example.com"
    assert settings.password.get_secret_value() == "File-local-password-123!"
