"""Category administration, dependency checks and failed-command atomicity."""

from typing import Any

import pytest
from admin_helpers import input_category, state
from catalog_test_helpers import CatalogContext
from sqlalchemy import select, update

from app.models import Category, Product, ProductStatus

pytestmark = pytest.mark.postgres
ROOT = "/api/v1/admin/categories"


def create(ctx: CatalogContext, slug: str, parent_id: int | None = None) -> dict[str, Any]:
    response = ctx.client.post(ROOT, json=input_category(slug, parent_id), headers=ctx.headers)
    assert response.status_code == 201, response.text
    result: dict[str, Any] = response.json()
    return result


def test_create_edit_move_and_list_tree(admin_catalog: CatalogContext) -> None:
    ctx = admin_catalog
    one = create(ctx, "one")
    two = create(ctx, "two", one["id"])
    assert one["parent_id"] is None and two["parent_id"] == one["id"]
    assert two["is_active"] and two["product_count"] == two["active_children_count"] == 0
    data = input_category("moved", ctx.category.id)
    data.update(name="  Другая категория  ", description="  Описание  ")
    response = ctx.client.put(f"{ROOT}/{two['id']}", json=data, headers=ctx.headers)
    assert response.status_code == 200, response.text
    assert response.json() | {"updated_at": two["updated_at"]} == two | {
        "slug": "moved",
        "parent_id": ctx.category.id,
        "name": "Другая категория",
        "description": "Описание",
    }
    assert response.json()["updated_at"] > two["updated_at"]
    ctx.create()
    listed = ctx.client.get(ROOT)
    assert listed.status_code == 200
    items = {item["id"]: item for item in listed.json()["items"]}
    assert items[ctx.category.id]["product_count"] == 1
    assert items[ctx.category.id]["active_children_count"] == 1
    assert items[one["id"]]["active_children_count"] == 0
    assert set(items[two["id"]]) == {
        "id",
        "parent_id",
        "name",
        "slug",
        "description",
        "is_active",
        "product_count",
        "active_children_count",
        "updated_at",
    }
    assert listed.headers["cache-control"] == "no-store"
    assert "cookie" in listed.headers["vary"].lower()


def test_archive_restore_and_visibility(admin_catalog: CatalogContext) -> None:
    ctx = admin_catalog
    parent = create(ctx, "parent")
    child = create(ctx, "child", parent["id"])
    for item in (child, parent):
        response = ctx.client.post(f"{ROOT}/{item['id']}/archive", headers=ctx.headers)
        assert response.status_code == 200 and response.json()["is_active"] is False
    assert {parent["id"], child["id"]}.isdisjoint(
        {item["id"] for item in ctx.client.get("/api/v1/categories").json()["items"]}
    )
    before = state(ctx)
    for command, payload in (
        (f"{ROOT}/{child['id']}/restore", None),
        (ROOT, input_category("under-archive", parent["id"])),
    ):
        response = ctx.client.post(command, json=payload, headers=ctx.headers)
        assert response.status_code == 409 and response.json()["error"]["code"] == "PARENT_INACTIVE"
        assert state(ctx) == before
    for item in (parent, child):
        response = ctx.client.post(f"{ROOT}/{item['id']}/restore", headers=ctx.headers)
        assert response.status_code == 200 and response.json()["is_active"] is True
    public_ids = {item["id"] for item in ctx.client.get("/api/v1/categories").json()["items"]}
    assert {parent["id"], child["id"]} <= public_ids


def test_cycle_and_slug_conflicts_preserve_tree(admin_catalog: CatalogContext) -> None:
    ctx = admin_catalog
    parent = create(ctx, "parent")
    child = create(ctx, "child", parent["id"])
    leaf = create(ctx, "leaf", child["id"])
    before = state(ctx)
    for parent_id in (parent["id"], child["id"], leaf["id"]):
        response = ctx.client.put(
            f"{ROOT}/{parent['id']}", json=input_category("parent", parent_id), headers=ctx.headers
        )
        assert response.status_code == 409 and response.json()["error"]["code"] == "CATEGORY_CYCLE"
        assert state(ctx) == before
    for method, path in (("POST", ROOT), ("PUT", f"{ROOT}/{leaf['id']}")):
        response = ctx.client.request(
            method, path, json=input_category("parent"), headers=ctx.headers
        )
        assert response.status_code == 409 and response.json()["error"]["code"] == "SLUG_CONFLICT"
        assert state(ctx) == before
    assert ctx.client.post(f"{ROOT}/{leaf['id']}/archive", headers=ctx.headers).status_code == 200
    response = ctx.client.post(ROOT, json=input_category("leaf"), headers=ctx.headers)
    assert response.status_code == 409 and response.json()["error"]["code"] == "SLUG_CONFLICT"


def test_descendant_dependencies_include_inactive_intermediate_categories(
    admin_catalog: CatalogContext,
) -> None:
    ctx = admin_catalog
    parent = create(ctx, "parent")
    child = create(ctx, "child", parent["id"])
    leaf = create(ctx, "leaf", child["id"])
    # A legacy import may have an active descendant below an inactive ancestor.
    with ctx.database.sessions.begin() as session:
        session.execute(update(Category).where(Category.id == child["id"]).values(is_active=False))
    before = state(ctx)
    response = ctx.client.post(f"{ROOT}/{parent['id']}/archive", headers=ctx.headers)
    assert response.status_code == 409
    assert response.json()["error"]["details"] == {"active_children": 1, "active_products": 0}
    assert state(ctx) == before
    with ctx.database.sessions.begin() as session:
        session.execute(update(Category).where(Category.id == leaf["id"]).values(is_active=False))
    response = ctx.client.post(f"{ROOT}/{leaf['id']}/restore", headers=ctx.headers)
    assert response.status_code == 409 and response.json()["error"]["code"] == "PARENT_INACTIVE"


@pytest.mark.parametrize("status", list(ProductStatus))
def test_only_non_archived_products_prevent_archiving_ancestor(
    admin_catalog: CatalogContext, status: ProductStatus
) -> None:
    ctx = admin_catalog
    parent = create(ctx, "parent")
    product = ctx.create()
    with ctx.database.sessions.begin() as session:
        session.execute(
            update(Category)
            .where(Category.id == ctx.category.id)
            .values(parent_id=parent["id"], is_active=False)
        )
        session.execute(update(Product).values(status=status))
    before = state(ctx)
    response = ctx.client.post(f"{ROOT}/{parent['id']}/archive", headers=ctx.headers)
    if status is ProductStatus.ARCHIVED:
        assert response.status_code == 200 and response.json()["is_active"] is False
    else:
        assert response.status_code == 409
        assert response.json()["error"]["code"] == "CATEGORY_DEPENDENCY_CONFLICT"
        assert response.json()["error"]["details"] == {"active_children": 0, "active_products": 1}
        assert state(ctx) == before
    with ctx.database.sessions() as session:
        assert session.scalar(select(Product.id)) == product["id"]


def test_archived_products_allow_archiving_their_category_tree(
    admin_catalog: CatalogContext,
) -> None:
    ctx = admin_catalog
    parent = create(ctx, "parent")
    with ctx.database.sessions.begin() as session:
        session.execute(
            update(Category).where(Category.id == ctx.category.id).values(parent_id=parent["id"])
        )
    products = [ctx.create("one"), ctx.create("two")]
    product_root = "/api/v1/staff/products"
    assert (
        ctx.client.post(
            f"{product_root}/{products[0]['id']}/archive", headers=ctx.headers
        ).status_code
        == 200
    )
    response = ctx.client.post(f"{ROOT}/{ctx.category.id}/archive", headers=ctx.headers)
    assert response.status_code == 409
    assert response.json()["error"]["details"] == {"active_children": 0, "active_products": 1}
    assert (
        ctx.client.post(
            f"{product_root}/{products[1]['id']}/archive", headers=ctx.headers
        ).status_code
        == 200
    )
    for category_id in (ctx.category.id, parent["id"]):
        response = ctx.client.post(f"{ROOT}/{category_id}/archive", headers=ctx.headers)
        assert response.status_code == 200 and response.json()["is_active"] is False
    for product in products:
        saved = ctx.client.get(f"{product_root}/{product['id']}").json()
        assert saved["category_id"] == ctx.category.id and saved["status"] == "ARCHIVED"


def test_invalid_category_inputs_and_missing_ids_do_not_write(
    admin_catalog: CatalogContext,
) -> None:
    ctx = admin_catalog
    before = state(ctx)
    cases: list[dict[str, object]] = [
        {"name": " "},
        {"name": "x"},
        {"name": "a" * 101},
        {"name": 3},
        {"slug": "Invalid Slug"},
        {"slug": "a" * 101},
        {"description": "a" * 1001},
        {"description": 3},
        {"parent_id": True},
        {"parent_id": 0},
        {"parent_id": 2**53},
        {"is_active": False},
        {"product_count": 99},
        {"id": 2},
    ]
    for invalid in cases:
        response = ctx.client.post(ROOT, json=input_category() | invalid, headers=ctx.headers)
        assert response.status_code == 422, response.text
        assert state(ctx) == before
    for category_id in ("0", "-1", "01", "1.0", "abc", "9999999999999999", "999999"):
        for method, path, body in (
            ("PUT", f"{ROOT}/{category_id}", input_category()),
            ("POST", f"{ROOT}/{category_id}/archive", None),
            ("POST", f"{ROOT}/{category_id}/restore", None),
            ("DELETE", f"{ROOT}/{category_id}", None),
        ):
            response = ctx.client.request(method, path, json=body, headers=ctx.headers)
            assert (
                response.status_code == 404
                and response.json()["error"]["code"] == "CATEGORY_NOT_FOUND"
            )
            assert state(ctx) == before
    response = ctx.client.post(ROOT, json=input_category(parent_id=999999), headers=ctx.headers)
    assert response.status_code == 404 and response.json()["error"]["code"] == "CATEGORY_NOT_FOUND"


def test_repeated_category_commands_conflict_and_reject_extra_body(
    admin_catalog: CatalogContext,
) -> None:
    ctx = admin_catalog
    url = f"{ROOT}/{ctx.category.id}"
    for command, expected_status in (
        ("restore", 409),
        ("archive", 200),
        ("archive", 409),
        ("restore", 200),
    ):
        before = state(ctx)
        response = ctx.client.post(
            f"{url}/{command}", json={"is_active": True}, headers=ctx.headers
        )
        assert response.status_code == 422 and state(ctx) == before
        response = ctx.client.post(f"{url}/{command}", headers=ctx.headers)
        assert response.status_code == expected_status
        if expected_status == 409:
            assert response.json()["error"]["code"] == "CATEGORY_STATE_CONFLICT"
            assert state(ctx) == before
