"""Physical-stock commands, audit snapshots, reservation guards and rollback."""

from typing import Any

import pytest
from catalog_test_helpers import CatalogContext
from sqlalchemy import event, select, update
from sqlalchemy.orm import Session

from app.core.http import Application
from app.models import Inventory, Sku, StockMovement, User
from app.services import staff_inventory

pytestmark = pytest.mark.postgres
ROOT = "/api/v1/staff/inventory"


def test_receipt_write_off_and_adjustments_record_signed_immutable_history(
    staff_catalog: CatalogContext,
) -> None:
    ctx = staff_catalog
    product = ctx.create()
    sku_id = product["sku"]["id"]
    path = f"{ROOT}/{sku_id}"
    for operation, body, on_hand in (
        ("receive", {"quantity": 12, "comment": " Поставка "}, 12),
        ("write-off", {"quantity": 2, "reason": "Повреждение"}, 10),
        ("adjust", {"actual_on_hand": 15, "reason": "Пересчёт"}, 15),
        ("adjust", {"actual_on_hand": 8, "reason": "Пересчёт"}, 8),
    ):
        response = ctx.client.post(f"{path}/{operation}", json=body, headers=ctx.headers)
        assert response.status_code == 200, response.text
        assert response.json()["on_hand"] == response.json()["available"] == on_hand
        assert response.json()["reserved"] == 0
    with ctx.database.sessions.begin() as session:
        session.execute(update(User).values(name="Новое имя"))
    journal = ctx.client.get(path + "/movements").json()
    assert journal["total"] == 4
    assert [(row["type"], row["quantity"]) for row in journal["items"]] == [
        ("ADJUSTMENT", -7),
        ("ADJUSTMENT", 5),
        ("WRITE_OFF", -2),
        ("RECEIPT", 12),
    ]
    assert all(
        row["employee_name"] == ctx.actor.user.name and row["order_id"] is None
        for row in journal["items"]
    )
    assert journal["items"][-1]["reason"] == "Поставка"
    assert ctx.client.get(path + "/movements?page=9&page_size=1").json()["total"] == 4
    assert ctx.client.get(path + "/movements?page=9&page_size=1").json()["items"] == []
    assert (
        ctx.client.get(ROOT + f"?q={product['sku']['sku']}").json()["items"][0]["sku_id"] == sku_id
    )


@pytest.mark.parametrize(
    "operation,body,code",
    [
        ("write-off", {"quantity": 4, "reason": "Проверка"}, "INSUFFICIENT_AVAILABLE_STOCK"),
        ("adjust", {"actual_on_hand": 6, "reason": "Проверка"}, "ADJUSTMENT_BELOW_RESERVED"),
        ("adjust", {"actual_on_hand": 10, "reason": "Проверка"}, "NO_STOCK_CHANGE"),
    ],
)
def test_stock_guards_preserve_reservations_and_write_no_movement(
    staff_catalog: CatalogContext, operation: str, body: dict[str, Any], code: str
) -> None:
    ctx = staff_catalog
    sku_id = ctx.create()["sku"]["id"]
    with ctx.database.sessions.begin() as session:
        session.execute(update(Inventory).values(on_hand=10, reserved=7))
    before = ctx.state()
    response = ctx.client.post(f"{ROOT}/{sku_id}/{operation}", json=body, headers=ctx.headers)
    assert response.status_code == 409 and response.json()["error"]["code"] == code
    assert ctx.state() == before


def test_write_off_exact_available_and_overflow_guard(staff_catalog: CatalogContext) -> None:
    ctx = staff_catalog
    sku_id = ctx.create()["sku"]["id"]
    path = f"{ROOT}/{sku_id}"
    with ctx.database.sessions.begin() as session:
        session.execute(update(Inventory).values(on_hand=10, reserved=7))
    response = ctx.client.post(
        path + "/write-off",
        json={"quantity": 3, "reason": "Свободный остаток"},
        headers=ctx.headers,
    )
    assert (
        response.status_code == 200
        and response.json()["on_hand"] == response.json()["reserved"] == 7
    )
    with ctx.database.sessions.begin() as session:
        session.execute(update(Inventory).values(on_hand=2**31 - 1))
    before = ctx.state()
    response = ctx.client.post(
        path + "/receive", json={"quantity": 1, "comment": "Поставка"}, headers=ctx.headers
    )
    assert (
        response.status_code == 409 and response.json()["error"]["code"] == "STOCK_LIMIT_EXCEEDED"
    )
    assert ctx.state() == before


@pytest.mark.parametrize("value", [0, -1, True, 1.5, "1", 2**31])
def test_quantities_are_strict_and_bounded(staff_catalog: CatalogContext, value: Any) -> None:
    ctx = staff_catalog
    sku_id = ctx.create()["sku"]["id"]
    before = ctx.state()
    assert (
        ctx.client.post(
            f"{ROOT}/{sku_id}/receive",
            json={"quantity": value, "comment": "Поставка"},
            headers=ctx.headers,
        ).status_code
        == 422
    )
    assert ctx.state() == before


@pytest.mark.parametrize(
    "operation,body",
    [
        ("receive", {"quantity": 1, "comment": "Поставка"}),
        ("write-off", {"quantity": 1, "reason": "Списание"}),
        ("adjust", {"actual_on_hand": 2, "reason": "Пересчёт"}),
    ],
)
def test_inactive_sku_cannot_be_changed(
    staff_catalog: CatalogContext, operation: str, body: dict[str, Any]
) -> None:
    ctx = staff_catalog
    sku_id = ctx.create()["sku"]["id"]
    with ctx.database.sessions.begin() as session:
        session.execute(update(Sku).values(is_active=False))
    before = ctx.state()
    response = ctx.client.post(f"{ROOT}/{sku_id}/{operation}", json=body, headers=ctx.headers)
    assert response.status_code == 409 and response.json()["error"]["code"] == "SKU_INACTIVE"
    assert ctx.state() == before


@pytest.mark.parametrize("failure", ["inventory", "movement", "response", "commit"])
def test_failed_receipt_rolls_back_inventory_and_ledger(
    staff_catalog: CatalogContext, monkeypatch: pytest.MonkeyPatch, failure: str
) -> None:
    ctx = staff_catalog
    sku_id = ctx.create()["sku"]["id"]
    before = ctx.state()
    assert isinstance(ctx.client.app, Application)
    engine = ctx.client.app.state.database.engine

    def fail_sql(*args: object) -> None:
        statement = str(args[2])
        if (failure == "inventory" and statement.startswith("UPDATE inventory")) or (
            failure == "movement" and statement.startswith("INSERT INTO stock_movements")
        ):
            raise RuntimeError("synthetic stock failure")

    def fail_commit(session: Session) -> None:
        if failure == "commit" and session.bind is engine:
            raise RuntimeError("synthetic commit failure")

    def fail_response(*args: object) -> None:
        raise RuntimeError("synthetic response failure")

    if failure == "response":
        monkeypatch.setattr(staff_inventory, "read_inventory", fail_response)
    event.listen(engine, "after_cursor_execute", fail_sql)
    event.listen(Session, "before_commit", fail_commit)
    try:
        response = ctx.client.post(
            f"{ROOT}/{sku_id}/receive",
            json={"quantity": 12, "comment": "Поставка"},
            headers=ctx.headers,
        )
    finally:
        event.remove(engine, "after_cursor_execute", fail_sql)
        event.remove(Session, "before_commit", fail_commit)
    assert response.status_code == 500
    assert ctx.state() == before


def test_stock_input_cannot_assign_reservation_actor_or_sale(staff_catalog: CatalogContext) -> None:
    ctx = staff_catalog
    sku_id = ctx.create()["sku"]["id"]
    for extra in ("reserved", "actor_user_id", "order_id", "type", "on_hand"):
        assert (
            ctx.client.post(
                f"{ROOT}/{sku_id}/receive",
                json={"quantity": 1, "comment": "Поставка", extra: 1},
                headers=ctx.headers,
            ).status_code
            == 422
        )
    with ctx.database.sessions() as session:
        assert session.scalar(select(StockMovement.id)) is None
