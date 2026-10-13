"""Atomic creation, live prices, immutable snapshots and owner-safe retries."""

import json
import logging
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from uuid import UUID, uuid4

import httpx2 as httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event, func, select, update
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.http import Application
from app.core.logging import JsonFormatter
from app.core.passwords import hash_password
from app.core.session_tokens import generate_session_token, hash_session_token
from app.db.session import Database
from app.main import create_app
from app.models import (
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
    UserSession,
)
from app.schemas.order import CreateOrderRequest
from app.services import order_tracking, orders
from app.services.catalog_seed import seed_catalog

pytestmark = pytest.mark.postgres
PATH = "/api/v1/orders"


@pytest.fixture(scope="module")
def password_hash() -> str:
    return hash_password("test-password-123")


@pytest.fixture
def skus(migrated_database: Database) -> list[Sku]:
    with migrated_database.sessions() as session:
        seed_catalog(session, product_count=3)
        return list(session.scalars(select(Sku).order_by(Sku.id)))


@pytest.fixture
def client(migrated_database: Database, skus: list[Sku]) -> Iterator[TestClient]:
    settings = Settings(
        database_url=migrated_database.engine.url.render_as_string(hide_password=False)
    )
    with TestClient(create_app(settings), raise_server_exceptions=False) as browser:
        assert browser.get("/api/v1/auth/csrf").status_code == 204
        yield browser


def headers(client: TestClient) -> dict[str, str]:
    return {"Origin": "http://testserver", "X-CSRF-Token": client.cookies["csrf_token"]}


def prepare(client: TestClient, skus: list[Sku], quantity: int = 1) -> dict[str, object]:
    for sku in skus:
        response = client.post(
            "/api/v1/cart/items",
            headers=headers(client),
            json={"sku_id": sku.id, "quantity": quantity},
        )
        assert response.status_code == 200, response.text
    return dict(
        client_request_id=str(uuid4()),
        customer_name=" Анна Соколова ",
        phone="+7 (914) 123-45-67",
        email=" ANNA@EXAMPLE.COM ",
        comment=" Без пакета ",
        payment_method="PAY_ON_PICKUP",
        items=[{"sku_id": sku.id, "quantity": quantity} for sku in skus],
    )


def snapshot(database: Database) -> list[list[tuple[object, ...]]]:
    with database.sessions() as session:
        return [
            [
                tuple(row)
                for row in session.execute(
                    select(model.__table__).order_by(*model.__table__.primary_key)
                )
            ]
            for model in (Order, OrderItem, OrderStatusHistory, CartItem, Inventory)
        ]


@pytest.mark.parametrize("account", [False, True])
def test_creation_commits_snapshots_reservation_and_cart_clear(
    client: TestClient,
    migrated_database: Database,
    skus: list[Sku],
    account: bool,
    password_hash: str,
) -> None:
    user_id = None
    if account:
        token = generate_session_token()
        with migrated_database.sessions.begin() as session:
            user = User(name="Профиль", email="profile@example.com", password_hash=password_hash)
            session.add(user)
            session.flush()
            user_id = user.id
            session.add(
                UserSession(
                    user_id=user.id,
                    token_hash=hash_session_token(token),
                    expires_at=datetime.now(UTC) + timedelta(hours=1),
                )
            )
        client.cookies.set("midori_session", token)
        assert client.get("/api/v1/auth/csrf").status_code == 204
    body = prepare(client, skus[1:], 2)
    with migrated_database.sessions() as session:
        before = {
            row.sku_id: (row.on_hand, row.reserved) for row in session.scalars(select(Inventory))
        }
    response = client.post(PATH, headers=headers(client), json=body)
    assert response.status_code == 201, response.text
    public_id = UUID(response.json()["public_id"])
    assert public_id.version == 4 and public_id != UUID(str(body["client_request_id"]))
    with migrated_database.sessions() as session:
        order = session.scalar(select(Order))
        assert order is not None and order.public_id == public_id and order.user_id == user_id
        assert (order.guest_token_hash is None) == account
        assert (order.customer_name, order.phone, order.email, order.comment) == (
            "Анна Соколова",
            "+79141234567",
            "anna@example.com",
            "Без пакета",
        )
        assert order.status is OrderStatus.NEW and order.total_quantity == 4
        assert order.total == sum((sku.price * 2 for sku in skus[1:]), Decimal("0.00"))
        assert (
            order.reserved_until is not None
            and order.reserved_until - order.created_at == timedelta(hours=24)
        )
        assert [(item.article, item.unit_price) for item in order.items] == [
            (sku.sku, sku.price) for sku in skus[1:]
        ]
        assert len(order.history) == 1 and order.history[0].status is OrderStatus.NEW
        assert session.scalar(select(func.count()).select_from(CartItem)) == 0
        for row in session.scalars(select(Inventory)):
            assert row.on_hand == before[row.sku_id][0]
            assert row.reserved == before[row.sku_id][1] + (
                2 if row.sku_id in {s.id for s in skus[1:]} else 0
            )
    assert client.get("/api/v1/cart").json()["items"] == []


def test_retry_after_cart_refill_does_not_consume_new_cart_or_reserve_twice(
    client: TestClient, migrated_database: Database, skus: list[Sku]
) -> None:
    body = prepare(client, [skus[1]])
    first = client.post(PATH, headers=headers(client), json=body)
    assert first.status_code == 201
    prepare(client, [skus[2]], 2)
    before = snapshot(migrated_database)
    replay = client.post(PATH, headers=headers(client), json=body)
    assert replay.status_code == 200 and replay.json() == first.json()
    assert snapshot(migrated_database) == before
    changed = client.post(PATH, headers=headers(client), json={**body, "comment": "Изменён"})
    assert changed.status_code == 409 and changed.json()["error"]["code"] == "IDEMPOTENCY_CONFLICT"
    assert snapshot(migrated_database) == before
    assert isinstance(client.app, Application)
    settings = client.app.state.settings
    with TestClient(create_app(settings)) as stranger:
        assert stranger.get("/api/v1/auth/csrf").status_code == 204
        hidden = stranger.post(PATH, headers=headers(stranger), json=body)
        assert hidden.status_code == 404 and hidden.json()["error"]["code"] == "ORDER_NOT_FOUND"


@pytest.mark.parametrize("change", ["cart", "empty", "stock", "hidden", "price"])
def test_creation_rechecks_saved_cart_catalog_and_live_price(
    client: TestClient, migrated_database: Database, skus: list[Sku], change: str
) -> None:
    sku = skus[1]
    body = prepare(client, [sku], 2)
    if change == "cart":
        client.patch(f"/api/v1/cart/items/{sku.id}", headers=headers(client), json={"quantity": 1})
    elif change == "empty":
        client.delete("/api/v1/cart", headers=headers(client))
    else:
        with migrated_database.sessions.begin() as session:
            if change == "stock":
                session.execute(
                    update(Inventory)
                    .where(Inventory.sku_id == sku.id)
                    .values(on_hand=1, reserved=0)
                )
            elif change == "hidden":
                session.execute(
                    update(Product)
                    .where(Product.id == sku.product_id)
                    .values(status=ProductStatus.ARCHIVED)
                )
            else:
                session.execute(update(Sku).where(Sku.id == sku.id).values(price=Decimal("123.45")))
    before = snapshot(migrated_database)
    response = client.post(PATH, headers=headers(client), json=body)
    if change == "price":
        assert response.status_code == 201
        with migrated_database.sessions() as session:
            assert session.scalar(select(Order.total)) == Decimal("246.90")
    else:
        assert response.status_code == 409, response.text
        assert (
            response.json()["error"]["code"]
            == {
                "cart": "CART_CHANGED",
                "empty": "CART_CHANGED",
                "stock": "QUANTITY_CONFLICT",
                "hidden": "SKU_UNAVAILABLE",
            }[change]
        )
        assert snapshot(migrated_database) == before


@pytest.mark.parametrize("failure", ["second_item", "history", "commit"])
def test_failures_roll_back_every_reservation_snapshot_and_cart_item(
    client: TestClient, migrated_database: Database, skus: list[Sku], failure: str
) -> None:
    body = prepare(client, skus[1:], 2)
    before = snapshot(migrated_database)
    assert isinstance(client.app, Application)
    engine = client.app.state.database.engine
    calls = 0

    def fail_sql(*args: object) -> None:
        nonlocal calls
        statement = str(args[2])
        if failure == "history" and statement.startswith("INSERT INTO order_status_history"):
            raise RuntimeError("synthetic history failure")
        if failure == "second_item" and statement.startswith("UPDATE inventory"):
            calls += 1
            if calls == 2:
                raise RuntimeError("synthetic reservation failure")

    def fail_commit(session: Session) -> None:
        if failure == "commit" and session.bind is engine:
            raise RuntimeError("synthetic commit failure")

    event.listen(engine, "before_cursor_execute", fail_sql)
    event.listen(Session, "before_commit", fail_commit)
    try:
        response = client.post(PATH, headers=headers(client), json=body)
    finally:
        event.remove(engine, "before_cursor_execute", fail_sql)
        event.remove(Session, "before_commit", fail_commit)
    assert response.status_code == 500, response.text
    assert snapshot(migrated_database) == before
    assert client.post(PATH, headers=headers(client), json=body).status_code == 201


def test_creation_requires_csrf_and_does_not_fall_back_from_invalid_account(
    client: TestClient, migrated_database: Database, skus: list[Sku]
) -> None:
    body = prepare(client, [skus[1]])
    before = snapshot(migrated_database)
    assert client.post(PATH, json=body).status_code == 403
    client.cookies.set("midori_session", generate_session_token())
    assert client.get("/api/v1/auth/csrf").status_code == 204
    assert client.post(PATH, headers=headers(client), json=body).status_code == 401
    assert snapshot(migrated_database) == before


def test_public_tracking_is_anonymous_and_uses_only_historical_public_snapshots(
    client: TestClient, migrated_database: Database, skus: list[Sku]
) -> None:
    body = prepare(client, [skus[1]], 2)
    created = client.post(PATH, headers=headers(client), json=body)
    assert created.status_code == 201
    public_id = created.json()["public_id"]
    with migrated_database.sessions.begin() as session:
        session.execute(
            update(Product)
            .where(Product.id == skus[1].product_id)
            .values(name="Новое имя", status=ProductStatus.ARCHIVED)
        )
        session.execute(update(Sku).where(Sku.id == skus[1].id).values(price=Decimal("5.00")))
    client.cookies.clear()
    client.cookies.set("midori_session", "invalid")
    response = client.get(PATH + "/public/" + public_id)
    assert response.status_code == 200, response.text
    public = response.json()
    assert set(public) == {
        "public_id",
        "status",
        "created_at",
        "reserved_until",
        "items",
        "total_quantity",
        "total",
        "currency",
    }
    assert set(public["items"][0]) == {"name", "quantity", "unit_price", "line_total"}
    assert public["items"][0]["name"] != "Новое имя"
    assert public["items"][0]["unit_price"] == f"{skus[1].price:.2f}"
    for secret in (
        "Анна",
        "79141234567",
        "anna@example.com",
        "Без пакета",
        str(body["client_request_id"]),
    ):
        assert secret not in response.text


@pytest.mark.parametrize(
    "identifier",
    [
        "not-a-uuid",
        "1",
        "00000000-0000-0000-0000-000000000000",
        "30000000-0000-4000-8000-000000000001",
    ],
)
def test_public_unknown_and_invalid_ids_have_the_same_safe_error(
    client: TestClient, identifier: str
) -> None:
    response = client.get(PATH + "/public/" + identifier)
    assert response.status_code == 404
    assert response.json()["error"] == {
        "code": "ORDER_NOT_FOUND",
        "message": "Заказ не найден.",
        "details": {},
    }


def test_lost_http_response_replays_the_committed_order_without_second_reservation(
    client: TestClient, migrated_database: Database, skus: list[Sku]
) -> None:
    body = prepare(client, [skus[1]])

    def lose_response(request: httpx.Request) -> httpx.Response:
        result = client.request(
            request.method, str(request.url), headers=dict(request.headers), content=request.content
        )
        assert result.status_code == 201
        raise httpx.ReadError("synthetic lost response", request=request)

    with (
        httpx.Client(
            transport=httpx.MockTransport(lose_response),
            base_url="http://testserver",
            cookies=httpx.Cookies(client.cookies),
        ) as unreliable,
        pytest.raises(httpx.ReadError),
    ):
        unreliable.post(PATH, headers=headers(client), json=body)
    before = snapshot(migrated_database)
    response = client.post(PATH, headers=headers(client), json=body)
    assert response.status_code == 200
    assert snapshot(migrated_database) == before
    assert client.get(PATH + "/public/" + response.json()["public_id"]).status_code == 200


@pytest.mark.parametrize("failure", [False, True])
def test_tracking_headers_and_operational_logs_protect_the_public_link(
    client: TestClient,
    skus: list[Sku],
    caplog: pytest.LogCaptureFixture,
    monkeypatch: pytest.MonkeyPatch,
    failure: bool,
) -> None:
    body = prepare(client, [skus[1]])
    created = client.post(PATH, headers=headers(client), json=body)
    public_id = created.json()["public_id"]
    caplog.clear()
    caplog.set_level(logging.INFO, logger="midori.requests")

    def fail(*args: object) -> None:
        raise RuntimeError("synthetic failure")

    if failure:
        monkeypatch.setattr(order_tracking, "read_public_order", fail)
    response = client.get(PATH + "/public/" + public_id + "?private-query=secret")
    assert response.status_code == (500 if failure else 200)
    assert response.headers["Cache-Control"] == "no-store"
    assert response.headers["Referrer-Policy"] == "same-origin"
    assert response.headers["X-Robots-Tag"] == "noindex, nofollow"
    entries = [
        json.loads(JsonFormatter().format(record))
        for record in caplog.records
        if record.name == "midori.requests"
    ]
    assert len(entries) == 1 and entries[0]["route"] == "/orders/public/{public_id}"
    encoded = json.dumps(entries)
    assert public_id not in encoded and "private-query" not in encoded and "secret" not in encoded


@pytest.mark.parametrize("changed", [False, True])
def test_unique_constraint_backstop_rolls_back_candidate_and_preserves_new_cart(
    client: TestClient,
    migrated_database: Database,
    skus: list[Sku],
    monkeypatch: pytest.MonkeyPatch,
    changed: bool,
) -> None:
    body = prepare(client, [skus[1]])
    first = client.post(PATH, headers=headers(client), json=body)
    assert first.status_code == 201
    prepare(client, [skus[1]])
    before = snapshot(migrated_database)
    lookup = orders.existing_order
    first_lookup = True

    def miss_once(session: Session, data: CreateOrderRequest) -> Order | None:
        nonlocal first_lookup
        if first_lookup:
            first_lookup = False
            return None
        return lookup(session, data)

    monkeypatch.setattr(orders, "existing_order", miss_once)
    repeated = {**body, "comment": "Изменён"} if changed else body
    response = client.post(PATH, headers=headers(client), json=repeated)
    assert response.status_code == (409 if changed else 200), response.text
    if not changed:
        assert response.json() == first.json()
    assert snapshot(migrated_database) == before
