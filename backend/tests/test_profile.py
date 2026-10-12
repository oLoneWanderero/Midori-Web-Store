"""Profile ownership, atomic updates and session races on real PostgreSQL."""

import logging
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from threading import Barrier, Event

import pytest
from fastapi.testclient import TestClient
from httpx2 import Response
from sqlalchemy import delete, event, select, update
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.errors import ApiError
from app.core.logging import JsonFormatter
from app.core.passwords import hash_password, verify_password
from app.core.session_tokens import generate_session_token, hash_session_token
from app.db.session import Database
from app.main import create_app
from app.models import User, UserRole, UserSession
from app.services import auth, profile

pytestmark = pytest.mark.postgres
PATH = "/api/v1/me"
PASSWORD = "test-password-123"
EMAIL = "anna@example.com"


@pytest.fixture(scope="module")
def password_hash() -> str:
    return hash_password(PASSWORD)


@pytest.fixture
def account(migrated_database: Database, password_hash: str) -> User:
    with migrated_database.sessions.begin() as session:
        user = User(name="Анна", email=EMAIL, password_hash=password_hash)
        session.add(user)
    return user


@pytest.fixture
def token(migrated_database: Database, account: User) -> str:
    token = generate_session_token()
    now = datetime.now(UTC)
    with migrated_database.sessions.begin() as session:
        session.add(
            UserSession(
                user_id=account.id,
                token_hash=hash_session_token(token),
                created_at=now,
                expires_at=now + timedelta(hours=24),
            )
        )
    return token


@pytest.fixture
def client(migrated_database: Database, token: str) -> Iterator[TestClient]:
    settings = Settings(
        database_url=migrated_database.engine.url.render_as_string(hide_password=False)
    )
    with TestClient(create_app(settings), raise_server_exceptions=False) as browser:
        browser.cookies.set("midori_session", token)
        assert browser.get("/api/v1/auth/csrf").status_code == 204
        yield browser


def headers(client: TestClient) -> dict[str, str]:
    return {"Origin": "http://testserver", "X-CSRF-Token": client.cookies["csrf_token"]}


def assert_error(response: Response, status: int, code: str) -> None:
    assert response.status_code == status
    assert response.json()["error"]["code"] == code
    assert response.json()["request_id"] == response.headers["X-Request-ID"]
    assert response.headers["Cache-Control"] == "no-store"
    assert "Set-Cookie" not in response.headers


@pytest.mark.parametrize("role", list(UserRole))
def test_every_authenticated_role_can_read_and_edit_its_own_profile(
    client: TestClient, account: User, migrated_database: Database, role: UserRole
) -> None:
    with migrated_database.sessions.begin() as session:
        session.execute(update(User).where(User.id == account.id).values(role=role))
    identity = {"id": account.id, "name": "Анна", "email": EMAIL, "role": role.value}
    response = client.get(PATH)
    assert response.status_code == 200 and response.json() == identity
    assert response.headers["Cache-Control"] == "no-store"
    assert "Cookie" in {value.strip() for value in response.headers["Vary"].split(",")}
    assert "Set-Cookie" not in response.headers
    response = client.patch(PATH, headers=headers(client), json={"name": "  Новое имя  "})
    assert response.status_code == 200 and response.json() == {**identity, "name": "Новое имя"}
    assert response.headers["Cache-Control"] == "no-store"
    assert "Cookie" in response.headers["Vary"]
    assert "Set-Cookie" not in response.headers


@pytest.mark.parametrize(
    ("payload", "name", "email"),
    [
        ({"name": "  Новое имя  "}, "Новое имя", EMAIL),
        ({"email": " NEW@EXAMPLE.COM "}, "Анна", "new@example.com"),
        (
            {"name": "Новое имя", "email": "ANNA@ПРИМЕР.РФ"},
            "Новое имя",
            "anna@xn--e1afmkfd.xn--p1ai",
        ),
    ],
)
def test_partial_changes_persist_without_changing_credentials_or_session(
    client: TestClient,
    account: User,
    token: str,
    migrated_database: Database,
    payload: dict[str, str],
    name: str,
    email: str,
) -> None:
    original_cookies = dict(client.cookies)
    with migrated_database.sessions() as session:
        original_session = session.scalar(select(UserSession))
        assert original_session is not None
        expiry = original_session.expires_at
    response = client.patch(PATH, headers=headers(client), json=payload)
    expected = {"id": account.id, "name": name, "email": email, "role": "CUSTOMER"}
    assert response.status_code == 200 and response.json() == expected
    assert client.get(PATH).json() == client.get("/api/v1/auth/me").json() == expected
    assert dict(client.cookies) == original_cookies
    with migrated_database.sessions() as session:
        saved = session.get(User, account.id)
        record = session.scalar(select(UserSession))
        assert saved is not None and record is not None
        assert saved.password_hash == account.password_hash
        assert not saved.is_blocked and saved.created_at == account.created_at
        assert record.token_hash == hash_session_token(token) and record.expires_at == expiry
        assert saved.updated_at >= account.updated_at


def test_normalized_own_email_does_not_conflict(client: TestClient) -> None:
    response = client.patch(PATH, headers=headers(client), json={"email": " ANNA@EXAMPLE.COM "})
    assert response.status_code == 200 and response.json()["email"] == EMAIL


@pytest.mark.parametrize("blocked", [False, True])
def test_occupied_email_rolls_back_both_fields_without_disclosing_the_other_profile(
    client: TestClient, migrated_database: Database, password_hash: str, blocked: bool
) -> None:
    with migrated_database.sessions.begin() as session:
        session.add(
            User(
                name="private-name",
                email="private-email@example.com",
                password_hash=password_hash,
                role=UserRole.ADMIN,
                is_blocked=blocked,
            )
        )
    before = client.get(PATH).json()
    response = client.patch(
        PATH,
        headers=headers(client),
        json={"name": "Другое имя", "email": " PRIVATE-EMAIL@EXAMPLE.COM "},
    )
    assert_error(response, 409, "EMAIL_ALREADY_USED")
    assert response.json()["error"]["details"] == {"fields": {"email": "ALREADY_REGISTERED"}}
    assert "private-" not in response.text and "ADMIN" not in response.text
    assert client.get(PATH).json() == before
    with migrated_database.sessions() as session:
        other = session.scalar(select(User).where(User.email == "private-email@example.com"))
        assert other is not None and other.name == "private-name"
        assert other.role is UserRole.ADMIN and other.is_blocked == blocked


def test_guest_cannot_probe_email_availability(client: TestClient) -> None:
    client.cookies.clear()
    assert client.get("/api/v1/auth/csrf").status_code == 204
    responses = [
        client.patch(PATH, headers=headers(client), json={"email": email})
        for email in (EMAIL, "unused@example.com")
    ]
    for response in responses:
        assert_error(response, 401, "AUTH_REQUIRED")
    assert responses[0].json()["error"] == responses[1].json()["error"]
    assert_error(client.get(PATH), 401, "AUTH_REQUIRED")


@pytest.mark.parametrize(
    ("state", "status", "code"),
    [
        ("expired", 401, "SESSION_EXPIRED"),
        ("revoked", 401, "AUTH_REQUIRED"),
        ("blocked", 403, "ACCOUNT_BLOCKED"),
    ],
)
def test_unusable_session_cannot_read_or_change_profile(
    client: TestClient,
    account: User,
    migrated_database: Database,
    state: str,
    status: int,
    code: str,
) -> None:
    with migrated_database.sessions.begin() as session:
        if state == "expired":
            now = datetime.now(UTC)
            session.execute(
                update(UserSession).values(created_at=now - timedelta(days=2), expires_at=now)
            )
        elif state == "revoked":
            session.execute(delete(UserSession))
        else:
            session.execute(update(User).where(User.id == account.id).values(is_blocked=True))
    assert_error(client.get(PATH), status, code)
    assert_error(
        client.patch(PATH, headers=headers(client), json={"name": "Другое имя"}), status, code
    )
    with migrated_database.sessions() as session:
        saved = session.get(User, account.id)
        assert saved is not None and saved.name == "Анна" and saved.email == EMAIL


def test_mass_assignment_and_invalid_updates_do_not_change_data(client: TestClient) -> None:
    before = client.get(PATH).json()
    for payload in (
        {},
        {"name": None},
        {"email": "private-email"},
        {"name": "Другое имя", "id": 999},
        {"name": "Другое имя", "role": "ADMIN"},
        {"name": "Другое имя", "password": "private-password"},
    ):
        response = client.patch(PATH, headers=headers(client), json=payload)
        assert_error(response, 422, "VALIDATION_ERROR")
        assert "private-" not in response.text
        assert client.get(PATH).json() == before


def test_profile_mutations_require_csrf_and_allowed_source(client: TestClient) -> None:
    before = client.get(PATH).json()
    for source in (
        {},
        {"Origin": "http://testserver"},
        {"X-CSRF-Token": client.cookies["csrf_token"]},
        {"Origin": "https://untrusted.example", "X-CSRF-Token": client.cookies["csrf_token"]},
        {"Origin": "http://testserver", "X-CSRF-Token": "invalid"},
    ):
        assert_error(
            client.patch(PATH, headers=source, json={"name": "Другое имя"}), 403, "CSRF_INVALID"
        )
    assert client.get(PATH).json() == before


def test_commit_failure_rolls_back_and_never_confirms_a_profile_change(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    before = client.get(PATH).json()
    cookies = dict(client.cookies)

    def fail_commit(session: Session) -> None:
        raise SQLAlchemyError("private-database-error")

    with monkeypatch.context() as patch:
        patch.setattr(Session, "commit", fail_commit)
        response = client.patch(
            PATH, headers=headers(client), json={"name": "Другое имя", "email": "new@example.com"}
        )
    assert_error(response, 500, "INTERNAL_ERROR")
    assert "private-" not in response.text
    assert client.get(PATH).json() == before and dict(client.cookies) == cookies


def test_profile_logs_omit_personal_fields_and_session_tokens(
    client: TestClient, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.INFO)
    response = client.patch(
        PATH, headers=headers(client), json={"name": "private-name", "email": "private@example.com"}
    )
    assert response.status_code == 200
    assert client.get(PATH).status_code == 200
    logs = "\n".join(JsonFormatter().format(record) for record in caplog.records)
    assert "private-" not in logs and "private@example.com" not in logs
    assert all(token not in logs for token in client.cookies.values())


def test_simultaneous_email_claims_have_one_winner_and_no_partial_update(
    migrated_database: Database, account: User, token: str, password_hash: str
) -> None:
    with migrated_database.sessions.begin() as session:
        other = User(name="Другой", email="other@example.com", password_hash=password_hash)
        session.add(other)
    other_token = generate_session_token()
    now = datetime.now(UTC)
    with migrated_database.sessions.begin() as session:
        session.add(
            UserSession(
                user_id=other.id,
                token_hash=hash_session_token(other_token),
                created_at=now,
                expires_at=now + timedelta(hours=24),
            )
        )
    barrier = Barrier(2)

    def claim(credential: str) -> str:
        with migrated_database.sessions() as session:
            barrier.wait(timeout=5)
            try:
                profile.update_profile(
                    session, credential, name="Победитель", email="shared@example.com"
                )
            except ApiError as error:
                assert error.status_code == 409 and error.code == "EMAIL_ALREADY_USED"
                return "conflict"
            return "updated"

    with ThreadPoolExecutor(max_workers=2) as executor:
        futures = [executor.submit(claim, credential) for credential in (token, other_token)]
        assert sorted(future.result(timeout=10) for future in futures) == ["conflict", "updated"]
    with migrated_database.sessions() as session:
        users = list(session.scalars(select(User).order_by(User.id)))
        winner = [user for user in users if user.email == "shared@example.com"]
        loser = [user for user in users if user.email != "shared@example.com"]
        assert len(winner) == len(loser) == 1 and winner[0].name == "Победитель"
        assert (loser[0].name, loser[0].email) in [("Анна", EMAIL), ("Другой", "other@example.com")]


def test_login_rechecks_email_after_waiting_for_a_profile_update(
    migrated_database: Database, account: User, token: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    reached_lock = Event()
    verify = verify_password

    def notify(password: str, digest: str) -> bool:
        valid = verify(password, digest)
        reached_lock.set()
        return valid

    monkeypatch.setattr(auth, "verify_password", notify)

    def sign_in() -> str:
        with migrated_database.sessions() as session:
            return auth.login(
                session, email=EMAIL, password=PASSWORD, expire_hours=24, previous_token=None
            ).token

    with ThreadPoolExecutor(max_workers=1) as executor, migrated_database.sessions() as updating:
        assert auth.current_user(updating, token, lock=True).id == account.id
        future = executor.submit(sign_in)
        assert reached_lock.wait(timeout=5)
        profile.update_profile(updating, token, name=None, email="new@example.com")
        with pytest.raises(ApiError) as caught:
            future.result(timeout=10)
        assert caught.value.code == "INVALID_CREDENTIALS"


def test_profile_update_rechecks_a_session_revoked_while_waiting_for_the_account_lock(
    migrated_database: Database, account: User, token: str
) -> None:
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

    def edit() -> User:
        with migrated_database.sessions() as session:
            return profile.update_profile(session, token, name="Другое имя", email=None)

    with ThreadPoolExecutor(max_workers=1) as executor, migrated_database.sessions() as revoking:
        assert auth.current_user(revoking, token, lock=True).id == account.id
        event.listen(migrated_database.engine, "before_cursor_execute", before_lock)
        try:
            future = executor.submit(edit)
            assert reached_lock.wait(timeout=5)
            auth.logout_all(revoking, token)
            with pytest.raises(ApiError) as caught:
                future.result(timeout=10)
            assert caught.value.code == "AUTH_REQUIRED"
        finally:
            event.remove(migrated_database.engine, "before_cursor_execute", before_lock)
    with migrated_database.sessions() as session:
        saved = session.get(User, account.id)
        assert saved is not None and saved.name == "Анна"
