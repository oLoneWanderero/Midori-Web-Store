"""Cookie authentication acceptance tests on migrated PostgreSQL, including revocation races."""

import logging
import re
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from email.message import EmailMessage
from http.cookies import SimpleCookie
from threading import Barrier, Event

import pytest
from argon2 import PasswordHasher
from fastapi.testclient import TestClient
from httpx2 import Response
from sqlalchemy import func, select, update
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.csrf import valid_csrf_token, valid_guest_token
from app.core.errors import ApiError
from app.core.logging import JsonFormatter
from app.core.passwords import hash_password, password_needs_rehash, verify_password
from app.core.session_tokens import generate_session_token, hash_session_token
from app.db.session import Database
from app.main import create_app
from app.models import EmailAction, LoginRateLimit, User, UserRole, UserSession
from app.services import auth as service
from app.services import email_actions
from app.services.email_delivery import MailSender, get_mail_sender

pytestmark = pytest.mark.postgres
BASE = "/api/v1/auth"
EMAIL = "anna@example.com"
PASSWORD = " test-password-123 "
ORIGIN = "http://testserver"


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
def client(migrated_database: Database, mail_sender: MailSender) -> Iterator[TestClient]:
    settings = Settings(
        database_url=migrated_database.engine.url.render_as_string(hide_password=False)
    )
    app = create_app(settings)
    app.dependency_overrides[get_mail_sender] = lambda: mail_sender
    with TestClient(app, raise_server_exceptions=False) as client:
        yield client


def headers(client: TestClient) -> dict[str, str]:
    if "csrf_token" not in client.cookies:
        assert client.get(BASE + "/csrf").status_code == 204
    return {"Origin": ORIGIN, "X-CSRF-Token": client.cookies["csrf_token"]}


def login(client: TestClient, *, email: str = EMAIL, password: str = PASSWORD) -> Response:
    return client.post(
        BASE + "/login", headers=headers(client), json={"email": email, "password": password}
    )


def saved_sessions(database: Database) -> list[UserSession]:
    with database.sessions() as session:
        return list(session.scalars(select(UserSession).order_by(UserSession.id)))


def assert_error(response: Response, status: int, code: str) -> None:
    assert response.status_code == status
    assert response.json()["error"]["code"] == code
    assert response.json()["error"]["details"] == {}
    assert response.headers["Cache-Control"] == "no-store"
    assert response.json()["request_id"] == response.headers["X-Request-ID"]
    assert "Set-Cookie" not in response.headers


def test_registration_creates_only_a_customer_and_does_not_sign_in(
    client: TestClient, migrated_database: Database, mail_outbox: list[EmailMessage]
) -> None:
    response = client.post(
        BASE + "/register",
        headers=headers(client),
        json={
            "name": "  Анна  ",
            "email": " ANNA@EXAMPLE.COM ",
            "password": PASSWORD,
            "documents_accepted": True,
        },
    )
    assert response.status_code == 204 and response.content == b""
    assert "Set-Cookie" not in response.headers
    with migrated_database.sessions() as session:
        assert session.scalar(select(func.count()).select_from(User)) == 0
    token = re.search(r"#token=([A-Za-z0-9_-]{43})", str(mail_outbox[-1].get_content()))
    assert token is not None
    assert (
        client.post(
            BASE + "/email-verification/confirm", headers=headers(client), json={"token": token[1]}
        ).status_code
        == 204
    )
    with migrated_database.sessions() as session:
        user = session.scalar(select(User))
        assert user is not None
        assert user.name == "Анна" and user.email == EMAIL
        assert user.role is UserRole.CUSTOMER and not user.is_blocked
        assert user.password_hash != PASSWORD and verify_password(PASSWORD, user.password_hash)
        assert session.scalar(select(func.count()).select_from(UserSession)) == 0
    assert_error(client.get(BASE + "/me"), 401, "AUTH_REQUIRED")


def test_duplicate_registration_has_same_response_and_never_overwrites_account(
    client: TestClient, migrated_database: Database, mail_outbox: list[EmailMessage]
) -> None:
    payload = {"name": "Анна", "email": EMAIL, "password": PASSWORD, "documents_accepted": True}
    first = client.post(BASE + "/register", headers=headers(client), json=payload)
    token = re.search(r"#token=([A-Za-z0-9_-]{43})", str(mail_outbox[-1].get_content()))
    assert token is not None
    assert (
        client.post(
            BASE + "/email-verification/confirm", headers=headers(client), json={"token": token[1]}
        ).status_code
        == 204
    )
    with migrated_database.sessions.begin() as session:
        session.execute(
            update(LoginRateLimit).values(expires_at=datetime.now(UTC) - timedelta(seconds=1))
        )
        user = session.scalar(select(User))
        assert user is not None
        old_hash, user_id = user.password_hash, user.id
        user.role = UserRole.ADMIN
        user.is_blocked = True
    second = client.post(
        BASE + "/register",
        headers=headers(client),
        json={
            "name": "Другое имя",
            "email": EMAIL.upper(),
            "password": "different-password",
            "documents_accepted": True,
        },
    )
    assert first.status_code == second.status_code == 204
    assert first.content == second.content == b""
    assert first.headers["Cache-Control"] == second.headers["Cache-Control"] == "no-store"
    with migrated_database.sessions() as session:
        user = session.get(User, user_id)
        assert user is not None
        assert user.name == "Анна" and user.password_hash == old_hash
        assert user.role is UserRole.ADMIN and user.is_blocked
        assert session.scalar(select(func.count()).select_from(User)) == 1


@pytest.mark.parametrize(
    "payload",
    [
        {},
        {"name": " ", "email": EMAIL, "password": PASSWORD, "documents_accepted": True},
        {
            "name": "Анна",
            "email": "private-email",
            "password": PASSWORD,
            "documents_accepted": True,
        },
        {"name": "Анна", "email": EMAIL, "password": "short", "documents_accepted": True},
        {
            "name": "Анна",
            "email": EMAIL,
            "password": PASSWORD,
            "documents_accepted": True,
            "role": "ADMIN",
        },
        {
            "name": "Анна",
            "email": EMAIL,
            "password": PASSWORD,
            "documents_accepted": True,
            "private-key": "private-value",
        },
        {"name": "Анна", "email": EMAIL, "password": PASSWORD},
        {"name": "Анна", "email": EMAIL, "password": PASSWORD, "documents_accepted": False},
        {"name": "Анна", "email": EMAIL, "password": PASSWORD, "documents_accepted": "true"},
        {"name": "Анна", "email": EMAIL, "password": PASSWORD, "documents_accepted": 1},
    ],
)
def test_bad_registration_is_safe_and_creates_nothing(
    client: TestClient,
    migrated_database: Database,
    mail_outbox: list[EmailMessage],
    payload: dict[str, object],
) -> None:
    response = client.post(BASE + "/register", headers=headers(client), json=payload)
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"
    assert "private-" not in response.text
    assert "Set-Cookie" not in response.headers
    assert not mail_outbox
    with migrated_database.sessions() as session:
        assert session.scalar(select(func.count()).select_from(EmailAction)) == 0
        assert session.scalar(select(func.count()).select_from(User)) == 0


def test_login_persists_only_hash_and_rotates_all_security_cookies_after_commit(
    client: TestClient, account: User, migrated_database: Database
) -> None:
    old_headers = headers(client)
    old_guest = client.cookies["midori_guest_session"]
    response = login(client, email=" ANNA@EXAMPLE.COM ")
    assert response.status_code == 200
    assert response.json() == {
        "cart": {"items": [], "total_quantity": 0, "total": "0.00", "currency": "RUB"},
        "cart_merge": {
            "guest_item_count": 0,
            "merged_item_count": 0,
            "adjusted_item_count": 0,
            "removed_item_count": 0,
        },
    }
    token = client.cookies["midori_session"]
    csrf = client.cookies["csrf_token"]
    assert client.cookies["midori_guest_session"] != old_guest
    assert csrf != old_headers["X-CSRF-Token"]
    assert token not in response.text and token not in csrf
    assert valid_csrf_token(csrf, "user:" + hash_session_token(token), Settings())
    cookies = SimpleCookie()
    for cookie in response.headers.get_list("set-cookie"):
        cookies.load(cookie)
    assert cookies["midori_session"]["httponly"]
    assert cookies["midori_session"]["path"] == "/"
    assert cookies["midori_session"]["samesite"] == "lax"
    assert cookies["midori_session"]["domain"] == ""
    assert int(cookies["midori_session"]["max-age"]) == 24 * 3600
    records = saved_sessions(migrated_database)
    assert len(records) == 1
    assert records[0].user_id == account.id
    assert records[0].token_hash == hash_session_token(token) and records[0].token_hash != token
    assert records[0].expires_at - records[0].created_at == timedelta(hours=24)
    assert_error(client.post(BASE + "/logout", headers=old_headers), 403, "CSRF_INVALID")
    identity = client.get(BASE + "/me")
    assert identity.status_code == 200
    assert identity.json() == {"id": account.id, "name": "Анна", "email": EMAIL, "role": "CUSTOMER"}
    assert identity.headers["Cache-Control"] == "no-store"
    assert set(identity.json()) == {"id", "name", "email", "role"}


def test_session_restores_in_another_app_instance_and_reading_does_not_extend_ttl(
    client: TestClient, account: User, migrated_database: Database
) -> None:
    assert login(client).status_code == 200
    original = saved_sessions(migrated_database)[0]
    settings = Settings(
        database_url=migrated_database.engine.url.render_as_string(hide_password=False)
    )
    with TestClient(create_app(settings)) as reloaded:
        reloaded.cookies.update(dict(client.cookies))
        response = reloaded.get(BASE + "/me")
        assert response.json()["id"] == account.id
        assert "Set-Cookie" not in response.headers
    assert saved_sessions(migrated_database)[0].expires_at == original.expires_at


def test_production_login_and_logout_use_secure_cookies_and_configured_ttl(
    migrated_database: Database, account: User
) -> None:
    settings = Settings(
        database_url=migrated_database.engine.url.render_as_string(hide_password=False),
        environment="production",
        cors_origins=("https://testserver",),
        session_expire_hours=1,
    )
    with TestClient(create_app(settings), base_url="https://testserver") as browser:
        assert browser.get(BASE + "/csrf").status_code == 204
        source = {"Origin": "https://testserver", "X-CSRF-Token": browser.cookies["csrf_token"]}
        response = browser.post(
            BASE + "/login", headers=source, json={"email": EMAIL, "password": PASSWORD}
        )
        assert response.status_code == 200
        assert all("Secure" in header for header in response.headers.get_list("set-cookie"))
        records = saved_sessions(migrated_database)
        assert len(records) == 1 and records[0].expires_at - records[0].created_at == timedelta(
            hours=1
        )
        source["X-CSRF-Token"] = browser.cookies["csrf_token"]
        response = browser.post(BASE + "/logout", headers=source)
        assert response.status_code == 204 and "midori_session" not in browser.cookies
        assert all("Secure" in header for header in response.headers.get_list("set-cookie"))


def test_repeated_login_replaces_only_the_current_browser_session(
    client: TestClient, account: User, migrated_database: Database
) -> None:
    assert login(client).status_code == 200
    old_token, old_csrf = client.cookies["midori_session"], client.cookies["csrf_token"]
    with migrated_database.sessions() as session:
        independent = service.login(
            session, email=EMAIL, password=PASSWORD, expire_hours=24, previous_token=None
        ).token
    assert login(client).status_code == 200
    assert client.cookies["midori_session"] != old_token
    assert client.cookies["csrf_token"] != old_csrf
    hashes = {record.token_hash for record in saved_sessions(migrated_database)}
    assert hash_session_token(old_token) not in hashes
    assert hashes == {
        hash_session_token(independent),
        hash_session_token(client.cookies["midori_session"]),
    }


def test_wrong_password_and_unknown_account_share_error_and_verification_cost(
    client: TestClient, account: User, migrated_database: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls: list[str] = []
    original = verify_password

    def verify(password: str, digest: str) -> bool:
        calls.append(digest)
        return original(password, digest)

    monkeypatch.setattr(service, "verify_password", verify)
    known = login(client, password="wrong-password")
    missing = login(client, email="missing@example.com", password="wrong-password")
    for response in (known, missing):
        assert_error(response, 401, "INVALID_CREDENTIALS")
    assert known.json()["error"] == missing.json()["error"]
    assert len(calls) == 2 and all(digest.startswith("$argon2id$") for digest in calls)
    assert saved_sessions(migrated_database) == []


def test_password_whitespace_is_significant(client: TestClient, account: User) -> None:
    assert_error(login(client, password=PASSWORD.strip()), 401, "INVALID_CREDENTIALS")
    assert login(client).status_code == 200


def test_failed_login_does_not_destroy_an_existing_session(
    client: TestClient, account: User
) -> None:
    assert login(client).status_code == 200
    original = dict(client.cookies)
    assert_error(login(client, password="wrong-password"), 401, "INVALID_CREDENTIALS")
    assert dict(client.cookies) == original
    assert client.get(BASE + "/me").json()["id"] == account.id


def test_successful_login_rehashes_old_parameters(migrated_database: Database) -> None:
    old = PasswordHasher(time_cost=1, memory_cost=8192, parallelism=1).hash(PASSWORD)
    with migrated_database.sessions.begin() as session:
        user = User(name="Анна", email=EMAIL, password_hash=old)
        session.add(user)
    with migrated_database.sessions() as session:
        service.login(session, email=EMAIL, password=PASSWORD, expire_hours=24, previous_token=None)
    with migrated_database.sessions() as session:
        saved_user = session.scalar(select(User))
        assert saved_user is not None and saved_user.password_hash != old
        assert verify_password(PASSWORD, saved_user.password_hash)
        assert not password_needs_rehash(saved_user.password_hash)


def test_session_expiry_is_checked_in_database_without_cleanup(
    client: TestClient, account: User, migrated_database: Database
) -> None:
    assert login(client).status_code == 200
    now = datetime.now(UTC)
    with migrated_database.sessions.begin() as session:
        session.execute(
            update(UserSession).values(created_at=now - timedelta(days=2), expires_at=now)
        )
    assert_error(client.get(BASE + "/me"), 401, "SESSION_EXPIRED")
    assert_error(client.post(BASE + "/logout-all", headers=headers(client)), 401, "SESSION_EXPIRED")
    assert len(saved_sessions(migrated_database)) == 1
    assert login(client).status_code == 200
    assert len(saved_sessions(migrated_database)) == 1
    assert client.get(BASE + "/me").status_code == 200


@pytest.mark.parametrize("token", [None, "malformed", "", "unknown-valid"])
def test_missing_malformed_or_revoked_session_is_not_authenticated(
    client: TestClient, token: str | None
) -> None:
    if token is not None:
        client.cookies.set(
            "midori_session", generate_session_token() if token == "unknown-valid" else token
        )
    assert_error(client.get(BASE + "/me"), 401, "AUTH_REQUIRED")


def test_logout_revokes_only_one_device_and_rotates_guest_and_csrf(
    client: TestClient, account: User, migrated_database: Database
) -> None:
    assert login(client).status_code == 200
    old_token, old_guest, old_csrf = (
        client.cookies["midori_session"],
        client.cookies["midori_guest_session"],
        client.cookies["csrf_token"],
    )
    with migrated_database.sessions() as session:
        other_token = service.login(
            session, email=EMAIL, password=PASSWORD, expire_hours=24, previous_token=None
        ).token
    response = client.post(BASE + "/logout", headers=headers(client))
    assert response.status_code == 204 and response.content == b""
    assert "midori_session" not in client.cookies
    assert client.cookies["midori_guest_session"] != old_guest
    assert client.cookies["csrf_token"] != old_csrf
    assert valid_guest_token(client.cookies["midori_guest_session"], Settings())
    assert {record.token_hash for record in saved_sessions(migrated_database)} == {
        hash_session_token(other_token)
    }
    assert_error(client.get(BASE + "/me"), 401, "AUTH_REQUIRED")
    assert client.post(BASE + "/logout", headers=headers(client)).status_code == 204
    with migrated_database.sessions() as session:
        assert service.current_user(session, other_token).id == account.id
        with pytest.raises(ApiError) as caught:
            service.current_user(session, old_token)
        assert str(caught.value) == "AUTH_REQUIRED"


def test_logout_all_revokes_every_device_of_only_the_current_account(
    client: TestClient, account: User, migrated_database: Database, password_hash: str
) -> None:
    assert login(client).status_code == 200
    with migrated_database.sessions.begin() as session:
        session.add(User(name="Другой", email="other@example.com", password_hash=password_hash))
    with migrated_database.sessions() as session:
        another_device = service.login(
            session, email=EMAIL, password=PASSWORD, expire_hours=24, previous_token=None
        ).token
        other_user = service.login(
            session,
            email="other@example.com",
            password=PASSWORD,
            expire_hours=24,
            previous_token=None,
        ).token
    current_token = client.cookies["midori_session"]
    response = client.post(BASE + "/logout-all", headers=headers(client))
    assert response.status_code == 204 and "midori_session" not in client.cookies
    assert {record.token_hash for record in saved_sessions(migrated_database)} == {
        hash_session_token(other_user)
    }
    for token in (current_token, another_device):
        with migrated_database.sessions() as session, pytest.raises(ApiError) as caught:
            service.current_user(session, token)
        assert str(caught.value) == "AUTH_REQUIRED"
    assert_error(client.post(BASE + "/logout-all", headers=headers(client)), 401, "AUTH_REQUIRED")


def test_blocked_account_cannot_login_or_use_session_but_can_logout(
    client: TestClient, account: User, migrated_database: Database
) -> None:
    assert login(client).status_code == 200
    with migrated_database.sessions.begin() as session:
        session.execute(update(User).where(User.id == account.id).values(is_blocked=True))
    assert_error(login(client, password="wrong-password"), 401, "INVALID_CREDENTIALS")
    assert_error(login(client), 403, "ACCOUNT_BLOCKED")
    assert_error(client.get(BASE + "/me"), 403, "ACCOUNT_BLOCKED")
    assert client.post(BASE + "/logout", headers=headers(client)).status_code == 204
    assert saved_sessions(migrated_database) == []


@pytest.mark.parametrize("path", ["/register", "/login", "/logout", "/logout-all"])
def test_all_auth_mutations_require_csrf(client: TestClient, path: str) -> None:
    assert_error(client.post(BASE + path, json={}), 403, "CSRF_INVALID")


@pytest.mark.parametrize("operation", ["register", "login", "logout", "logout-all"])
def test_commit_failure_never_issues_cookies_or_confirms_a_change(
    client: TestClient,
    account: User,
    migrated_database: Database,
    monkeypatch: pytest.MonkeyPatch,
    operation: str,
) -> None:
    if operation in {"logout", "logout-all"}:
        assert login(client).status_code == 200
    mutation_headers = headers(client)
    original = dict(client.cookies)

    def fail_commit(session: Session) -> None:
        raise SQLAlchemyError("private-database-error")

    with monkeypatch.context() as patch:
        patch.setattr(Session, "commit", fail_commit)
        # Unhandled errors are intentionally converted into safe 500 responses.
        payload: dict[str, object] = {"email": EMAIL, "password": PASSWORD}
        if operation == "register":
            payload.update(name="Другой", email="new@example.com", documents_accepted=True)
        response = client.post(BASE + "/" + operation, headers=mutation_headers, json=payload)
    assert_error(response, 500, "INTERNAL_ERROR")
    assert "private-" not in response.text
    assert dict(client.cookies) == original
    records = saved_sessions(migrated_database)
    assert len(records) == (1 if operation in {"logout", "logout-all"} else 0)
    with migrated_database.sessions() as session:
        assert session.scalar(select(func.count()).select_from(User)) == 1


def test_auth_logs_never_contain_credentials_or_personal_fields(
    client: TestClient, account: User, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.INFO)
    assert login(client).status_code == 200
    tokens = list(client.cookies.values())
    assert client.get(BASE + "/me").status_code == 200
    assert client.post(BASE + "/logout", headers=headers(client)).status_code == 204
    tokens.extend(client.cookies.values())
    logs = "\n".join(JsonFormatter().format(record) for record in caplog.records)
    assert EMAIL not in logs and PASSWORD not in logs and "Анна" not in logs
    assert all(token not in logs for token in tokens)


def test_simultaneous_registrations_leave_one_pending_request(migrated_database: Database) -> None:
    barrier = Barrier(2)

    def create() -> None:
        with migrated_database.sessions() as session:
            barrier.wait(timeout=5)
            email_actions.request_registration(
                session, Settings(), name="Анна", email=EMAIL, password=PASSWORD
            )

    with ThreadPoolExecutor(max_workers=2) as executor:
        results = [executor.submit(create) for _ in range(2)]
        for result in results:
            result.result(timeout=10)
    with migrated_database.sessions() as session:
        assert session.scalar(select(func.count()).select_from(User)) == 0
        assert session.scalar(select(func.count()).select_from(EmailAction)) == 1


def test_login_waiting_for_logout_all_creates_a_new_session_after_revocation(
    migrated_database: Database, account: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    with migrated_database.sessions() as session:
        old_token = service.login(
            session, email=EMAIL, password=PASSWORD, expire_hours=24, previous_token=None
        ).token
    reached_lock = Event()
    verify = verify_password

    def notify(password: str, digest: str) -> bool:
        result = verify(password, digest)
        reached_lock.set()
        return result

    monkeypatch.setattr(service, "verify_password", notify)

    def sign_in() -> str:
        with migrated_database.sessions() as session:
            return service.login(
                session, email=EMAIL, password=PASSWORD, expire_hours=24, previous_token=None
            ).token

    with ThreadPoolExecutor(max_workers=1) as executor, migrated_database.sessions() as revoking:
        assert service.current_user(revoking, old_token, lock=True).id == account.id
        future = executor.submit(sign_in)
        assert reached_lock.wait(timeout=5)
        service.logout_all(revoking, old_token)
        token = future.result(timeout=10)
    assert {record.token_hash for record in saved_sessions(migrated_database)} == {
        hash_session_token(token)
    }
