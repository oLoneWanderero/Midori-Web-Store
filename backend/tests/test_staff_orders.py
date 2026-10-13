"""Staff queue, legal transitions, sale ledger and atomic failure behavior."""

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient
from order_helpers import Account, create_account, saved_order
from sqlalchemy import event, select, update
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.http import Application
from app.core.passwords import hash_password
from app.db.session import Database
from app.main import create_app
from app.models import (
    Inventory,
    Order,
    OrderStatus,
    OrderStatusHistory,
    PaymentStatus,
    Product,
    ProductStatus,
    Sku,
    StockMovement,
    User,
    UserRole,
    UserSession,
)
from app.schemas.staff_order import StaffOrderCommand
from app.services import staff_orders
from app.services.catalog_seed import seed_catalog

pytestmark = pytest.mark.postgres
PATH = "/api/v1/staff/orders"


@pytest.fixture(scope="module")
def password_hash() -> str:
    return hash_password("test-password-123")


@pytest.fixture
def staff(migrated_database: Database, password_hash: str) -> Account:
    return create_account(migrated_database, password_hash, role=UserRole.STAFF)


@pytest.fixture
def skus(migrated_database: Database) -> list[Sku]:
    with migrated_database.sessions() as session:
        seed_catalog(session, product_count=3)
        session.execute(update(Inventory).values(on_hand=100, reserved=0))
        session.commit()
        return list(session.scalars(select(Sku).order_by(Sku.id)))[1:]


@pytest.fixture
def client(migrated_database: Database, staff: Account) -> Iterator[TestClient]:
    settings = Settings(
        database_url=migrated_database.engine.url.render_as_string(hide_password=False)
    )
    with TestClient(create_app(settings), raise_server_exceptions=False) as browser:
        browser.cookies.set("midori_session", staff.token)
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
            for model in (Order, OrderStatusHistory, Inventory, StockMovement)
        ]


def test_staff_queue_filters_and_paginates_guest_and_account_orders_without_contacts(
    client: TestClient, staff: Account, skus: list[Sku], migrated_database: Database
) -> None:
    now = datetime.now(UTC) - timedelta(hours=1)
    orders = [
        saved_order(
            migrated_database,
            staff.user.id if index % 2 else None,
            skus,
            status=status,
            created_at=now,
        )
        for index, status in enumerate(
            (OrderStatus.NEW, OrderStatus.READY, OrderStatus.READY, OrderStatus.CANCELLED)
        )
    ]
    before = state(migrated_database)
    for page, ids in ((1, [orders[2].id]), (2, [orders[1].id]), (3, [])):
        response = client.get(PATH, params={"status": "READY", "page": page, "page_size": 1})
        assert response.status_code == 200, response.text
        value = response.json()
        assert value["total"] == 2 and [item["id"] for item in value["items"]] == ids
        for item in value["items"]:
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
        assert (
            response.headers["Cache-Control"] == "no-store" and "Cookie" in response.headers["Vary"]
        )
    assert client.get(PATH).json()["total"] == 4
    assert state(migrated_database) == before


@pytest.mark.parametrize("role", [UserRole.STAFF, UserRole.ADMIN])
def test_staff_details_use_snapshots_and_expose_only_workflow_fields(
    client: TestClient, staff: Account, skus: list[Sku], migrated_database: Database, role: UserRole
) -> None:
    order = saved_order(migrated_database, None, skus, status=OrderStatus.READY)
    with migrated_database.sessions.begin() as session:
        session.execute(update(User).where(User.id == staff.user.id).values(role=role))
        session.execute(
            update(Product)
            .where(Product.id.in_([sku.product_id for sku in skus]))
            .values(name="Новое имя", status=ProductStatus.ARCHIVED)
        )
        session.execute(
            update(Sku).where(Sku.id.in_([sku.id for sku in skus])).values(price=Decimal("1.00"))
        )
    response = client.get(f"{PATH}/{order.id}")
    assert response.status_code == 200, response.text
    data = response.json()
    assert data["customer_name"] == "Историческое имя"
    assert (
        data["available_actions"] == ["complete", "cancel"] and data["payment_status"] == "UNPAID"
    )
    assert [item["sku_id"] for item in data["items"]] == [sku.id for sku in skus]
    assert [item["article"] for item in data["items"]] == [sku.sku for sku in skus]
    assert [item["unit_price"] for item in data["items"]] == [f"{sku.price:.2f}" for sku in skus]
    assert [entry["status"] for entry in data["history"]] == ["NEW", "ASSEMBLING", "READY"]
    assert all(
        set(entry) == {"id", "status", "created_at", "actor_type", "actor_name"}
        for entry in data["history"]
    )
    for secret in (
        "guest_token_hash",
        "request_hash",
        "client_request_id",
        "actor_user_id",
        "password_hash",
    ):
        assert secret not in response.text


def test_workflow_records_payment_and_one_sale_per_sku_only_after_issuance(
    client: TestClient, staff: Account, skus: list[Sku], migrated_database: Database
) -> None:
    order = saved_order(migrated_database, None, skus)
    saved_order(migrated_database, None, skus)
    first = client.get(f"{PATH}/{order.id}").json()
    assert first["available_actions"] == ["start-assembling", "cancel"]
    for action, expected in (
        ("start-assembling", "ASSEMBLING"),
        ("mark-ready", "READY"),
        ("complete", "COMPLETED"),
    ):
        response = client.post(f"{PATH}/{order.id}/{action}", headers=headers(client))
        assert response.status_code == 200, response.text
        data = response.json()
        assert data["status"] == expected and data["items"] == first["items"]
        assert data["history"][-1]["actor_type"] == "STAFF"
        with migrated_database.sessions() as session:
            current = session.get(Order, order.id)
            assert current is not None
            stocks = list(
                session.scalars(
                    select(Inventory).where(Inventory.sku_id.in_([sku.id for sku in skus]))
                )
            )
            if action == "complete":
                assert (
                    current.payment_status is PaymentStatus.PAID and current.reserved_until is None
                )
                assert data["available_actions"] == []
                assert all((row.on_hand, row.reserved) == (98, 2) for row in stocks)
            else:
                assert all((row.on_hand, row.reserved) == (100, 4) for row in stocks)
                assert session.scalar(select(StockMovement.id)) is None
                if action == "mark-ready":
                    assert current.reserved_until is not None
                    assert current.reserved_until - current.updated_at == timedelta(hours=48)
    with migrated_database.sessions() as session:
        sales = list(session.scalars(select(StockMovement).order_by(StockMovement.sku_id)))
        assert len(sales) == len(skus)
        assert [(row.sku_id, row.quantity, row.order_id, row.actor_user_id) for row in sales] == [
            (sku.id, -2, order.id, staff.user.id) for sku in skus
        ]
    committed = state(migrated_database)
    repeated = client.post(f"{PATH}/{order.id}/complete", headers=headers(client))
    assert repeated.status_code == 409 and state(migrated_database) == committed


@pytest.mark.parametrize("status", [OrderStatus.NEW, OrderStatus.ASSEMBLING, OrderStatus.READY])
def test_staff_cancel_releases_reservation_without_sale_or_physical_movement(
    client: TestClient, skus: list[Sku], migrated_database: Database, status: OrderStatus
) -> None:
    order = saved_order(migrated_database, None, skus, status=status)
    response = client.post(f"{PATH}/{order.id}/cancel", headers=headers(client), json={})
    assert response.status_code == 200, response.text
    assert response.json()["status"] == "CANCELLED" and response.json()["available_actions"] == []
    with migrated_database.sessions() as session:
        assert all(
            (row.on_hand, row.reserved) == (100, 0)
            for row in session.scalars(
                select(Inventory).where(Inventory.sku_id.in_([sku.id for sku in skus]))
            )
        )
        assert session.scalar(select(StockMovement.id)) is None


INVALID_TRANSITIONS = [
    (status, command)
    for status in OrderStatus
    for command in StaffOrderCommand
    if not (
        (
            command is StaffOrderCommand.CANCEL
            and status in {OrderStatus.NEW, OrderStatus.ASSEMBLING, OrderStatus.READY}
        )
        or (
            command is not StaffOrderCommand.CANCEL
            and staff_orders.COMMAND_STATES[command][0] is status
        )
    )
]


@pytest.mark.parametrize(("status", "command"), INVALID_TRANSITIONS)
def test_invalid_or_repeated_commands_leave_all_business_data_unchanged(
    client: TestClient,
    skus: list[Sku],
    migrated_database: Database,
    status: OrderStatus,
    command: StaffOrderCommand,
) -> None:
    order = saved_order(migrated_database, None, skus, status=status)
    before = state(migrated_database)
    response = client.post(f"{PATH}/{order.id}/{command.value}", headers=headers(client))
    assert response.status_code == 409
    assert response.json()["error"]["details"] == {"current_status": status.value}
    assert state(migrated_database) == before


@pytest.mark.parametrize("command", list(StaffOrderCommand))
def test_any_command_commits_expiration_before_returning_conflict(
    client: TestClient, skus: list[Sku], migrated_database: Database, command: StaffOrderCommand
) -> None:
    order = saved_order(
        migrated_database, None, skus, created_at=datetime.now(UTC) - timedelta(days=2)
    )
    before = client.get(f"{PATH}/{order.id}").json()
    assert before["status"] == "NEW" and before["available_actions"] == []
    response = client.post(f"{PATH}/{order.id}/{command.value}", headers=headers(client))
    assert response.status_code == 409 and response.json()["error"]["details"] == {
        "current_status": "EXPIRED"
    }
    after = client.get(f"{PATH}/{order.id}").json()
    assert after["status"] == "EXPIRED" and after["reserved_until"] is None
    assert (
        after["history"][-1]["actor_type"] == "SYSTEM"
        and after["history"][-1]["actor_name"] is None
    )
    with migrated_database.sessions() as session:
        assert all(
            (row.on_hand, row.reserved) == (100, 0)
            for row in session.scalars(
                select(Inventory).where(Inventory.sku_id.in_([sku.id for sku in skus]))
            )
        )
        assert session.scalar(select(StockMovement.id)) is None
    committed = state(migrated_database)
    assert (
        client.post(f"{PATH}/{order.id}/{command.value}", headers=headers(client)).status_code
        == 409
    )
    assert state(migrated_database) == committed


@pytest.mark.parametrize("failure", ["inventory", "sale", "history", "response", "commit"])
def test_mid_issuance_failure_rolls_back_stock_payment_sale_history_and_status(
    client: TestClient,
    skus: list[Sku],
    migrated_database: Database,
    monkeypatch: pytest.MonkeyPatch,
    failure: str,
) -> None:
    order = saved_order(migrated_database, None, skus, status=OrderStatus.READY)
    before = state(migrated_database)
    assert isinstance(client.app, Application)
    engine = client.app.state.database.engine

    def fail_sql(*args: object) -> None:
        statement = str(args[2])
        if (failure == "inventory" and statement.startswith("UPDATE inventory")) or (
            failure == "history" and statement.startswith("INSERT INTO order_status_history")
        ):
            raise RuntimeError("synthetic issuance failure")

    def fail_after_sale(*args: object) -> None:
        if failure == "sale" and str(args[2]).startswith("INSERT INTO stock_movements"):
            raise RuntimeError("synthetic sale failure")

    def fail_commit(session: Session) -> None:
        if failure == "commit" and session.bind is engine:
            raise RuntimeError("synthetic commit failure")

    def fail_response(*args: object) -> None:
        raise RuntimeError("synthetic response failure")

    if failure == "response":
        monkeypatch.setattr(staff_orders, "read_staff_order", fail_response)
    event.listen(engine, "before_cursor_execute", fail_sql)
    event.listen(engine, "after_cursor_execute", fail_after_sale)
    event.listen(Session, "before_commit", fail_commit)
    try:
        response = client.post(f"{PATH}/{order.id}/complete", headers=headers(client))
    finally:
        event.remove(engine, "before_cursor_execute", fail_sql)
        event.remove(engine, "after_cursor_execute", fail_after_sale)
        event.remove(Session, "before_commit", fail_commit)
    assert response.status_code == 500, response.text
    assert response.headers["Cache-Control"] == "no-store" and "Cookie" in response.headers["Vary"]
    assert state(migrated_database) == before


@pytest.mark.parametrize("access", ["guest", "customer", "blocked", "revoked", "csrf"])
def test_untrusted_access_cannot_read_contacts_or_expire_or_complete_orders(
    client: TestClient, staff: Account, skus: list[Sku], migrated_database: Database, access: str
) -> None:
    order = saved_order(
        migrated_database, None, skus, created_at=datetime.now(UTC) - timedelta(days=2)
    )
    mutation = headers(client)
    if access == "guest":
        client.cookies.clear()
        assert client.get("/api/v1/auth/csrf").status_code == 204
        mutation = headers(client)
    else:
        with migrated_database.sessions.begin() as session:
            if access == "customer":
                session.execute(
                    update(User).where(User.id == staff.user.id).values(role=UserRole.CUSTOMER)
                )
            elif access == "blocked":
                session.execute(
                    update(User).where(User.id == staff.user.id).values(is_blocked=True)
                )
            elif access == "revoked":
                for record in session.scalars(
                    select(UserSession).where(UserSession.user_id == staff.user.id)
                ):
                    session.delete(record)
    before = state(migrated_database)
    if access == "csrf":
        mutation = {}
    else:
        for path in (PATH, f"{PATH}/{order.id}"):
            response = client.get(path)
            assert response.status_code == (401 if access in {"guest", "revoked"} else 403)
            assert "Историческое имя" not in response.text
    assert client.post(f"{PATH}/{order.id}/complete", headers=mutation).status_code == (
        401 if access in {"guest", "revoked"} else 403
    )
    assert state(migrated_database) == before


@pytest.mark.parametrize("query", ["status=INVALID", "page=0", "page_size=101", "user_id=1"])
def test_queue_rejects_invalid_filters(client: TestClient, query: str) -> None:
    assert client.get(PATH + "?" + query).status_code == 422


def test_unknown_ids_and_nonempty_command_bodies_do_not_change_an_order(
    client: TestClient, skus: list[Sku], migrated_database: Database
) -> None:
    order = saved_order(migrated_database, None, skus)
    before = state(migrated_database)
    for identifier in ("0", "unknown", "999999", "9007199254740992"):
        assert client.get(f"{PATH}/{identifier}").status_code == 404
        assert (
            client.post(f"{PATH}/{identifier}/cancel", headers=headers(client)).status_code == 404
        )
    for command in StaffOrderCommand:
        assert (
            client.post(
                f"{PATH}/{order.id}/{command.value}",
                headers=headers(client),
                json={"status": "COMPLETED"},
            ).status_code
            == 422
        )
    assert (
        client.patch(
            f"{PATH}/{order.id}", headers=headers(client), json={"status": "COMPLETED"}
        ).status_code
        == 405
    )
    assert state(migrated_database) == before
