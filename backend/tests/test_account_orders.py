"""Private order lists, historical snapshots, authorization and atomic cancellation."""

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from order_helpers import Account, create_account, saved_order
from sqlalchemy import delete, event, select, update
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.http import Application
from app.core.passwords import hash_password
from app.db.session import Database
from app.main import create_app
from app.models import (
    Cart,
    CartItem,
    Inventory,
    Order,
    OrderItem,
    OrderStatus,
    OrderStatusHistory,
    Product,
    ProductStatus,
    Sku,
    User,
    UserRole,
    UserSession,
)
from app.schemas.account_order import AccountOrderQuery
from app.services import account_orders, cart
from app.services.catalog_seed import seed_catalog

pytestmark = pytest.mark.postgres
PATH = "/api/v1/me/orders"


@pytest.fixture(scope="module")
def password_hash() -> str:
    return hash_password("test-password-123")


@pytest.fixture
def account(migrated_database: Database, password_hash: str) -> Account:
    return create_account(migrated_database, password_hash)


@pytest.fixture
def skus(migrated_database: Database) -> list[Sku]:
    with migrated_database.sessions() as session:
        seed_catalog(session, product_count=3)
        session.execute(update(Inventory).values(on_hand=100, reserved=0))
        session.commit()
        return list(session.scalars(select(Sku).order_by(Sku.id)))[1:]


@pytest.fixture
def client(migrated_database: Database, account: Account) -> Iterator[TestClient]:
    settings = Settings(
        database_url=migrated_database.engine.url.render_as_string(hide_password=False)
    )
    with TestClient(create_app(settings), raise_server_exceptions=False) as browser:
        browser.cookies.set("midori_session", account.token)
        assert browser.get("/api/v1/auth/csrf").status_code == 204
        yield browser


def headers(client: TestClient) -> dict[str, str]:
    return {"Origin": "http://testserver", "X-CSRF-Token": client.cookies["csrf_token"]}


def state(database: Database) -> list[list[tuple[object, ...]]]:
    with database.sessions() as session:
        return [
            [
                tuple(row)
                for row in session.execute(
                    select(model.__table__).order_by(*model.__table__.primary_key)
                )
            ]
            for model in (Order, OrderItem, OrderStatusHistory, Inventory, Cart, CartItem)
        ]


def test_list_pages_are_owned_stable_and_contain_no_private_details(
    client: TestClient,
    account: Account,
    password_hash: str,
    skus: list[Sku],
    migrated_database: Database,
) -> None:
    foreign = create_account(migrated_database, password_hash, email="other@example.com")
    when = datetime.now(UTC) - timedelta(hours=1)
    own = [saved_order(migrated_database, account.user.id, skus, created_at=when) for _ in range(5)]
    saved_order(migrated_database, foreign.user.id, skus, created_at=when + timedelta(minutes=5))
    saved_order(migrated_database, None, skus, created_at=when + timedelta(minutes=6))
    before = state(migrated_database)
    for page, expected in (
        (1, [own[4].id, own[3].id]),
        (2, [own[2].id, own[1].id]),
        (3, [own[0].id]),
        (4, []),
    ):
        response = client.get(
            PATH, params={"page": page, "page_size": 2}, headers={"Origin": "http://testserver"}
        )
        assert response.status_code == 200, response.text
        data = response.json()
        assert data["total"] == 5 and data["page"] == page and data["page_size"] == 2
        assert [item["id"] for item in data["items"]] == expected
        for item in data["items"]:
            assert set(item) == {
                "id",
                "public_id",
                "status",
                "created_at",
                "reserved_until",
                "total_quantity",
                "total",
                "currency",
            }
        assert response.headers["Cache-Control"] == "no-store"
        assert {name.strip() for name in response.headers["Vary"].split(",")} >= {
            "Cookie",
            "Origin",
        }
        assert "Set-Cookie" not in response.headers
    assert state(migrated_database) == before


def test_empty_and_far_out_pages_keep_requested_pagination(client: TestClient) -> None:
    for page in (1, 2**53 - 1):
        response = client.get(PATH, params={"page": page, "page_size": 100})
        assert response.status_code == 200
        assert response.json() == {"items": [], "total": 0, "page": page, "page_size": 100}
    assert client.get(PATH).json()["page_size"] == 10


@pytest.mark.parametrize("representation", ["list", "details"])
def test_reads_keep_one_snapshot_during_a_concurrent_commit(
    account: Account,
    skus: list[Sku],
    migrated_database: Database,
    representation: str,
) -> None:
    order = saved_order(migrated_database, account.user.id, skus)
    intercepted = False

    def concurrent_commit(*args: object) -> None:
        nonlocal intercepted
        statement = str(args[2])
        matching = (
            "WITH owned_orders AS" in statement
            if representation == "list"
            else "jsonb_agg" in statement
        )
        if intercepted or not matching:
            return
        intercepted = True
        if representation == "list":
            saved_order(migrated_database, account.user.id, skus)
        else:
            with migrated_database.sessions() as writer:
                account_orders.cancel_account_order(writer, account.token, order.id)

    event.listen(migrated_database.engine, "after_cursor_execute", concurrent_commit)
    try:
        with migrated_database.sessions() as session:
            if representation == "list":
                page = account_orders.list_account_orders(
                    session, account.user.id, AccountOrderQuery()
                )
                assert page.total == 1 and [row.id for row in page.items] == [order.id]
            else:
                detail = account_orders.read_account_order(session, account.user.id, order.id)
                assert detail.status is OrderStatus.NEW
                assert [entry.status for entry in detail.history] == [OrderStatus.NEW]
    finally:
        event.remove(migrated_database.engine, "after_cursor_execute", concurrent_commit)
    assert intercepted


def test_newly_created_api_order_is_visible_only_in_its_account(
    client: TestClient,
    skus: list[Sku],
) -> None:
    sku = skus[0]
    added = client.post(
        "/api/v1/cart/items", headers=headers(client), json={"sku_id": sku.id, "quantity": 1}
    )
    assert added.status_code == 200
    created = client.post(
        "/api/v1/orders",
        headers=headers(client),
        json={
            "client_request_id": str(uuid4()),
            "customer_name": "Анна",
            "phone": "+79141234567",
            "email": None,
            "comment": None,
            "payment_method": "PAY_ON_PICKUP",
            "items": [{"sku_id": sku.id, "quantity": 1}],
        },
    )
    assert created.status_code == 201
    summary = client.get(PATH).json()["items"][0]
    assert summary["public_id"] == created.json()["public_id"]
    detail = client.get(f"{PATH}/{summary['id']}").json()
    assert detail["customer_name"] == "Анна" and detail["email"] is None
    assert len(detail["history"]) == 1 and detail["history"][0]["status"] == "NEW"


@pytest.mark.parametrize(
    "query",
    [
        "page=0",
        "page=-1",
        "page=x",
        "page_size=0",
        "page_size=101",
        "page_size=x",
        "user_id=1",
        "status=NEW",
        "page=9007199254740992",
    ],
)
def test_pagination_rejects_invalid_bounds_and_owner_injection(
    client: TestClient, query: str
) -> None:
    response = client.get(PATH + "?" + query)
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"
    assert "Cookie" in response.headers["Vary"]


@pytest.mark.parametrize("role", list(UserRole))
def test_every_account_role_reads_only_its_own_order(
    client: TestClient,
    account: Account,
    skus: list[Sku],
    migrated_database: Database,
    role: UserRole,
) -> None:
    order = saved_order(migrated_database, account.user.id, skus, status=OrderStatus.READY)
    with migrated_database.sessions.begin() as session:
        session.execute(
            update(User)
            .where(User.id == account.user.id)
            .values(role=role, name="Текущее имя", email="current@example.com")
        )
        session.execute(
            update(Product)
            .where(Product.id.in_([sku.product_id for sku in skus]))
            .values(name="Новое название", status=ProductStatus.ARCHIVED)
        )
        session.execute(
            update(Sku).where(Sku.id.in_([sku.id for sku in skus])).values(price=Decimal("1.00"))
        )
    before = state(migrated_database)
    response = client.get(f"{PATH}/{order.id}")
    assert response.status_code == 200, response.text
    value = response.json()
    assert value["id"] == order.id and value["customer_name"] == "Историческое имя"
    assert value["email"] == "snapshot@example.com"
    assert [item["name"] for item in value["items"]] == [f"Снимок {sku.id}" for sku in skus]
    assert [item["unit_price"] for item in value["items"]] == [f"{sku.price:.2f}" for sku in skus]
    assert [entry["status"] for entry in value["history"]] == ["NEW", "ASSEMBLING", "READY"]
    assert all(set(entry) == {"status", "created_at"} for entry in value["history"])
    for forbidden in (
        "user_id",
        "guest_token_hash",
        "request_hash",
        "client_request_id",
        "actor_user_id",
        "actor_name",
        "Служебное имя",
    ):
        assert forbidden not in response.text
    assert state(migrated_database) == before


@pytest.mark.parametrize("method", ["GET", "POST"])
def test_foreign_guest_unknown_and_malformed_orders_have_one_safe_result(
    client: TestClient,
    account: Account,
    password_hash: str,
    skus: list[Sku],
    migrated_database: Database,
    method: str,
) -> None:
    foreign = create_account(migrated_database, password_hash, email="other@example.com")
    other = saved_order(migrated_database, foreign.user.id, skus)
    guest = saved_order(migrated_database, None, skus)
    with migrated_database.sessions.begin() as session:
        session.execute(
            update(Order).where(Order.id.in_([other.id, guest.id])).values(email=account.user.email)
        )
    before = state(migrated_database)
    errors = []
    for identifier in (
        str(other.id),
        str(guest.id),
        "999999",
        "0",
        "-1",
        "01",
        "abc",
        "9007199254740992",
    ):
        path = f"{PATH}/{identifier}" + ("/cancel" if method == "POST" else "")
        response = client.request(method, path, headers=headers(client))
        assert response.status_code == 404
        errors.append(response.json()["error"])
        assert (
            response.headers["Cache-Control"] == "no-store" and "Cookie" in response.headers["Vary"]
        )
    assert all(
        error == {"code": "ORDER_NOT_FOUND", "message": "Заказ не найден.", "details": {}}
        for error in errors
    )
    assert state(migrated_database) == before


@pytest.mark.parametrize("status", [OrderStatus.NEW, OrderStatus.ASSEMBLING, OrderStatus.READY])
def test_cancellation_releases_only_its_reserve_and_preserves_physical_stock_cart_and_snapshots(
    client: TestClient,
    account: Account,
    skus: list[Sku],
    migrated_database: Database,
    status: OrderStatus,
) -> None:
    order = saved_order(migrated_database, account.user.id, skus, status=status)
    other = saved_order(migrated_database, account.user.id, skus)
    with migrated_database.sessions() as session:
        cart.add_item(session, cart.CartOwner(user_id=account.user.id), skus[0].id, 1)
    before = client.get(f"{PATH}/{order.id}").json()
    response = client.post(f"{PATH}/{order.id}/cancel", headers=headers(client))
    assert response.status_code == 200, response.text
    cancelled = response.json()
    assert cancelled["status"] == "CANCELLED" and cancelled["reserved_until"] is None
    assert cancelled["items"] == before["items"] and cancelled["total"] == before["total"]
    assert (
        cancelled["history"][:-1] == before["history"]
        and cancelled["history"][-1]["status"] == "CANCELLED"
    )
    with migrated_database.sessions() as session:
        assert all(
            (row.on_hand, row.reserved) == (100, 2)
            for row in session.scalars(
                select(Inventory).where(Inventory.sku_id.in_([sku.id for sku in skus]))
            )
        )
        assert session.get(Order, other.id).status is OrderStatus.NEW  # type: ignore[union-attr]
        assert session.scalar(select(CartItem.quantity)) == 1
    committed = state(migrated_database)
    repeated = client.post(f"{PATH}/{order.id}/cancel", headers=headers(client))
    assert (
        repeated.status_code == 409 and repeated.json()["error"]["code"] == "ORDER_STATE_CONFLICT"
    )
    assert state(migrated_database) == committed


@pytest.mark.parametrize(
    "status", [OrderStatus.COMPLETED, OrderStatus.CANCELLED, OrderStatus.EXPIRED]
)
def test_terminal_orders_cannot_change_or_release_inventory_again(
    client: TestClient,
    account: Account,
    skus: list[Sku],
    migrated_database: Database,
    status: OrderStatus,
) -> None:
    order = saved_order(migrated_database, account.user.id, skus, status=status)
    before = state(migrated_database)
    response = client.post(f"{PATH}/{order.id}/cancel", headers=headers(client))
    assert response.status_code == 409
    assert response.json()["error"]["details"] == {"current_status": status.value}
    assert state(migrated_database) == before


def test_past_deadline_commits_expiration_before_cancellation_conflict(
    client: TestClient, account: Account, skus: list[Sku], migrated_database: Database
) -> None:
    order = saved_order(
        migrated_database, account.user.id, skus, created_at=datetime.now(UTC) - timedelta(days=2)
    )
    before = state(migrated_database)
    response = client.post(f"{PATH}/{order.id}/cancel", headers=headers(client))
    assert (
        response.status_code == 409
        and response.json()["error"]["details"]["current_status"] == "EXPIRED"
    )
    assert state(migrated_database) != before
    with migrated_database.sessions() as session:
        current = session.get(Order, order.id)
        assert current is not None and current.status is OrderStatus.EXPIRED
        assert all(row.reserved == 0 for row in session.scalars(select(Inventory)))


@pytest.mark.parametrize(
    "payload", [{"status": "CANCELLED"}, {"user_id": 1}, {"reason": "x"}, [], "invalid"]
)
def test_cancellation_accepts_no_business_fields(
    client: TestClient,
    account: Account,
    skus: list[Sku],
    migrated_database: Database,
    payload: object,
) -> None:
    order = saved_order(migrated_database, account.user.id, skus)
    before = state(migrated_database)
    assert (
        client.post(f"{PATH}/{order.id}/cancel", headers=headers(client), json=payload).status_code
        == 422
    )
    assert state(migrated_database) == before


@pytest.mark.parametrize("body", ["null", "{}"])
def test_empty_json_bodies_are_accepted_without_changing_the_command(
    client: TestClient,
    account: Account,
    skus: list[Sku],
    migrated_database: Database,
    body: str,
) -> None:
    order = saved_order(migrated_database, account.user.id, skus)
    response = client.post(
        f"{PATH}/{order.id}/cancel",
        headers={**headers(client), "Content-Type": "application/json"},
        content=body,
    )
    assert response.status_code == 200 and response.json()["status"] == "CANCELLED"


@pytest.mark.parametrize("corruption", ["missing", "insufficient"])
def test_inconsistent_reservations_fail_without_releasing_other_skus(
    client: TestClient,
    account: Account,
    skus: list[Sku],
    migrated_database: Database,
    corruption: str,
) -> None:
    order = saved_order(migrated_database, account.user.id, skus)
    with migrated_database.sessions.begin() as session:
        if corruption == "missing":
            session.execute(delete(Inventory).where(Inventory.sku_id == skus[1].id))
        else:
            session.execute(
                update(Inventory).where(Inventory.sku_id == skus[1].id).values(reserved=1)
            )
    before = state(migrated_database)
    response = client.post(f"{PATH}/{order.id}/cancel", headers=headers(client))
    assert response.status_code == 500
    assert state(migrated_database) == before


@pytest.mark.parametrize("failure", ["inventory", "history", "response", "commit"])
def test_cancellation_rolls_back_every_write_before_returning_success(
    client: TestClient,
    account: Account,
    skus: list[Sku],
    migrated_database: Database,
    monkeypatch: pytest.MonkeyPatch,
    failure: str,
) -> None:
    order = saved_order(migrated_database, account.user.id, skus)
    before = state(migrated_database)
    assert isinstance(client.app, Application)
    engine = client.app.state.database.engine

    def fail_sql(*args: object) -> None:
        statement = str(args[2])
        if (failure == "inventory" and statement.startswith("UPDATE inventory")) or (
            failure == "history" and statement.startswith("INSERT INTO order_status_history")
        ):
            raise RuntimeError("synthetic write failure")

    def fail_commit(session: Session) -> None:
        if failure == "commit" and session.bind is engine:
            raise RuntimeError("synthetic commit failure")

    def fail_response(*args: object) -> None:
        raise RuntimeError("synthetic response failure")

    if failure == "response":
        monkeypatch.setattr(account_orders, "read_account_order", fail_response)
    event.listen(engine, "before_cursor_execute", fail_sql)
    event.listen(Session, "before_commit", fail_commit)
    try:
        response = client.post(f"{PATH}/{order.id}/cancel", headers=headers(client))
    finally:
        event.remove(engine, "before_cursor_execute", fail_sql)
        event.remove(Session, "before_commit", fail_commit)
    assert response.status_code == 500
    assert state(migrated_database) == before
    assert response.headers["Cache-Control"] == "no-store" and "Cookie" in response.headers["Vary"]


@pytest.mark.parametrize("access", ["guest", "revoked", "expired", "blocked", "csrf"])
def test_invalid_access_does_not_read_or_cancel_private_orders(
    client: TestClient, account: Account, skus: list[Sku], migrated_database: Database, access: str
) -> None:
    order = saved_order(migrated_database, account.user.id, skus)
    mutation = headers(client)
    if access == "guest":
        client.cookies.clear()
        assert client.get("/api/v1/auth/csrf").status_code == 204
        mutation = headers(client)
    elif access != "csrf":
        with migrated_database.sessions.begin() as session:
            if access == "revoked":
                for record in session.scalars(select(UserSession)):
                    session.delete(record)
            elif access == "expired":
                session.execute(
                    update(UserSession).values(
                        created_at=datetime.now(UTC) - timedelta(days=2),
                        expires_at=datetime.now(UTC) - timedelta(days=1),
                    )
                )
            else:
                session.execute(
                    update(User).where(User.id == account.user.id).values(is_blocked=True)
                )
    before = state(migrated_database)
    if access == "csrf":
        mutation = {}
    else:
        for path in (PATH, f"{PATH}/{order.id}"):
            response = client.get(path)
            assert response.status_code == (403 if access == "blocked" else 401)
            assert "Историческое имя" not in response.text and "Cookie" in response.headers["Vary"]
    response = client.post(f"{PATH}/{order.id}/cancel", headers=mutation)
    assert response.status_code == (403 if access in {"blocked", "csrf"} else 401)
    assert state(migrated_database) == before
