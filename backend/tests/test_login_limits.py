"""Database-backed login quotas, browser responses and concurrent reservation checks."""

import hashlib
import logging
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from datetime import UTC, datetime, timedelta
from threading import Barrier, Lock

import pytest
from fastapi.testclient import TestClient
from httpx2 import Response
from pydantic import SecretStr
from sqlalchemy import select, update
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.errors import ApiError
from app.core.logging import JsonFormatter
from app.core.passwords import hash_password
from app.db.session import Database
from app.main import create_app
from app.models import LoginRateLimit, User, UserSession
from app.services import auth
from app.services.login_limits import consume_login_attempt, quota_key

pytestmark = pytest.mark.postgres
BASE = "/api/v1/auth"
EMAIL = "anna@example.com"
PASSWORD = "test-password-123"
IP = "203.0.113.8"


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
def settings(migrated_database: Database) -> Settings:
    return Settings(
        database_url=migrated_database.engine.url.render_as_string(hide_password=False),
        login_account_limit=2,
        login_ip_limit=8,
        login_window_seconds=900,
    )


@pytest.fixture
def client(settings: Settings) -> Iterator[TestClient]:
    with TestClient(
        create_app(settings), client=(IP, 50000), raise_server_exceptions=False
    ) as browser:
        yield browser


def headers(client: TestClient) -> dict[str, str]:
    if "csrf_token" not in client.cookies:
        assert client.get(BASE + "/csrf").status_code == 204
    return {"Origin": "http://testserver", "X-CSRF-Token": client.cookies["csrf_token"]}


def login(
    client: TestClient,
    *,
    email: str = EMAIL,
    password: str = "wrong-password",
    extra_headers: dict[str, str] | None = None,
) -> Response:
    return client.post(
        BASE + "/login",
        headers={**headers(client), **(extra_headers or {})},
        json={"email": email, "password": password},
    )


def counters(database: Database) -> dict[str, tuple[int, datetime]]:
    with database.sessions() as session:
        return {
            row.key_hash: (row.attempts, row.expires_at)
            for row in session.scalars(select(LoginRateLimit))
        }


def consume(database: Database, settings: Settings, *, email: str = EMAIL, ip: str = IP) -> None:
    with database.sessions() as session:
        consume_login_attempt(session, settings, email=email, client_ip=ip)


def assert_limited(response: Response, settings: Settings) -> None:
    assert response.status_code == 429
    assert response.json()["error"]["code"] == "RATE_LIMITED"
    assert response.json()["error"]["details"] == {}
    assert response.json()["request_id"] == response.headers["X-Request-ID"]
    assert response.headers["Cache-Control"] == "no-store"
    assert response.headers["Retry-After"].isdigit()
    assert 1 <= int(response.headers["Retry-After"]) <= settings.login_window_seconds
    assert response.headers["Access-Control-Allow-Origin"] == "http://testserver"
    assert response.headers["Access-Control-Allow-Credentials"] == "true"
    exposed = {
        header.strip().lower()
        for header in response.headers["Access-Control-Expose-Headers"].split(",")
    }
    assert {"retry-after", "x-request-id"} <= exposed
    assert "Set-Cookie" not in response.headers
    assert EMAIL not in response.text and PASSWORD not in response.text and IP not in response.text
    assert settings.csrf_secret_key.get_secret_value() not in response.text


@pytest.mark.parametrize("outcome", ["wrong-password", "unknown", "blocked", "success"])
def test_all_valid_login_outcomes_consume_quota_before_password_verification(
    client: TestClient,
    account: User,
    migrated_database: Database,
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
    outcome: str,
) -> None:
    if outcome == "blocked":
        with migrated_database.sessions.begin() as session:
            session.execute(update(User).where(User.id == account.id).values(is_blocked=True))
    checked: list[str] = []

    def verify(password: str, digest: str) -> bool:
        checked.append(digest)
        return password == PASSWORD and digest == account.password_hash

    monkeypatch.setattr(auth, "verify_password", verify)
    email = "missing@example.com" if outcome == "unknown" else EMAIL
    password = "wrong-password" if outcome in {"unknown", "wrong-password"} else PASSWORD
    expected_status = {"wrong-password": 401, "unknown": 401, "blocked": 403, "success": 200}
    for _ in range(settings.login_account_limit):
        assert login(client, email=email, password=password).status_code == expected_status[outcome]
    before = counters(migrated_database)
    saved_cookies = dict(client.cookies)
    response = login(client, email=email, password=password)
    assert_limited(response, settings)
    assert dict(client.cookies) == saved_cookies
    assert len(checked) == settings.login_account_limit
    after = counters(migrated_database)
    # The account bucket is full; the IP reservation made first is still committed.
    assert sorted(count for count, _ in after.values()) == [2, 3]
    assert {key: expiry for key, (_, expiry) in after.items()} == {
        key: expiry for key, (_, expiry) in before.items()
    }


def test_known_and_unknown_accounts_share_the_same_limit_response(
    client: TestClient, account: User, settings: Settings
) -> None:
    errors: list[object] = []
    for email in (EMAIL, "missing@example.com"):
        for _ in range(settings.login_account_limit):
            assert login(client, email=email).status_code == 401
        response = login(client, email=email)
        assert_limited(response, settings)
        errors.append(response.json()["error"])
    assert errors[0] == errors[1]


def test_rejected_csrf_and_invalid_inputs_do_not_create_counters(
    client: TestClient, migrated_database: Database
) -> None:
    assert (
        client.post(BASE + "/login", json={"email": EMAIL, "password": PASSWORD}).status_code == 403
    )
    for payload in ({}, {"email": "private-invalid-email", "password": PASSWORD}):
        response = client.post(BASE + "/login", headers=headers(client), json=payload)
        assert response.status_code == 422
    assert counters(migrated_database) == {}


def test_login_failure_cannot_rollback_an_already_reserved_attempt(
    client: TestClient, migrated_database: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    def fail_login(
        session: Session,
        *,
        email: str,
        password: str,
        expire_hours: int,
        previous_token: str | None,
        guest_token_hash: str | None,
    ) -> auth.LoginResult:
        session.rollback()
        raise SQLAlchemyError("private-login-failure")

    monkeypatch.setattr(auth, "login", fail_login)
    response = login(client)
    assert response.status_code == 500
    assert response.json()["error"]["code"] == "INTERNAL_ERROR"
    assert "private-" not in response.text and "Set-Cookie" not in response.headers
    assert [count for count, _ in counters(migrated_database).values()] == [1, 1]


def test_database_failure_fails_closed_before_authentication(
    client: TestClient,
    migrated_database: Database,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[str] = []

    def verify(password: str, digest: str) -> bool:
        calls.append(digest)
        return True

    def fail_commit(session: Session) -> None:
        raise SQLAlchemyError("private-limiter-database-failure")

    monkeypatch.setattr(auth, "verify_password", verify)
    with monkeypatch.context() as patch:
        patch.setattr(Session, "commit", fail_commit)
        response = login(client, password=PASSWORD)
    assert response.status_code == 500
    assert response.json()["error"]["code"] == "INTERNAL_ERROR"
    assert "private-" not in response.text and "Set-Cookie" not in response.headers
    assert calls == [] and counters(migrated_database) == {}
    with migrated_database.sessions() as session:
        assert list(session.scalars(select(UserSession))) == []


def test_restart_and_a_different_client_ip_do_not_reset_the_account_counter(
    client: TestClient, settings: Settings
) -> None:
    for _ in range(settings.login_account_limit):
        assert login(client).status_code == 401
    with TestClient(
        create_app(settings), client=("203.0.113.99", 50001), raise_server_exceptions=False
    ) as restarted:
        assert_limited(login(restarted), settings)


def test_forwarded_headers_cannot_change_the_ip_quota_or_create_an_email_bucket(
    migrated_database: Database, settings: Settings
) -> None:
    settings = settings.model_copy(update={"login_ip_limit": 2, "login_account_limit": 20})
    with TestClient(create_app(settings), client=(IP, 50000)) as browser:
        for number in range(2):
            assert (
                login(
                    browser,
                    email=f"missing{number}@example.com",
                    extra_headers={
                        "X-Forwarded-For": f"198.51.100.{number + 1}",
                        "Forwarded": f"for=198.51.100.{number + 1}",
                        "X-Real-IP": f"198.51.100.{number + 1}",
                    },
                ).status_code
                == 401
            )
        before = counters(migrated_database)
        response = login(
            browser,
            email="different@example.com",
            extra_headers={
                "X-Forwarded-For": "192.0.2.12",
                "Forwarded": "for=192.0.2.12",
                "X-Real-IP": "192.0.2.12",
            },
        )
        assert_limited(response, settings)
    assert len(before) == 3 and counters(migrated_database) == before


@pytest.mark.parametrize(
    ("first", "second"),
    [
        (" ANNA@EXAMPLE.COM ", EMAIL),
        ("ANNA@ПРИМЕР.РФ", "anna@xn--e1afmkfd.xn--p1ai"),
    ],
)
def test_email_normalization_uses_one_account_bucket(
    client: TestClient, migrated_database: Database, settings: Settings, first: str, second: str
) -> None:
    assert login(client, email=first).status_code == 401
    assert login(client, email=second).status_code == 401
    assert_limited(login(client, email=first), settings)
    assert len(counters(migrated_database)) == 2


@pytest.mark.parametrize(
    ("first", "second"),
    [
        ("2001:db8:0:0:0:0:0:1", "2001:db8::1"),
        ("::ffff:203.0.113.8", IP),
        ("testclient", ""),
    ],
)
def test_equivalent_ip_spellings_share_one_bucket(
    migrated_database: Database, settings: Settings, first: str, second: str
) -> None:
    settings = settings.model_copy(update={"login_ip_limit": 2, "login_account_limit": 20})
    consume(migrated_database, settings, email="one@example.com", ip=first)
    consume(migrated_database, settings, email="two@example.com", ip=second)
    before = counters(migrated_database)
    with pytest.raises(ApiError) as caught:
        consume(migrated_database, settings, email="three@example.com", ip=first)
    assert caught.value.status_code == 429 and caught.value.code == "RATE_LIMITED"
    assert counters(migrated_database) == before and len(before) == 3


def test_ip_and_account_budgets_are_independent_and_ip_is_reserved_first(
    migrated_database: Database, settings: Settings
) -> None:
    settings = settings.model_copy(update={"login_ip_limit": 2})
    consume(migrated_database, settings, email=EMAIL, ip=IP)
    consume(migrated_database, settings, email="other@example.com", ip=IP)
    before = counters(migrated_database)
    with pytest.raises(ApiError):
        consume(migrated_database, settings, email="new@example.com", ip=IP)
    assert counters(migrated_database) == before
    consume(migrated_database, settings, email=EMAIL, ip="203.0.113.9")
    with pytest.raises(ApiError):
        consume(migrated_database, settings, email=EMAIL, ip="203.0.113.10")
    consume(migrated_database, settings, email="other@example.com", ip="203.0.113.9")
    assert sorted(count for count, _ in counters(migrated_database).values()) == [1, 2, 2, 2, 2]


def test_denied_attempts_never_increment_full_counters_or_extend_the_window(
    migrated_database: Database, settings: Settings
) -> None:
    settings = settings.model_copy(update={"login_ip_limit": settings.login_account_limit})
    for _ in range(settings.login_account_limit):
        consume(migrated_database, settings)
    before = counters(migrated_database)
    for _ in range(3):
        with pytest.raises(ApiError) as caught:
            consume(migrated_database, settings)
        assert caught.value.headers is not None
        assert 1 <= int(caught.value.headers["Retry-After"]) <= settings.login_window_seconds
    assert counters(migrated_database) == before


def test_expired_windows_reset_without_sleeping(
    migrated_database: Database, settings: Settings
) -> None:
    for _ in range(settings.login_account_limit):
        consume(migrated_database, settings)
    before = counters(migrated_database)
    now = datetime.now(UTC)
    with migrated_database.sessions.begin() as session:
        session.execute(update(LoginRateLimit).values(expires_at=now - timedelta(seconds=1)))
    consume(migrated_database, settings)
    after = counters(migrated_database)
    assert set(after) == set(before)
    assert all(count == 1 and expiry > now for count, expiry in after.values())


def test_persisted_keys_are_private_and_change_with_the_server_secret(
    migrated_database: Database, settings: Settings
) -> None:
    consume(migrated_database, settings)
    first = set(counters(migrated_database))
    assert len(first) == 2
    for key in first:
        assert len(key) == 64 and all(character in "0123456789abcdef" for character in key)
        assert key not in {hashlib.sha256(value.encode()).hexdigest() for value in (EMAIL, IP)}
        assert EMAIL not in key and IP not in key
    other_secret = settings.model_copy(
        update={"csrf_secret_key": SecretStr("different-test-only-secret-key-for-limiter")}
    )
    consume(migrated_database, other_secret)
    assert len(set(counters(migrated_database)) - first) == 2
    assert quota_key(settings, "ip", IP) != quota_key(settings, "account", IP)


def test_cleanup_removes_at_most_one_batch_of_expired_unrelated_keys(
    migrated_database: Database, settings: Settings
) -> None:
    expired = datetime.now(UTC) - timedelta(seconds=1)
    old_keys = {f"{number:064x}" for number in range(150)}
    with migrated_database.sessions.begin() as session:
        session.add_all(
            LoginRateLimit(key_hash=key, attempts=1, expires_at=expired) for key in old_keys
        )
    consume(migrated_database, settings)
    remaining = set(counters(migrated_database)) & old_keys
    assert len(remaining) == 50
    consume(migrated_database, settings)
    assert not (set(counters(migrated_database)) & old_keys)


def test_cleanup_skips_locked_expired_rows_without_blocking_login(
    migrated_database: Database, settings: Settings
) -> None:
    expired = datetime.now(UTC) - timedelta(seconds=1)
    locked_key = "0" * 64
    with migrated_database.sessions.begin() as session:
        session.add(LoginRateLimit(key_hash=locked_key, attempts=1, expires_at=expired))
    # Keep the executor outside the locking transaction so failures still release the row lock.
    with (
        ThreadPoolExecutor(max_workers=1) as executor,
        migrated_database.sessions.begin() as locking,
    ):
        locking.execute(
            select(LoginRateLimit).where(LoginRateLimit.key_hash == locked_key).with_for_update()
        ).scalar_one()
        future = executor.submit(consume, migrated_database, settings)
        future.result(timeout=10)
        assert locked_key in counters(migrated_database)
    consume(migrated_database, settings)
    assert locked_key not in counters(migrated_database)


def test_cleanup_preserves_an_expired_row_reset_by_an_uncommitted_transaction(
    migrated_database: Database, settings: Settings
) -> None:
    expired = datetime.now(UTC) - timedelta(seconds=1)
    active_expiry = datetime.now(UTC) + timedelta(seconds=settings.login_window_seconds)
    key = quota_key(settings, "account", "resetting@example.com")
    with migrated_database.sessions.begin() as session:
        session.add(LoginRateLimit(key_hash=key, attempts=2, expires_at=expired))
    with (
        ThreadPoolExecutor(max_workers=1) as executor,
        migrated_database.sessions.begin() as resetting,
    ):
        resetting.execute(
            update(LoginRateLimit)
            .where(LoginRateLimit.key_hash == key)
            .values(attempts=1, expires_at=active_expiry)
        )
        # Cleanup sees the old expired version but must skip the row while its reset is locked.
        future = executor.submit(consume, migrated_database, settings)
        future.result(timeout=10)
        assert counters(migrated_database)[key] == (2, expired)
    assert counters(migrated_database)[key] == (1, active_expiry)
    consume(migrated_database, settings)
    assert counters(migrated_database)[key] == (1, active_expiry)


@pytest.mark.parametrize("scope", ["account", "ip"])
def test_concurrent_reservations_allow_exactly_the_configured_quota(
    migrated_database: Database, settings: Settings, scope: str
) -> None:
    settings = settings.model_copy(
        update={
            "login_account_limit": 3 if scope == "account" else 30,
            "login_ip_limit": 3 if scope == "ip" else 30,
        }
    )
    barrier = Barrier(8)

    def reserve(number: int) -> str:
        barrier.wait(timeout=10)
        try:
            consume(
                migrated_database,
                settings,
                email=EMAIL if scope == "account" else f"user{number}@example.com",
                ip=f"203.0.113.{number + 1}" if scope == "account" else IP,
            )
        except ApiError as error:
            assert error.status_code == 429 and error.code == "RATE_LIMITED"
            return "limited"
        return "allowed"

    with ThreadPoolExecutor(max_workers=8) as executor:
        futures = [executor.submit(reserve, number) for number in range(8)]
        results = [future.result(timeout=15) for future in futures]
    assert results.count("allowed") == 3 and results.count("limited") == 5
    expected_counts = [1] * 8 + [3] if scope == "account" else [1, 1, 1, 3]
    assert sorted(count for count, _ in counters(migrated_database).values()) == expected_counts


def test_concurrent_api_attempts_do_not_verify_passwords_after_the_account_quota(
    migrated_database: Database, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings = settings.model_copy(update={"login_account_limit": 3, "login_ip_limit": 30})
    barrier, guard = Barrier(6), Lock()
    calls: list[str] = []

    def verify(password: str, digest: str) -> bool:
        with guard:
            calls.append(digest)
        return False

    monkeypatch.setattr(auth, "verify_password", verify)

    def sign_in(browser: TestClient) -> int:
        barrier.wait(timeout=10)
        response = login(browser)
        assert "Set-Cookie" not in response.headers
        return response.status_code

    with ExitStack() as stack:
        browsers = []
        for _ in range(6):
            browser = stack.enter_context(TestClient(create_app(settings), client=(IP, 50000)))
            # Initialize lazy route schemas before racing the login quota reservations.
            headers(browser)
            browsers.append(browser)

        with ThreadPoolExecutor(max_workers=6) as executor:
            futures = [executor.submit(sign_in, browser) for browser in browsers]
            results = [future.result(timeout=20) for future in futures]
    assert results.count(401) == results.count(429) == 3
    assert len(calls) == 3


def test_limit_logs_do_not_include_credentials_identifiers_or_cookies(
    client: TestClient, settings: Settings, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.INFO)
    for _ in range(settings.login_account_limit):
        assert login(client).status_code == 401
    assert_limited(login(client), settings)
    logs = "\n".join(JsonFormatter().format(record) for record in caplog.records)
    assert EMAIL not in logs and PASSWORD not in logs and IP not in logs
    assert settings.csrf_secret_key.get_secret_value() not in logs
    assert all(cookie not in logs for cookie in client.cookies.values())
