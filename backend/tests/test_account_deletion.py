"""Self-service deletion revokes credentials without erasing store records."""

import logging
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from threading import Barrier, Event

import pytest
from catalog_test_helpers import CatalogContext
from fastapi import FastAPI
from fastapi.testclient import TestClient
from order_helpers import Account, create_account, saved_order
from sqlalchemy import select, update
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.errors import ApiError
from app.core.logging import JsonFormatter
from app.core.passwords import hash_password, verify_password
from app.db.session import Database
from app.main import create_app
from app.models import (
    Cart,
    CartItem,
    EmailAction,
    Inventory,
    Order,
    OrderStatusHistory,
    ProductReview,
    Sku,
    StockMovement,
    StockMovementType,
    User,
    UserRole,
    UserSession,
)
from app.schemas.admin import AdminUserQuery
from app.services import account_deletion, admin_users, auth, email_actions, users

pytestmark = pytest.mark.postgres
PATH = "/api/v1/me"
PASSWORD = "test-password-123"


@pytest.fixture(scope="module")
def password_hash() -> str:
    return hash_password(PASSWORD)


@pytest.fixture
def account(migrated_database: Database, password_hash: str) -> Account:
    return create_account(migrated_database, password_hash, email="delete-buyer@example.com")


@pytest.fixture
def application(migrated_database: Database) -> FastAPI:
    settings = Settings(
        database_url=migrated_database.engine.url.render_as_string(hide_password=False)
    )
    return create_app(settings)


@pytest.fixture
def client(application: FastAPI, account: Account) -> Iterator[TestClient]:
    with TestClient(application, raise_server_exceptions=False) as browser:
        browser.cookies.set("midori_session", account.token, domain="testserver.local")
        assert browser.get("/api/v1/auth/csrf").status_code == 204
        yield browser


def headers(client: TestClient) -> dict[str, str]:
    return {"Origin": "http://testserver", "X-CSRF-Token": client.cookies["csrf_token"]}


def test_deletion_is_atomic_private_and_preserves_other_accounts(
    client: TestClient,
    account: Account,
    migrated_database: Database,
    password_hash: str,
    caplog: pytest.LogCaptureFixture,
    application: FastAPI,
) -> None:
    other = create_account(migrated_database, password_hash, email="other@example.com")
    with migrated_database.sessions() as session:
        second = auth.login(
            session,
            email=account.user.email,
            password=PASSWORD,
            expire_hours=24,
            previous_token=None,
        )
        email_actions.request_password_reset(
            session, application.state.settings, email=account.user.email
        )
    with migrated_database.sessions.begin() as session:
        session.add_all([Cart(user_id=account.user.id), Cart(user_id=other.user.id)])
    caplog.set_level(logging.INFO)
    response = client.request("DELETE", PATH, headers=headers(client), json={"password": PASSWORD})
    assert response.status_code == 204 and response.content == b""
    assert "midori_session" not in client.cookies
    assert response.headers["cache-control"] == "no-store"
    assert client.get("/api/v1/auth/me").status_code == 401
    with migrated_database.sessions() as session:
        deleted = session.get(User, account.user.id)
        assert deleted is not None and deleted.deleted_at is not None
        assert deleted.name == "Удалённый пользователь" and deleted.email != account.user.email
        assert deleted.is_blocked and deleted.role is UserRole.CUSTOMER
        assert not verify_password(PASSWORD, deleted.password_hash)
        assert (
            session.scalar(select(UserSession.id).where(UserSession.user_id == deleted.id)) is None
        )
        assert session.scalar(select(Cart.id).where(Cart.user_id == deleted.id)) is None
        assert session.scalar(select(EmailAction.id)) is None
        saved_other = session.get(User, other.user.id)
        assert saved_other is not None and saved_other.email == other.user.email
        assert session.scalar(select(Cart.id).where(Cart.user_id == other.user.id)) is not None
        for token in (account.token, second.token):
            with pytest.raises(ApiError, match="AUTH_REQUIRED"):
                auth.current_user(session, token)
        assert auth.current_user(session, other.token).id == other.user.id
    logs = "\n".join(JsonFormatter().format(record) for record in caplog.records)
    assert PASSWORD not in logs and account.token not in logs and account.user.email not in logs


def test_order_and_stock_snapshots_survive_and_new_registration_cannot_inherit_them(
    client: TestClient,
    account: Account,
    migrated_database: Database,
    staff_catalog: CatalogContext,
    application: FastAPI,
) -> None:
    product = staff_catalog.create("deletion")
    with migrated_database.sessions.begin() as session:
        sku = session.get(Sku, product["sku"]["id"])
        assert sku is not None
        session.execute(update(Inventory).where(Inventory.sku_id == sku.id).values(on_hand=10))
        session.execute(update(User).where(User.id == account.user.id).values(role=UserRole.STAFF))
        session.add(Cart(user_id=account.user.id, items=[CartItem(sku_id=sku.id, quantity=1)]))
        movement = StockMovement(
            sku_id=sku.id,
            movement_type=StockMovementType.RECEIPT,
            quantity=1,
            actor_user_id=account.user.id,
            actor_name="Сотрудник",
            reason="Поставка",
        )
        session.add(movement)
        session.add(ProductReview(product_id=product["id"], user_id=account.user.id, rating=4))
    order = saved_order(migrated_database, account.user.id, [sku])
    response = client.request("DELETE", PATH, headers=headers(client), json={"password": PASSWORD})
    assert response.status_code == 204
    with migrated_database.sessions() as session:
        saved = session.get(Order, order.id)
        assert saved is not None and saved.user_id == account.user.id
        assert saved.customer_name == "Историческое имя" and saved.total == order.total
        assert (
            session.scalar(
                select(OrderStatusHistory.id).where(OrderStatusHistory.order_id == order.id)
            )
            is not None
        )
        saved_movement = session.get(StockMovement, movement.id)
        assert saved_movement is not None and saved_movement.actor_name == "Сотрудник"
        assert session.scalar(select(CartItem.cart_id)) is None
        assert (
            session.scalar(select(ProductReview.id).where(ProductReview.user_id == account.user.id))
            is None
        )
        message = email_actions.request_registration(
            session,
            application.state.settings,
            name="Новый покупатель",
            email=account.user.email,
            password=PASSWORD,
        )
        assert message is not None
        token = str(message.get_content()).split("#token=", 1)[1].split()[0]
        email_actions.verify_registration(session, token)
        replacement = session.scalar(select(User).where(User.email == account.user.email))
        assert replacement is not None and replacement.id != account.user.id
        assert session.scalar(select(Order.id).where(Order.user_id == replacement.id)) is None
        assert (
            session.scalar(select(ProductReview.id).where(ProductReview.user_id == replacement.id))
            is None
        )


@pytest.mark.parametrize("password", ["wrong-password", " test-password-123 "])
def test_wrong_password_does_not_change_account_or_session(
    client: TestClient,
    account: Account,
    migrated_database: Database,
    password: str,
) -> None:
    cookies = dict(client.cookies)
    response = client.request("DELETE", PATH, headers=headers(client), json={"password": password})
    assert response.status_code == 400 and response.json()["error"]["code"] == "INVALID_PASSWORD"
    assert dict(client.cookies) == cookies
    assert client.get(PATH).json()["id"] == account.user.id
    with migrated_database.sessions() as session:
        saved = session.get(User, account.user.id)
        assert saved is not None and saved.deleted_at is None


def test_last_admin_is_protected_and_deleted_users_cannot_be_reactivated(
    client: TestClient,
    account: Account,
    migrated_database: Database,
    password_hash: str,
) -> None:
    with migrated_database.sessions.begin() as session:
        session.execute(update(User).where(User.id == account.user.id).values(role=UserRole.ADMIN))
    response = client.request("DELETE", PATH, headers=headers(client), json={"password": PASSWORD})
    assert response.status_code == 409 and response.json()["error"]["code"] == "LAST_ADMIN"
    other = create_account(
        migrated_database, password_hash, email="admin@example.com", role=UserRole.ADMIN
    )
    response = client.request("DELETE", PATH, headers=headers(client), json={"password": PASSWORD})
    assert response.status_code == 204
    with migrated_database.sessions() as session:
        assert admin_users.list_users(session, AdminUserQuery()).total == 1
        with pytest.raises(ApiError, match="USER_NOT_FOUND"):
            admin_users.change_blocking(session, other.token, account.user.id, blocked=False)
        session.rollback()
        with pytest.raises(ApiError, match="NOT_FOUND"):
            users.set_user_blocked(session, account.user.id, is_blocked=False)


@pytest.mark.parametrize("state", ["guest", "expired", "revoked", "blocked"])
def test_only_a_live_unblocked_session_can_delete(
    client: TestClient,
    account: Account,
    migrated_database: Database,
    state: str,
) -> None:
    with migrated_database.sessions.begin() as session:
        if state == "guest":
            client.cookies.pop("midori_session")
        elif state == "expired":
            session.execute(
                update(UserSession).values(
                    expires_at=datetime.now(UTC) - timedelta(seconds=1),
                    created_at=datetime.now(UTC) - timedelta(days=1),
                )
            )
        elif state == "revoked":
            record = session.scalar(select(UserSession))
            assert record is not None
            session.delete(record)
        else:
            session.execute(update(User).where(User.id == account.user.id).values(is_blocked=True))
    client.get("/api/v1/auth/csrf")
    response = client.request("DELETE", PATH, headers=headers(client), json={"password": PASSWORD})
    assert response.status_code == (403 if state == "blocked" else 401)
    with migrated_database.sessions() as session:
        saved = session.get(User, account.user.id)
        assert saved is not None and saved.deleted_at is None


def test_csrf_validation_and_mass_assignment_do_not_delete(client: TestClient) -> None:
    for source in (
        {},
        {"Origin": "https://untrusted.example", "X-CSRF-Token": client.cookies["csrf_token"]},
    ):
        response = client.request("DELETE", PATH, headers=source, json={"password": PASSWORD})
        assert response.status_code == 403
    for payload in ({}, {"password": "short"}, {"password": PASSWORD, "user_id": 2}):
        response = client.request("DELETE", PATH, headers=headers(client), json=payload)
        assert response.status_code == 422 and PASSWORD not in response.text
    assert client.get(PATH).status_code == 200


def test_failed_commit_preserves_account_and_all_sessions(
    client: TestClient,
    account: Account,
    migrated_database: Database,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def fail_commit(session: Session) -> None:
        # Quota reservation commits independently before the destructive transaction.
        if session.dirty:
            raise SQLAlchemyError("private-database-error")
        original(session)

    original = Session.commit
    with monkeypatch.context() as patch:
        patch.setattr(Session, "commit", fail_commit)
        response = client.request(
            "DELETE", PATH, headers=headers(client), json={"password": PASSWORD}
        )
    assert response.status_code == 500 and "private-database-error" not in response.text
    assert client.get(PATH).json()["id"] == account.user.id
    with migrated_database.sessions() as session:
        saved = session.get(User, account.user.id)
        assert saved is not None and saved.deleted_at is None


def test_password_attempts_are_limited_before_deletion(
    client: TestClient, application: FastAPI
) -> None:
    application.state.settings = application.state.settings.model_copy(
        update={"login_account_limit": 2}
    )
    for _ in range(2):
        assert (
            client.request(
                "DELETE", PATH, headers=headers(client), json={"password": "wrong-password"}
            ).status_code
            == 400
        )
    response = client.request("DELETE", PATH, headers=headers(client), json={"password": PASSWORD})
    assert response.status_code == 429 and int(response.headers["Retry-After"]) > 0
    assert client.get(PATH).status_code == 200


def test_concurrent_admin_deletions_leave_one_active_administrator(
    migrated_database: Database,
    password_hash: str,
) -> None:
    accounts = [
        create_account(
            migrated_database, password_hash, email=f"admin{i}@example.com", role=UserRole.ADMIN
        )
        for i in range(2)
    ]
    barrier = Barrier(2)

    def remove(token: str) -> str:
        with migrated_database.sessions() as session:
            barrier.wait(timeout=5)
            try:
                account_deletion.delete_account(session, token, password=PASSWORD)
            except ApiError as error:
                assert error.code == "LAST_ADMIN"
                return "protected"
            return "deleted"

    with ThreadPoolExecutor(max_workers=2) as executor:
        futures = [executor.submit(remove, account.token) for account in accounts]
        assert sorted(future.result(timeout=15) for future in futures) == ["deleted", "protected"]
    with migrated_database.sessions() as session:
        active = list(session.scalars(select(User).where(User.deleted_at.is_(None))))
        assert len(active) == 1 and active[0].role is UserRole.ADMIN and not active[0].is_blocked


def test_login_waiting_on_a_deleted_account_cannot_create_a_new_session(
    migrated_database: Database,
    account: Account,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    verified = Event()
    original_verify = verify_password

    def notify(password: str, digest: str) -> bool:
        result = original_verify(password, digest)
        verified.set()
        return result

    monkeypatch.setattr(auth, "verify_password", notify)

    def sign_in() -> str:
        with migrated_database.sessions() as session:
            return auth.login(
                session,
                email=account.user.email,
                password=PASSWORD,
                expire_hours=24,
                previous_token=None,
            ).token

    with ThreadPoolExecutor(max_workers=1) as executor, migrated_database.sessions() as deleting:
        auth.current_user(deleting, account.token, lock=True)
        future = executor.submit(sign_in)
        assert verified.wait(timeout=5)
        account_deletion.delete_account(deleting, account.token, password=PASSWORD)
        with pytest.raises(ApiError, match="INVALID_CREDENTIALS"):
            future.result(timeout=15)
    with migrated_database.sessions() as session:
        assert session.scalar(select(UserSession.id)) is None
