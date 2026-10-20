"""Drafts, single SKU, publication, references, brands and private staff access."""

import re
from typing import Any

import pytest
from catalog_test_helpers import CatalogContext
from order_helpers import saved_order
from sqlalchemy import event, select, update
from sqlalchemy.orm import Session

from app.core.http import Application
from app.models import Brand, Category, Inventory, Product, Sku, User, UserRole, UserSession
from app.services import product_drafts, staff_products

pytestmark = pytest.mark.postgres
ROOT = "/api/v1/staff"


def test_thai_product_displays_its_country_name_in_public_responses(
    staff_catalog: CatalogContext,
) -> None:
    ctx = staff_catalog
    data = ctx.input()
    data["country_of_origin"] = "TH"
    response = ctx.client.post(ROOT + "/products", json=data, headers=ctx.headers)
    assert response.status_code == 201
    product = response.json()
    assert product["country_of_origin"] == "TH"
    assert (
        ctx.client.post(f"{ROOT}/products/{product['id']}/publish", headers=ctx.headers).status_code
        == 200
    )
    assert ctx.client.get(f"/api/v1/products/{product['id']}").json()["country"] == "Таиланд"
    assert ctx.client.get("/api/v1/products").json()["items"][0]["country"] == "Таиланд"
    assert ctx.client.get("/api/v1/products/filters").json()["countries"] == [
        {"value": "TH", "label": "Таиланд"}
    ]


def test_new_cards_receive_independent_articles_and_numeric_addresses(
    staff_catalog: CatalogContext,
) -> None:
    ctx = staff_catalog
    first, second = ctx.create(), ctx.create()
    assert first["name"] == second["name"]
    assert first["id"] != second["id"] and first["sku"]["sku"] != second["sku"]["sku"]
    for product in (first, second):
        assert product["slug"] == str(product["id"])
        assert re.fullmatch(r"MID-\d{6}", product["sku"]["sku"])
        assert ctx.client.get(f"/api/v1/products/{product['id']}").status_code == 404
        assert (
            ctx.client.post(
                f"{ROOT}/products/{product['id']}/publish", headers=ctx.headers
            ).status_code
            == 200
        )
        detail = ctx.client.get(f"/api/v1/products/{product['id']}")
        assert detail.status_code == 200 and detail.json()["id"] == product["id"]


def test_article_collision_retries_without_leaving_partial_cards(
    staff_catalog: CatalogContext, monkeypatch: pytest.MonkeyPatch
) -> None:
    codes = iter(["MID-111111", "MID-111111", "MID-222222"])
    monkeypatch.setattr(product_drafts, "generate_article", lambda: next(codes))
    first, second = staff_catalog.create(), staff_catalog.create()
    assert first["sku"]["sku"] == "MID-111111" and second["sku"]["sku"] == "MID-222222"
    state = staff_catalog.state()
    assert [len(records) for records in state[:3]] == [2, 2, 2]


def test_exhausted_article_retries_roll_back_the_whole_draft(
    staff_catalog: CatalogContext, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(product_drafts, "generate_article", lambda: "MID-111111")
    staff_catalog.create()
    before = staff_catalog.state()
    response = staff_catalog.client.post(
        ROOT + "/products", json=staff_catalog.input(), headers=staff_catalog.headers
    )
    assert response.status_code == 503
    assert response.json()["error"]["code"] == "PRODUCT_IDENTIFIERS_UNAVAILABLE"
    assert staff_catalog.state() == before


def test_existing_links_and_articles_survive_editing_a_legacy_product(
    staff_catalog: CatalogContext,
) -> None:
    ctx = staff_catalog
    product = ctx.create()
    with ctx.database.sessions.begin() as session:
        session.execute(update(Product).values(slug="legacy-product"))
        session.execute(update(Sku).values(sku="OLD-ARTICLE"))
    path = f"{ROOT}/products/{product['id']}"
    edited = ctx.client.put(path, json=ctx.input("renamed"), headers=ctx.headers)
    assert edited.status_code == 200
    assert edited.json()["slug"] == "legacy-product"
    assert edited.json()["sku"]["sku"] == "OLD-ARTICLE"
    assert ctx.client.post(path + "/publish", headers=ctx.headers).status_code == 200
    numeric = ctx.client.get(f"/api/v1/products/{product['id']}")
    legacy = ctx.client.get("/api/v1/products/legacy-product")
    assert numeric.status_code == legacy.status_code == 200
    assert numeric.json() == legacy.json()


@pytest.mark.parametrize("identifier", ["0", "01", "9007199254740992", "9" * 200])
def test_invalid_numeric_addresses_are_unavailable(
    staff_catalog: CatalogContext, identifier: str
) -> None:
    assert staff_catalog.client.get(f"/api/v1/products/{identifier}").status_code == 404


@pytest.mark.parametrize("failure", ["inventory", "response", "commit"])
def test_failed_creation_leaves_no_product_sku_or_balance(
    staff_catalog: CatalogContext, monkeypatch: pytest.MonkeyPatch, failure: str
) -> None:
    ctx = staff_catalog
    before = ctx.state()
    assert isinstance(ctx.client.app, Application)
    engine = ctx.client.app.state.database.engine

    def fail_inventory(*args: object) -> None:
        if failure == "inventory" and str(args[2]).startswith("INSERT INTO inventory"):
            raise RuntimeError("synthetic inventory failure")

    def fail_commit(session: Session) -> None:
        if failure == "commit" and session.bind is engine:
            raise RuntimeError("synthetic product commit failure")

    def fail_response(*args: object) -> None:
        raise RuntimeError("synthetic product response failure")

    if failure == "response":
        monkeypatch.setattr(staff_products, "read_product", fail_response)
    event.listen(engine, "after_cursor_execute", fail_inventory)
    event.listen(Session, "before_commit", fail_commit)
    try:
        response = ctx.client.post(ROOT + "/products", json=ctx.input(), headers=ctx.headers)
    finally:
        event.remove(engine, "after_cursor_execute", fail_inventory)
        event.remove(Session, "before_commit", fail_commit)
    assert response.status_code == 500 and ctx.state() == before


def test_complete_product_lifecycle_keeps_reserved_orders_and_history(
    staff_catalog: CatalogContext,
) -> None:
    ctx = staff_catalog
    product = ctx.create()
    sku_id, product_id = product["sku"]["id"], product["id"]
    assert product["status"] == "DRAFT" and product["sku"]["price"] == "120.50"
    assert product["images"] == [] and product["characteristics"] == {"Тип": "Уход"}
    inventory_path = f"{ROOT}/inventory/{sku_id}"
    assert ctx.client.get(inventory_path).json()["on_hand"] == 0
    assert ctx.client.get("/api/v1/products").json()["total"] == 0
    ctx.upload(product_id)
    assert (
        ctx.client.post(
            inventory_path + "/receive",
            json={"quantity": 12, "comment": "Поставка"},
            headers=ctx.headers,
        ).status_code
        == 200
    )
    assert (
        ctx.client.post(f"{ROOT}/products/{product_id}/publish", headers=ctx.headers).status_code
        == 200
    )
    assert ctx.client.get(f"/api/v1/products/{product_id}").status_code == 200
    with ctx.database.sessions() as session:
        sku = session.get(Sku, sku_id)
        assert sku is not None
    order = saved_order(ctx.database, None, [sku])
    before = ctx.client.get(f"/api/v1/orders/public/{order.public_id}").json()
    response = ctx.client.post(f"{ROOT}/products/{product_id}/archive", headers=ctx.headers)
    assert response.status_code == 200 and response.json()["sku"]["is_active"] is False
    assert ctx.client.get(f"/api/v1/products/{product_id}").status_code == 404
    assert ctx.client.get(inventory_path).json()["reserved"] == 2
    assert ctx.client.get(f"/api/v1/orders/public/{order.public_id}").json() == before
    assert (
        ctx.client.post(f"{ROOT}/products/{product_id}/archive", headers=ctx.headers).status_code
        == 409
    )
    assert (
        ctx.client.post(f"{ROOT}/products/{product_id}/publish", headers=ctx.headers).status_code
        == 409
    )


def test_duplicate_identifiers_roll_back_the_whole_new_card(
    staff_catalog: CatalogContext,
) -> None:
    ctx = staff_catalog
    first = ctx.input()
    first["sku"]["barcode"] = "123456789"
    assert ctx.client.post(ROOT + "/products", json=first, headers=ctx.headers).status_code == 201
    before = ctx.state()
    second = ctx.input("two")
    second["sku"]["barcode"] = first["sku"]["barcode"]
    response = ctx.client.post(ROOT + "/products", json=second, headers=ctx.headers)
    assert response.status_code == 409 and response.json()["error"]["code"] == "SKU_CONFLICT"
    assert ctx.state() == before


@pytest.mark.parametrize(
    "reference",
    ["brand_missing", "category_missing", "brand_inactive", "category_inactive", "parent_inactive"],
)
def test_new_cards_cannot_choose_missing_or_inactive_references(
    staff_catalog: CatalogContext, reference: str
) -> None:
    ctx = staff_catalog
    data = ctx.input()
    with ctx.database.sessions.begin() as session:
        if reference.endswith("missing"):
            data["brand_id" if reference.startswith("brand") else "category_id"] = 99999
        elif reference == "brand_inactive":
            session.execute(update(Brand).values(is_active=False))
        elif reference == "category_inactive":
            session.execute(update(Category).values(is_active=False))
        else:
            parent = Category(name="Скрытый раздел", slug="hidden", is_active=False)
            session.add(parent)
            session.flush()
            session.execute(
                update(Category).where(Category.id == ctx.category.id).values(parent_id=parent.id)
            )
    before = ctx.state()
    assert ctx.client.post(ROOT + "/products", json=data, headers=ctx.headers).status_code == 409
    assert ctx.state() == before
    if "inactive" in reference:
        options = ctx.client.get(ROOT + "/catalog/options").json()
        collection = options["brands" if reference.startswith("brand") else "categories"]
        identifier = ctx.brand.id if reference.startswith("brand") else ctx.category.id
        assert next(item for item in collection if item["id"] == identifier)["is_active"] is False


@pytest.mark.parametrize(
    "field",
    [
        "status",
        "id",
        "slug",
        "inventory",
        "published_at",
        "sku_id",
        "sku.sku",
        "sku.is_active",
        "sku.id",
    ],
)
def test_product_input_rejects_mass_assignment(staff_catalog: CatalogContext, field: str) -> None:
    ctx = staff_catalog
    data = ctx.input()
    if field.startswith("sku."):
        data["sku"][field.split(".")[1]] = True
    else:
        data[field] = "private-value"
    before = ctx.state()
    response = ctx.client.post(ROOT + "/products", json=data, headers=ctx.headers)
    assert response.status_code == 422 and "private-value" not in response.text
    assert ctx.state() == before


def test_edit_keeps_the_same_sku_stock_and_unsubmitted_characteristics(
    staff_catalog: CatalogContext,
) -> None:
    ctx = staff_catalog
    product = ctx.create()
    data = ctx.input()
    data.pop("characteristics")
    data["name"] = "Новое имя"
    data["sku"]["price"] = "321.25"
    response = ctx.client.put(f"{ROOT}/products/{product['id']}", json=data, headers=ctx.headers)
    assert response.status_code == 200, response.text
    assert response.json()["sku"]["id"] == product["sku"]["id"]
    assert response.json()["sku"]["sku"] == product["sku"]["sku"]
    assert response.json()["slug"] == product["slug"] == str(product["id"])
    assert response.json()["characteristics"] == product["characteristics"]
    assert response.json()["sku"]["price"] == "321.25"
    with ctx.database.sessions() as session:
        inventory = session.get(Inventory, product["sku"]["id"])
        assert inventory is not None and inventory.on_hand == inventory.reserved == 0


@pytest.mark.parametrize("requirement", ["description", "sku", "brand", "category"])
def test_publication_requirements_are_checked_on_locked_current_data(
    staff_catalog: CatalogContext, requirement: str
) -> None:
    ctx = staff_catalog
    product = ctx.create()
    ctx.upload(product["id"])
    with ctx.database.sessions.begin() as session:
        if requirement == "description":
            session.execute(update(Product).values(description=""))
        elif requirement == "sku":
            session.execute(update(Sku).values(is_active=False))
        elif requirement == "brand":
            session.execute(update(Brand).values(is_active=False))
        elif requirement == "category":
            session.execute(update(Category).values(is_active=False))
    before = ctx.state()
    response = ctx.client.post(f"{ROOT}/products/{product['id']}/publish", headers=ctx.headers)
    assert (
        response.status_code == 409 and response.json()["error"]["code"] == "PUBLISH_REQUIREMENTS"
    )
    assert ctx.state() == before


def test_product_without_images_can_be_published_and_edited(staff_catalog: CatalogContext) -> None:
    ctx = staff_catalog
    product = ctx.create()
    path = f"{ROOT}/products/{product['id']}"
    published = ctx.client.post(path + "/publish", headers=ctx.headers)
    assert published.status_code == 200, published.text
    assert published.json()["status"] == "PUBLISHED" and published.json()["images"] == []
    edited = ctx.client.put(path, json=ctx.input(), headers=ctx.headers)
    assert edited.status_code == 200 and edited.json()["status"] == "PUBLISHED"
    items = ctx.client.get("/api/v1/products").json()["items"]
    assert len(items) == 1 and items[0]["image_url"] == "/images/product-placeholder.svg"
    detail = ctx.client.get(f"/api/v1/products/{product['slug']}")
    assert detail.status_code == 200 and detail.json()["images"] == []


def test_omitted_barcode_is_preserved_and_explicit_null_clears_it(
    staff_catalog: CatalogContext,
) -> None:
    ctx = staff_catalog
    data = ctx.input()
    data["sku"]["barcode"] = "490000000001"
    created = ctx.client.post(ROOT + "/products", json=data, headers=ctx.headers).json()
    path = f"{ROOT}/products/{created['id']}"
    del data["sku"]["barcode"]
    data["name"] = "Новое имя"
    edited = ctx.client.put(path, json=data, headers=ctx.headers)
    assert edited.status_code == 200 and edited.json()["sku"]["barcode"] == "490000000001"
    data["sku"]["barcode"] = None
    cleared = ctx.client.put(path, json=data, headers=ctx.headers)
    assert cleared.status_code == 200 and cleared.json()["sku"]["barcode"] is None


def test_edit_of_published_product_preserves_publication_requirements(
    staff_catalog: CatalogContext,
) -> None:
    ctx = staff_catalog
    product = ctx.create()
    ctx.upload(product["id"])
    assert (
        ctx.client.post(f"{ROOT}/products/{product['id']}/publish", headers=ctx.headers).status_code
        == 200
    )
    before = ctx.state()
    data = ctx.input()
    data["description"] = ""
    assert (
        ctx.client.put(
            f"{ROOT}/products/{product['id']}", json=data, headers=ctx.headers
        ).status_code
        == 409
    )
    assert ctx.state() == before


def test_staff_lists_are_stable_searchable_and_preserve_empty_page_totals(
    staff_catalog: CatalogContext,
) -> None:
    ctx = staff_catalog
    first, second = ctx.create("one"), ctx.create("two")
    with ctx.database.sessions.begin() as session:
        session.execute(update(Product).values(updated_at=first["updated_at"]))
    page = ctx.client.get(ROOT + "/products?page_size=1").json()
    assert page["total"] == 2 and page["items"][0]["id"] == second["id"]
    assert ctx.client.get(ROOT + "/products?page=3&page_size=1").json()["items"] == []
    assert ctx.client.get(ROOT + f"/products?q={first['sku']['sku']}").json()["total"] == 1
    assert ctx.client.get(ROOT + "/products?q=%25").json()["total"] == 0
    assert ctx.client.get(ROOT + "/products?status=PUBLISHED").json()["total"] == 0
    for query in ("page=0", "page_size=101", "status=INVALID", "user_id=1"):
        assert ctx.client.get(ROOT + "/products?" + query).status_code == 422


def test_brand_crud_restore_and_dependency_conflicts(staff_catalog: CatalogContext) -> None:
    ctx = staff_catalog
    data = {"name": " Новый бренд ", "slug": "new-brand", "description": "Описание"}
    created = ctx.client.post(ROOT + "/brands", json=data, headers=ctx.headers)
    assert created.status_code == 201, created.text
    brand = created.json()
    path = f"{ROOT}/brands/{brand['id']}"
    assert brand["name"] == "Новый бренд" and brand["product_count"] == 0
    assert ctx.client.get(path).json() == brand
    assert (
        ctx.client.put(
            path, json={"name": "Переименован", "slug": "renamed"}, headers=ctx.headers
        ).json()["description"]
        == "Описание"
    )
    assert ctx.client.post(path + "/archive", headers=ctx.headers).json()["is_active"] is False
    assert ctx.client.post(path + "/archive", headers=ctx.headers).status_code == 409
    assert ctx.client.post(path + "/restore", headers=ctx.headers).json()["is_active"] is True
    assert ctx.client.get(ROOT + "/brands?q=переимен").json()["total"] == 1
    assert (
        ctx.client.post(
            ROOT + "/brands", json={"name": "Дубль", "slug": "renamed"}, headers=ctx.headers
        ).status_code
        == 409
    )
    ctx.create()
    before = ctx.state()
    response = ctx.client.post(f"{ROOT}/brands/{ctx.brand.id}/archive", headers=ctx.headers)
    assert response.status_code == 409 and response.json()["error"]["details"] == {
        "product_count": 1
    }
    assert ctx.state() == before


def test_admin_can_use_staff_catalog_endpoints(staff_catalog: CatalogContext) -> None:
    ctx = staff_catalog
    with ctx.database.sessions.begin() as session:
        session.execute(
            update(User).where(User.id == ctx.actor.user.id).values(role=UserRole.ADMIN)
        )
    assert ctx.create()["status"] == "DRAFT"


def test_brand_archive_ignores_archived_products_but_keeps_their_references(
    staff_catalog: CatalogContext,
) -> None:
    ctx = staff_catalog
    products = [ctx.create("one"), ctx.create("two")]
    assert (
        ctx.client.post(
            f"{ROOT}/products/{products[0]['id']}/archive", headers=ctx.headers
        ).status_code
        == 200
    )
    path = f"{ROOT}/brands/{ctx.brand.id}/archive"
    response = ctx.client.post(path, headers=ctx.headers)
    assert response.status_code == 409
    assert response.json()["error"]["details"] == {"product_count": 1}
    assert (
        ctx.client.post(
            f"{ROOT}/products/{products[1]['id']}/archive", headers=ctx.headers
        ).status_code
        == 200
    )
    response = ctx.client.post(path, headers=ctx.headers)
    assert response.status_code == 200 and response.json()["is_active"] is False
    assert response.json()["product_count"] == 2
    for product in products:
        saved = ctx.client.get(f"{ROOT}/products/{product['id']}").json()
        assert saved["brand_id"] == ctx.brand.id and saved["status"] == "ARCHIVED"
        assert saved["sku"]["is_active"] is False


@pytest.mark.parametrize("access", ["guest", "customer", "blocked", "revoked"])
def test_every_staff_catalog_route_rejects_untrusted_access(
    staff_catalog: CatalogContext, access: str
) -> None:
    ctx = staff_catalog
    data = ctx.input()
    if access == "guest":
        ctx.client.cookies.clear()
        assert ctx.client.get("/api/v1/auth/csrf").status_code == 204
    else:
        with ctx.database.sessions.begin() as session:
            if access == "customer":
                session.execute(update(User).values(role=UserRole.CUSTOMER))
            elif access == "blocked":
                session.execute(update(User).values(is_blocked=True))
            else:
                for record in session.scalars(select(UserSession)):
                    session.delete(record)
    before = ctx.state()
    requests: list[tuple[str, str, Any]] = [
        ("GET", "/catalog/options", None),
        ("GET", "/products", None),
        ("GET", "/products/1", None),
        ("POST", "/products", data),
        ("PUT", "/products/1", data),
        ("POST", "/products/1/publish", None),
        ("POST", "/products/1/archive", None),
        ("POST", "/products/1/restore", None),
        ("DELETE", "/products/1", None),
        ("GET", "/brands", None),
        ("GET", "/brands/1", None),
        ("POST", "/brands", {"name": "Бренд", "slug": "brand"}),
        ("PUT", "/brands/1", {"name": "Бренд", "slug": "brand"}),
        ("POST", "/brands/1/archive", None),
        ("POST", "/brands/1/restore", None),
        ("DELETE", "/brands/1", None),
        ("GET", "/inventory", None),
        ("GET", "/inventory/1", None),
        ("GET", "/inventory/1/movements", None),
        ("POST", "/inventory/1/receive", {"quantity": 1, "comment": "Поставка"}),
        ("POST", "/inventory/1/write-off", {"quantity": 1, "reason": "Списание"}),
        ("POST", "/inventory/1/adjust", {"actual_on_hand": 1, "reason": "Пересчёт"}),
        ("POST", "/products/1/images", None),
        ("PATCH", "/products/1/images/order", {"image_ids": [1], "primary_image_id": 1}),
        ("DELETE", "/products/1/images/1", None),
    ]
    for method, path, body in requests:
        response = ctx.client.request(method, ROOT + path, json=body, headers=ctx.headers)
        assert response.status_code == (401 if access in {"guest", "revoked"} else 403), (
            path,
            response.text,
        )
        assert (
            response.headers["Cache-Control"] == "no-store" and "Cookie" in response.headers["Vary"]
        )
    assert ctx.state() == before


def test_mutations_require_csrf_and_commands_reject_body_fields(
    staff_catalog: CatalogContext,
) -> None:
    ctx = staff_catalog
    product = ctx.create()
    before = ctx.state()
    assert ctx.client.post(ROOT + "/products", json=ctx.input("two")).status_code == 403
    for path in (
        f"/products/{product['id']}/publish",
        f"/products/{product['id']}/archive",
        f"/products/{product['id']}/restore",
        f"/brands/{ctx.brand.id}/archive",
    ):
        assert (
            ctx.client.post(
                ROOT + path, json={"status": "PUBLISHED"}, headers=ctx.headers
            ).status_code
            == 422
        )
    for identifier in ("0", "unknown", "9007199254740992", "999999"):
        for prefix in ("products", "brands", "inventory"):
            assert ctx.client.get(f"{ROOT}/{prefix}/{identifier}").status_code == 404
    assert ctx.state() == before
