"""Mailbox confirmation, recovery, throttling and concurrent single-use consumption."""

import re
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from email.message import EmailMessage
from threading import Barrier

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import func, select, update

from app.core.config import Settings
from app.core.errors import ApiError
from app.core.passwords import hash_password, verify_password
from app.core.session_tokens import hash_session_token
from app.db.session import Database
from app.main import create_app
from app.models import EmailAction, LoginRateLimit, User, UserSession
from app.services import auth, email_actions
from app.services.email_delivery import MailSender, get_mail_sender
from app.services.login_limits import quota_key

pytestmark = pytest.mark.postgres
BASE = "/api/v1/auth"
EMAIL = "anna@example.com"
PASSWORD = "a-new-password-123"


@pytest.fixture
def client(migrated_database: Database, mail_sender: MailSender) -> Iterator[TestClient]:
    app = create_app(
        Settings(database_url=migrated_database.engine.url.render_as_string(hide_password=False))
    )
    app.dependency_overrides[get_mail_sender] = lambda: mail_sender
    with TestClient(app, raise_server_exceptions=False) as client:
        yield client


def headers(client: TestClient) -> dict[str, str]:
    assert client.get(BASE + "/csrf").status_code == 204
    return {"Origin": "http://testserver", "X-CSRF-Token": client.cookies["csrf_token"]}


def token(message: EmailMessage) -> str:
    match = re.search(r"#token=([A-Za-z0-9_-]{43})", str(message.get_content()))
    assert match is not None
    return match[1]


def register(client: TestClient) -> None:
    assert (
        client.post(
            BASE + "/register",
            headers=headers(client),
            json={"name": "Анна", "email": EMAIL, "password": PASSWORD, "documents_accepted": True},
        ).status_code
        == 204
    )


def release_cooldown(database: Database, email: str = EMAIL) -> None:
    with database.sessions.begin() as session:
        session.execute(
            update(LoginRateLimit)
            .where(LoginRateLimit.key_hash == quota_key(Settings(), "email-cooldown", email))
            .values(expires_at=datetime.now(UTC) - timedelta(seconds=1))
        )


def test_account_is_created_only_after_confirmation_and_link_is_purpose_bound_and_single_use(
    client: TestClient, migrated_database: Database, mail_outbox: list[EmailMessage]
) -> None:
    register(client)
    link_token = token(mail_outbox[-1])
    with migrated_database.sessions() as session:
        assert session.scalar(select(func.count()).select_from(User)) == 0
        pending = session.scalar(select(EmailAction))
        assert pending is not None and pending.token_hash == hash_session_token(link_token)
        assert pending.password_hash != PASSWORD and verify_password(
            PASSWORD, pending.password_hash
        )
    assert (
        client.post(
            BASE + "/login", headers=headers(client), json={"email": EMAIL, "password": PASSWORD}
        ).status_code
        == 401
    )
    assert (
        client.post(
            BASE + "/password-reset/confirm",
            headers=headers(client),
            json={"token": link_token, "password": PASSWORD},
        ).status_code
        == 400
    )
    response = client.post(
        BASE + "/email-verification/confirm", headers=headers(client), json={"token": link_token}
    )
    assert response.status_code == 204 and "set-cookie" not in response.headers
    assert (
        client.post(
            BASE + "/email-verification/confirm",
            headers=headers(client),
            json={"token": link_token},
        ).status_code
        == 400
    )
    assert (
        client.post(
            BASE + "/login", headers=headers(client), json={"email": EMAIL, "password": PASSWORD}
        ).status_code
        == 200
    )


def test_resend_rotates_link_and_expired_links_do_not_create_users(
    client: TestClient, migrated_database: Database, mail_outbox: list[EmailMessage]
) -> None:
    register(client)
    original = token(mail_outbox[-1])
    release_cooldown(migrated_database)
    assert (
        client.post(
            BASE + "/email-verification/request", headers=headers(client), json={"email": EMAIL}
        ).status_code
        == 204
    )
    replacement = token(mail_outbox[-1])
    assert original != replacement
    assert (
        client.post(
            BASE + "/email-verification/confirm", headers=headers(client), json={"token": original}
        ).status_code
        == 400
    )
    with migrated_database.sessions.begin() as session:
        session.execute(
            update(EmailAction).values(
                created_at=datetime.now(UTC) - timedelta(days=2),
                expires_at=datetime.now(UTC) - timedelta(days=1),
            )
        )
    assert (
        client.post(
            BASE + "/email-verification/confirm",
            headers=headers(client),
            json={"token": replacement},
        ).status_code
        == 400
    )
    with migrated_database.sessions() as session:
        assert session.scalar(select(func.count()).select_from(User)) == 0


def test_recovery_revokes_every_session_of_the_owner_and_preserves_other_accounts(
    client: TestClient, migrated_database: Database, mail_outbox: list[EmailMessage]
) -> None:
    with migrated_database.sessions.begin() as session:
        user = User(name="Анна", email=EMAIL, password_hash=hash_password(PASSWORD))
        other = User(
            name="Другой", email="other@example.com", password_hash=hash_password(PASSWORD)
        )
        session.add_all([user, other])
    with migrated_database.sessions() as session:
        for email in (EMAIL, EMAIL, other.email):
            auth.login(
                session, email=email, password=PASSWORD, expire_hours=24, previous_token=None
            )
    assert (
        client.post(
            BASE + "/password-reset/request", headers=headers(client), json={"email": EMAIL.upper()}
        ).status_code
        == 204
    )
    link_token = token(mail_outbox[-1])
    assert (
        client.post(
            BASE + "/email-verification/confirm",
            headers=headers(client),
            json={"token": link_token},
        ).status_code
        == 400
    )
    assert (
        client.post(
            BASE + "/password-reset/confirm",
            headers=headers(client),
            json={"token": link_token, "password": "short"},
        ).status_code
        == 422
    )
    response = client.post(
        BASE + "/password-reset/confirm",
        headers=headers(client),
        json={"token": link_token, "password": "replacement-password"},
    )
    assert response.status_code == 204
    with migrated_database.sessions() as session:
        assert (
            session.scalar(
                select(func.count()).select_from(UserSession).where(UserSession.user_id == user.id)
            )
            == 0
        )
        assert (
            session.scalar(
                select(func.count()).select_from(UserSession).where(UserSession.user_id == other.id)
            )
            == 1
        )
        assert session.scalar(select(func.count()).select_from(EmailAction)) == 0
    assert (
        client.post(
            BASE + "/password-reset/confirm",
            headers=headers(client),
            json={"token": link_token, "password": PASSWORD},
        ).status_code
        == 400
    )
    assert (
        client.post(
            BASE + "/login", headers=headers(client), json={"email": EMAIL, "password": PASSWORD}
        ).status_code
        == 401
    )
    assert (
        client.post(
            BASE + "/login",
            headers=headers(client),
            json={"email": EMAIL, "password": "replacement-password"},
        ).status_code
        == 200
    )


def test_unknown_addresses_and_blocked_accounts_are_indistinguishable_and_cooldown_is_shared(
    client: TestClient, migrated_database: Database, mail_outbox: list[EmailMessage]
) -> None:
    with migrated_database.sessions.begin() as session:
        session.add(
            User(name="Анна", email=EMAIL, password_hash=hash_password(PASSWORD), is_blocked=True)
        )
    known = client.post(
        BASE + "/password-reset/request", headers=headers(client), json={"email": EMAIL}
    )
    unknown = client.post(
        BASE + "/password-reset/request",
        headers=headers(client),
        json={"email": "unknown@example.com"},
    )
    assert (
        known.status_code == unknown.status_code == 204 and known.content == unknown.content == b""
    )
    assert not mail_outbox
    limited = client.post(
        BASE + "/email-verification/request", headers=headers(client), json={"email": EMAIL}
    )
    assert limited.status_code == 429 and 1 <= int(limited.headers["Retry-After"]) <= 60


def test_simultaneous_confirmations_create_one_account(
    client: TestClient, migrated_database: Database, mail_outbox: list[EmailMessage]
) -> None:
    register(client)
    link_token = token(mail_outbox[-1])
    barrier = Barrier(2)

    def confirm() -> bool:
        with migrated_database.sessions() as session:
            barrier.wait(timeout=5)
            try:
                email_actions.verify_registration(session, link_token)
                return True
            except ApiError as error:
                assert error.code == "INVALID_EMAIL_TOKEN"
                return False

    with ThreadPoolExecutor(max_workers=2) as executor:
        outcomes = list(executor.map(lambda _: confirm(), range(2)))
    assert sorted(outcomes) == [False, True]
    with migrated_database.sessions() as session:
        assert session.scalar(select(func.count()).select_from(User)) == 1


@pytest.mark.parametrize(
    "path",
    [
        "register",
        "email-verification/request",
        "email-verification/confirm",
        "password-reset/request",
        "password-reset/confirm",
    ],
)
def test_email_endpoints_require_csrf(client: TestClient, path: str) -> None:
    assert client.post(BASE + "/" + path, json={}).status_code == 403


def test_disabled_smtp_never_accepts_a_registration(
    client: TestClient, migrated_database: Database
) -> None:
    assert isinstance(client.app, FastAPI)
    client.app.dependency_overrides.pop(get_mail_sender)
    response = client.post(
        BASE + "/register",
        headers=headers(client),
        json={"name": "Анна", "email": EMAIL, "password": PASSWORD, "documents_accepted": True},
    )
    assert response.status_code == 503 and response.json()["error"]["code"] == "MAIL_UNAVAILABLE"
    with migrated_database.sessions() as session:
        assert session.scalar(select(func.count()).select_from(EmailAction)) == 0
        assert session.scalar(select(func.count()).select_from(User)) == 0


@pytest.mark.parametrize("change", ["expired", "blocked", "password_changed", "email_changed"])
def test_recovery_rechecks_expiry_and_current_account_state(
    client: TestClient, migrated_database: Database, mail_outbox: list[EmailMessage], change: str
) -> None:
    with migrated_database.sessions.begin() as session:
        user = User(name="Анна", email=EMAIL, password_hash=hash_password(PASSWORD))
        session.add(user)
    assert (
        client.post(
            BASE + "/password-reset/request", headers=headers(client), json={"email": EMAIL}
        ).status_code
        == 204
    )
    link_token = token(mail_outbox[-1])
    with migrated_database.sessions.begin() as session:
        if change == "expired":
            session.execute(
                update(EmailAction).values(
                    created_at=datetime.now(UTC) - timedelta(days=2),
                    expires_at=datetime.now(UTC) - timedelta(days=1),
                )
            )
        elif change == "blocked":
            session.execute(update(User).where(User.id == user.id).values(is_blocked=True))
        elif change == "password_changed":
            session.execute(
                update(User)
                .where(User.id == user.id)
                .values(password_hash=hash_password("changed-password"))
            )
        else:
            session.execute(
                update(User).where(User.id == user.id).values(email="changed@example.com")
            )
    response = client.post(
        BASE + "/password-reset/confirm",
        headers=headers(client),
        json={"token": link_token, "password": "replacement-password"},
    )
    assert response.status_code == 400 and response.json()["error"]["code"] == "INVALID_EMAIL_TOKEN"
    with migrated_database.sessions() as session:
        current = session.get(User, user.id)
        assert current is not None and not verify_password(
            "replacement-password", current.password_hash
        )


def test_request_ip_limit_applies_even_to_unknown_addresses(client: TestClient) -> None:
    assert isinstance(client.app, FastAPI)
    client.app.state.settings = client.app.state.settings.model_copy(update={"email_ip_limit": 2})
    for index in range(2):
        assert (
            client.post(
                BASE + "/password-reset/request",
                headers=headers(client),
                json={"email": f"missing{index}@example.com"},
            ).status_code
            == 204
        )
    response = client.post(
        BASE + "/password-reset/request",
        headers=headers(client),
        json={"email": "missing3@example.com"},
    )
    assert response.status_code == 429 and int(response.headers["Retry-After"]) > 0
