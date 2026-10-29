"""Restore catalog cards and delete unused records without losing business history."""

import pytest
from catalog_test_helpers import CatalogContext
from order_helpers import saved_order
from sqlalchemy import event, func, select, update
from sqlalchemy.orm import Session

from app.core.http import Application
from app.models import (
    Brand,
    Cart,
    CartItem,
    Category,
    Inventory,
    OrderStatus,
    Product,
    ProductImage,
    ProductStatus,
    Sku,
)

pytestmark = pytest.mark.postgres
ROOT = "/api/v1/staff/products"


def test_restoring_a_product_returns_an_editable_unpublished_draft(
    staff_catalog: CatalogContext,
) -> None:
    ctx = staff_catalog
    product = ctx.create()
    path = f"{ROOT}/{product['id']}"
    assert ctx.client.post(path + "/archive", headers=ctx.headers).status_code == 200
    response = ctx.client.post(path + "/restore", headers=ctx.headers)
    assert response.status_code == 200, response.text
    assert response.json()["status"] == "DRAFT" and response.json()["sku"]["is_active"]
    assert response.json()["images"] == []
    assert ctx.client.get(f"/api/v1/products/{product['id']}").status_code == 404
    assert ctx.client.put(path, json=ctx.input(), headers=ctx.headers).status_code == 200
    assert ctx.client.post(path + "/restore", headers=ctx.headers).status_code == 409


def test_restoring_preserves_existing_reservations_and_order_history(
    staff_catalog: CatalogContext,
) -> None:
    ctx = staff_catalog
    product = ctx.create()
    ctx.upload(product["id"])
    with ctx.database.sessions.begin() as session:
        session.execute(update(Inventory).values(on_hand=10))
    path = f"{ROOT}/{product['id']}"
    assert ctx.client.post(path + "/publish", headers=ctx.headers).status_code == 200
    with ctx.database.sessions() as session:
        sku = session.get(Sku, product["sku"]["id"])
        assert sku is not None
    order = saved_order(ctx.database, None, [sku])
    order_url = f"/api/v1/orders/public/{order.public_id}"
    snapshot = ctx.client.get(order_url).json()
    assert ctx.client.post(path + "/archive", headers=ctx.headers).status_code == 200
    before = ctx.state()
    restored = ctx.client.post(path + "/restore", headers=ctx.headers)
    assert restored.status_code == 200 and restored.json()["status"] == "DRAFT"
    assert ctx.state()[2] == before[2]
    assert ctx.client.get(order_url).json() == snapshot
    assert ctx.client.post(path + "/publish", headers=ctx.headers).status_code == 200


@pytest.mark.parametrize("reference", ["brand", "category", "ancestor"])
def test_restore_requires_active_references(staff_catalog: CatalogContext, reference: str) -> None:
    ctx = staff_catalog
    product = ctx.create()
    path = f"{ROOT}/{product['id']}"
    assert ctx.client.post(path + "/archive", headers=ctx.headers).status_code == 200
    with ctx.database.sessions.begin() as session:
        if reference == "brand":
            session.execute(update(Brand).values(is_active=False))
        elif reference == "category":
            session.execute(update(Category).values(is_active=False))
        else:
            parent = Category(name="Родитель", slug="parent", is_active=False)
            session.add(parent)
            session.flush()
            session.execute(
                update(Category).where(Category.id == ctx.category.id).values(parent_id=parent.id)
            )
    before = ctx.state()
    response = ctx.client.post(path + "/restore", headers=ctx.headers)
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "PRODUCT_RESTORE_REFERENCE_CONFLICT"
    assert ctx.state() == before


@pytest.mark.parametrize("status", list(ProductStatus))
def test_delete_unused_card_images_cart_entries_and_then_references(
    admin_catalog: CatalogContext, status: ProductStatus
) -> None:
    ctx = admin_catalog
    product = ctx.create()
    images = ctx.upload(product["id"], 2)["images"]
    path = f"{ROOT}/{product['id']}"
    if status is ProductStatus.PUBLISHED:
        assert ctx.client.post(path + "/publish", headers=ctx.headers).status_code == 200
    if status is ProductStatus.ARCHIVED:
        assert ctx.client.post(path + "/archive", headers=ctx.headers).status_code == 200
    with ctx.database.sessions.begin() as session:
        session.add(
            Cart(
                guest_token_hash="c" * 64, items=[CartItem(sku_id=product["sku"]["id"], quantity=1)]
            )
        )
    response = ctx.client.delete(path, headers=ctx.headers)
    assert response.status_code == 204 and not response.content
    assert ctx.client.get(path).status_code == 404
    assert ctx.client.delete(path, headers=ctx.headers).status_code == 404
    assert ctx.client.get(f"/api/v1/staff/inventory/{product['sku']['id']}").status_code == 404
    for image in images:
        assert ctx.client.get(image["url"]).status_code == 404
    assert list(ctx.settings.upload_dir.iterdir()) == []
    with ctx.database.sessions() as session:
        for model in (Product, Sku, Inventory, ProductImage, CartItem):
            assert session.scalar(select(func.count()).select_from(model)) == 0
    assert (
        ctx.client.delete(f"/api/v1/staff/brands/{ctx.brand.id}", headers=ctx.headers).status_code
        == 204
    )
    assert (
        ctx.client.delete(
            f"/api/v1/admin/categories/{ctx.category.id}", headers=ctx.headers
        ).status_code
        == 204
    )
    assert ctx.client.get("/api/v1/admin/categories").json()["items"] == []
    assert ctx.client.get("/api/v1/staff/brands").json()["items"] == []


@pytest.mark.parametrize("dependency", ["stock", "reservation", "order", "movement"])
def test_deletion_protects_stock_orders_and_movements(
    staff_catalog: CatalogContext, dependency: str
) -> None:
    ctx = staff_catalog
    product = ctx.create()
    image = ctx.upload(product["id"])["images"][0]
    sku_id = product["sku"]["id"]
    if dependency in {"stock", "reservation"}:
        with ctx.database.sessions.begin() as session:
            session.execute(
                update(Inventory).values(
                    on_hand=3, reserved=2 if dependency == "reservation" else 0
                )
            )
    elif dependency == "order":
        with ctx.database.sessions() as session:
            sku = session.get(Sku, sku_id)
            assert sku is not None
        saved_order(ctx.database, None, [sku], status=OrderStatus.CANCELLED)
    else:
        inventory_path = f"/api/v1/staff/inventory/{sku_id}"
        assert (
            ctx.client.post(
                inventory_path + "/receive",
                json={"quantity": 3, "comment": "Поставка"},
                headers=ctx.headers,
            ).status_code
            == 200
        )
        assert (
            ctx.client.post(
                inventory_path + "/write-off",
                json={"quantity": 3, "reason": "Списание"},
                headers=ctx.headers,
            ).status_code
            == 200
        )
    before = ctx.state()
    response = ctx.client.delete(f"{ROOT}/{product['id']}", headers=ctx.headers)
    assert response.status_code == 409
    assert response.json()["error"]["code"] == (
        "PRODUCT_STOCK_CONFLICT"
        if dependency in {"stock", "reservation"}
        else "PRODUCT_HISTORY_CONFLICT"
    )
    assert ctx.state() == before
    assert ctx.client.get(image["url"]).status_code == 200


def test_failed_deletion_keeps_records_and_files(staff_catalog: CatalogContext) -> None:
    ctx = staff_catalog
    product = ctx.create()
    image = ctx.upload(product["id"])["images"][0]
    assert isinstance(ctx.client.app, Application)
    engine = ctx.client.app.state.database.engine
    before = ctx.state()

    def fail_commit(session: Session) -> None:
        if session.bind is engine:
            raise RuntimeError("synthetic deletion commit failure")

    event.listen(Session, "before_commit", fail_commit)
    try:
        response = ctx.client.delete(f"{ROOT}/{product['id']}", headers=ctx.headers)
    finally:
        event.remove(Session, "before_commit", fail_commit)
    assert response.status_code == 500 and ctx.state() == before
    assert ctx.client.get(image["url"]).status_code == 200


@pytest.mark.parametrize("archived", [False, True])
def test_reference_deletion_rejects_linked_cards(
    admin_catalog: CatalogContext, archived: bool
) -> None:
    ctx = admin_catalog
    product = ctx.create()
    if archived:
        assert (
            ctx.client.post(f"{ROOT}/{product['id']}/archive", headers=ctx.headers).status_code
            == 200
        )
    before = ctx.state()
    for path, code in (
        (f"/api/v1/staff/brands/{ctx.brand.id}", "BRAND_DELETE_DEPENDENCY_CONFLICT"),
        (f"/api/v1/admin/categories/{ctx.category.id}", "CATEGORY_DELETE_DEPENDENCY_CONFLICT"),
    ):
        response = ctx.client.delete(path, headers=ctx.headers)
        assert response.status_code == 409 and response.json()["error"]["code"] == code
    assert ctx.state() == before


def test_category_deletion_rejects_archived_children(admin_catalog: CatalogContext) -> None:
    ctx = admin_catalog
    with ctx.database.sessions.begin() as session:
        session.add(
            Category(name="Подраздел", slug="child", parent_id=ctx.category.id, is_active=False)
        )
    response = ctx.client.delete(f"/api/v1/admin/categories/{ctx.category.id}", headers=ctx.headers)
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "CATEGORY_DELETE_DEPENDENCY_CONFLICT"


def test_new_commands_require_csrf_and_reject_extra_body(admin_catalog: CatalogContext) -> None:
    ctx = admin_catalog
    product = ctx.create()
    before = ctx.state()
    for method, path in (
        ("POST", f"{ROOT}/{product['id']}/restore"),
        ("DELETE", f"{ROOT}/{product['id']}"),
        ("DELETE", f"/api/v1/staff/brands/{ctx.brand.id}"),
        ("DELETE", f"/api/v1/admin/categories/{ctx.category.id}"),
    ):
        assert ctx.client.request(method, path).status_code == 403
        assert (
            ctx.client.request(method, path, json={"id": 999}, headers=ctx.headers).status_code
            == 422
        )
    assert ctx.state() == before
