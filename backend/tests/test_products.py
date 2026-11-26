"""Public product queries filter, count and paginate real PostgreSQL rows."""

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Connection, ExecutionContext, delete, event, select, update
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.db.session import Database
from app.main import create_app
from app.models import (
    Brand,
    Category,
    Inventory,
    NetUnit,
    Product,
    ProductImage,
    ProductStatus,
    Sku,
)

pytestmark = pytest.mark.postgres
PATH = "/api/v1/products"
PUBLISHED_AT = datetime(2026, 10, 1, tzinfo=UTC)


@pytest.fixture
def app(migrated_database: Database) -> FastAPI:
    return create_app(
        Settings(database_url=migrated_database.engine.url.render_as_string(hide_password=False))
    )


@pytest.fixture
def client(app: FastAPI) -> Iterator[TestClient]:
    with TestClient(app, raise_server_exceptions=False) as browser:
        yield browser


@pytest.fixture
def catalog(migrated_database: Database) -> None:
    with migrated_database.sessions.begin() as session:
        session.add_all(
            [
                Category(id=1, slug="care", name="Уход"),
                Category(id=4, slug="hidden", name="Скрытая", is_active=False),
                Category(id=7, slug="other", name="Другое"),
                Brand(id=1, slug="aki", name="Aki"),
                Brand(id=2, slug="midori", name="Мидори"),
                Brand(id=3, slug="inactive", name="Неактивный", is_active=False),
            ]
        )
        session.flush()
        session.add_all(
            [
                Category(id=2, parent_id=1, slug="face", name="Лицо"),
                Category(id=5, parent_id=4, slug="hidden-child", name="Скрытый потомок"),
                Category(id=6, parent_id=1, slug="inactive-child", name="Скрытый", is_active=False),
            ]
        )
        session.flush()
        session.add(Category(id=3, parent_id=2, slug="cleansing", name="Очищение"))


def add_product(
    session: Session,
    product_id: int,
    *,
    name: str | None = None,
    category_id: int = 1,
    brand_id: int = 1,
    price: str = "480.15",
    country: str = "JP",
    on_hand: int = 5,
    reserved: int = 2,
    published_at: datetime = PUBLISHED_AT,
) -> Product:
    product = Product(
        id=product_id,
        slug=f"product-{product_id}",
        name=name or f"Товар {product_id:02d}",
        category_id=category_id,
        brand_id=brand_id,
        country_of_origin=country,
        description="Private description is not a search field",
        status=ProductStatus.PUBLISHED,
        published_at=published_at,
        sku=Sku(
            id=product_id,
            sku=f"MID-{product_id}",
            price=Decimal(price),
            net_quantity=Decimal("30"),
            net_unit=NetUnit.PCS,
            inventory=Inventory(on_hand=on_hand, reserved=reserved),
        ),
    )
    session.add(product)
    return product


def item_ids(client: TestClient, **params: str) -> list[int]:
    response = client.get(PATH, params=params)
    assert response.status_code == 200, response.text
    return [item["id"] for item in response.json()["items"]]


def test_empty_catalog_preserves_requested_pagination(client: TestClient) -> None:
    response = client.get(PATH, params={"page": "3"})
    assert response.status_code == 200
    assert response.json() == {"items": [], "total": 0, "page": 3, "page_size": 12}


def test_summary_is_anonymous_and_does_not_expose_or_change_private_fields(
    client: TestClient, catalog: None, migrated_database: Database
) -> None:
    with migrated_database.sessions.begin() as session:
        add_product(session, 1)
    client.cookies.set("midori_session", "invalid-session")
    client.cookies.set("csrf_token", "invalid-csrf")
    with migrated_database.engine.connect() as connection:
        before = connection.execute(select(Inventory.__table__)).all()
    response = client.get(PATH)
    assert response.status_code == 200
    assert response.json() == {
        "items": [
            {
                "id": 1,
                "slug": "product-1",
                "name": "Товар 01",
                "brand": "Aki",
                "country": "Япония",
                "price": "480.15",
                "image_url": "/images/product-placeholder.svg",
                "available": True,
                "rating_average": None,
                "rating_count": 0,
            }
        ],
        "total": 1,
        "page": 1,
        "page_size": 12,
    }
    assert "Set-Cookie" not in response.headers
    assert response.headers["X-Request-ID"]
    with migrated_database.engine.connect() as connection:
        assert connection.execute(select(Inventory.__table__)).all() == before


def test_visibility_requires_published_card_active_branch_brand_sku_and_stock_record(
    client: TestClient, catalog: None, migrated_database: Database
) -> None:
    with migrated_database.sessions.begin() as session:
        add_product(session, 1, category_id=3)
        add_product(session, 2).status = ProductStatus.DRAFT
        add_product(session, 3).status = ProductStatus.ARCHIVED
        add_product(session, 4).published_at = None
        add_product(session, 5, category_id=4)
        add_product(session, 6, category_id=5)
        add_product(session, 7, category_id=6)
        add_product(session, 8, brand_id=3)
        add_product(session, 9).sku.is_active = False
        add_product(session, 10)
        add_product(session, 11)
        session.flush()
        session.execute(delete(Inventory).where(Inventory.sku_id.in_([10, 11])))
        session.execute(delete(Sku).where(Sku.id == 11))
    assert item_ids(client) == [1]
    missing = client.get(f"{PATH}/unknown-product")
    assert missing.status_code == 404
    for product_id in range(2, 12):
        response = client.get(f"{PATH}/product-{product_id}")
        assert response.status_code == 404
        assert response.json()["error"] == missing.json()["error"]
    assert client.get(f"{PATH}/filters").json() == {
        "brands": [{"value": "aki", "label": "Aki"}],
        "countries": [{"value": "JP", "label": "Япония"}],
        "price_range": {"min": "480.15", "max": "480.15"},
    }
    with migrated_database.sessions.begin() as session:
        session.execute(update(Category).where(Category.id == 1).values(is_active=False))
    assert item_ids(client) == []
    assert client.get(f"{PATH}/product-1").status_code == 404
    assert client.get(f"{PATH}/filters").json() == {
        "brands": [],
        "countries": [],
        "price_range": None,
    }
    with migrated_database.sessions.begin() as session:
        session.execute(update(Category).where(Category.id == 1).values(is_active=True))
    assert item_ids(client) == [1]
    assert client.get(f"{PATH}/product-1").status_code == 200


def test_category_includes_active_descendants_and_unknown_or_hidden_filter_is_empty(
    client: TestClient, catalog: None, migrated_database: Database
) -> None:
    with migrated_database.sessions.begin() as session:
        for product_id, category_id in enumerate([1, 2, 3, 7, 5, 6], start=1):
            add_product(session, product_id, category_id=category_id)
    assert item_ids(client, category="care") == [1, 2, 3]
    assert item_ids(client, category=" face ") == [2, 3]
    assert item_ids(client, category="cleansing") == [3]
    for category in ("missing", "hidden", "hidden-child", "inactive-child"):
        assert item_ids(client, category=category) == []


def test_filters_combine_with_inclusive_exact_decimal_bounds_and_reserved_stock(
    client: TestClient, catalog: None, migrated_database: Database
) -> None:
    with migrated_database.sessions.begin() as session:
        add_product(session, 1, name="Пенка", category_id=3, country="KR")
        add_product(session, 2, name="Пенка", category_id=3, country="KR", reserved=5)
        add_product(session, 3, name="Пенка", category_id=3, country="KR", price="480.16")
        add_product(session, 4, name="Пенка", category_id=3, country="JP")
        add_product(session, 5, name="Пенка", category_id=3, brand_id=2, country="KR")
        add_product(session, 6, name="Пенка", category_id=7, country="KR")
        add_product(session, 7, name="Крем", category_id=3, country="KR")
        add_product(session, 8, price="0", on_hand=0, reserved=0)
        add_product(session, 9, price="9999999999.99", country="TH")
    params = {
        "category": "face",
        "q": " ПЕНКА ",
        "brand": "aki",
        "country": "KR",
        "price_min": "480.15",
        "price_max": "480.15",
        "in_stock": "true",
    }
    assert item_ids(client, **params) == [1]
    assert item_ids(client, **{**params, "in_stock": "false"}) == [1, 2]
    assert item_ids(client, price_max="0") == [8]
    assert item_ids(client, price_min="9999999999.99") == [9]
    assert item_ids(client, brand="missing") == []
    assert item_ids(client, country="US") == []
    items = client.get(PATH).json()["items"]
    by_id = {item["id"]: item for item in items}
    assert by_id[1]["country"] == "Южная Корея"
    assert by_id[9]["country"] == "Таиланд"
    assert by_id[9]["price"] == "9999999999.99"
    assert not by_id[2]["available"] and not by_id[8]["available"]


def test_search_is_unicode_case_insensitive_literal_and_parameterized(
    client: TestClient, catalog: None, migrated_database: Database
) -> None:
    with migrated_database.sessions.begin() as session:
        add_product(session, 1, name="Чай Ёлка", brand_id=2)
        add_product(session, 2, name="100% хлопок")
        add_product(session, 3, name="1000 хлопок")
        add_product(session, 4, name="Набор_a/b")
        add_product(session, 5, name="НаборXaXb")
    assert item_ids(client, q=" чАЙ ёЛКА ") == [1]
    assert item_ids(client, q="мИДОРИ") == [1]
    assert sorted(item_ids(client, q="aKI")) == [2, 3, 4, 5]
    assert item_ids(client, q="100%") == [2]
    assert item_ids(client, q="_a/b") == [4]
    assert item_ids(client, q="' OR 1=1 --") == []
    assert item_ids(client, q="Private description") == []


def test_all_sorts_use_id_for_ties_and_newest_uses_publication_date(
    client: TestClient, catalog: None, migrated_database: Database
) -> None:
    with migrated_database.sessions.begin() as session:
        add_product(session, 1, name="B", price="20", published_at=PUBLISHED_AT + timedelta(days=2))
        add_product(session, 2, name="A", price="10", published_at=PUBLISHED_AT + timedelta(days=1))
        add_product(session, 3, name="A", price="10", published_at=PUBLISHED_AT + timedelta(days=1))
        add_product(session, 4, name="C", price="30")
    assert item_ids(client) == [2, 3, 1, 4]
    assert item_ids(client, sort="price_asc") == [2, 3, 1, 4]
    assert item_ids(client, sort="price_desc") == [4, 1, 2, 3]
    assert item_ids(client, sort="newest") == [1, 2, 3, 4]


def test_pagination_has_no_overlap_and_keeps_total_on_out_of_range_pages(
    client: TestClient, catalog: None, migrated_database: Database
) -> None:
    with migrated_database.sessions.begin() as session:
        for product_id in range(1, 27):
            add_product(session, product_id, name="Same", country="CN")
    for page, expected_ids in ((1, range(1, 13)), (2, range(13, 25)), (3, range(25, 27))):
        response = client.get(PATH, params={"page": str(page), "page_size": "12"})
        assert response.status_code == 200
        body = response.json()
        assert [item["id"] for item in body["items"]] == list(expected_ids)
        assert body["total"] == 26 and body["page"] == page and body["page_size"] == 12
        assert all(item["country"] == "Китай" for item in body["items"])
    for page in (4, 2**53 - 1):
        response = client.get(PATH, params={"page": str(page)})
        assert response.status_code == 200
        assert response.json() == {"items": [], "total": 26, "page": page, "page_size": 12}


def test_images_prefer_primary_then_position_and_id_without_duplicate_cards(
    client: TestClient, catalog: None, migrated_database: Database
) -> None:
    with migrated_database.sessions.begin() as session:
        for product_id in range(1, 4):
            add_product(session, product_id)
        session.add_all(
            [
                ProductImage(id=1, product_id=1, url="/first.jpg", position=0),
                ProductImage(id=2, product_id=1, url="/primary.jpg", position=9, is_primary=True),
                ProductImage(id=3, product_id=2, url="/later.jpg", position=2),
                ProductImage(id=4, product_id=2, url="/earlier.jpg", position=1),
                ProductImage(id=5, product_id=2, url="/tie.jpg", position=1),
            ]
        )
    response = client.get(PATH)
    assert response.status_code == 200
    assert response.json()["total"] == 3
    assert [item["image_url"] for item in response.json()["items"]] == [
        "/primary.jpg",
        "/earlier.jpg",
        "/images/product-placeholder.svg",
    ]


def test_count_page_and_images_use_one_snapshot_during_concurrent_archive(
    client: TestClient, catalog: None, migrated_database: Database, app: FastAPI
) -> None:
    with migrated_database.sessions.begin() as session:
        add_product(session, 1)
    statements: list[str] = []

    def archive_after_read(
        connection: Connection,
        cursor: Any,
        statement: str,
        parameters: Any,
        context: ExecutionContext,
        executemany: bool,
    ) -> None:
        statements.append(statement)
        # Another connection changes publication after the SELECT has taken its snapshot.
        with migrated_database.sessions.begin() as other:
            other.execute(
                update(Product).where(Product.id == 1).values(status=ProductStatus.ARCHIVED)
            )

    engine = app.state.database.engine
    event.listen(engine, "after_cursor_execute", archive_after_read)
    try:
        response = client.get(PATH)
    finally:
        event.remove(engine, "after_cursor_execute", archive_after_read)
    assert response.status_code == 200
    assert response.json()["total"] == 1
    assert [item["id"] for item in response.json()["items"]] == [1]
    assert len(statements) == 1
    assert item_ids(client) == []


@pytest.mark.parametrize("product_id", [2**53 - 1, 2**53])
def test_product_ids_are_exact_in_javascript_or_fail_without_partial_data(
    client: TestClient, catalog: None, migrated_database: Database, product_id: int
) -> None:
    with migrated_database.sessions.begin() as session:
        add_product(session, product_id)
    response = client.get(PATH)
    if product_id == 2**53 - 1:
        assert response.status_code == 200
        assert response.json()["items"][0]["id"] == product_id
    else:
        assert response.status_code == 500
        assert response.json()["error"]["code"] == "INTERNAL_ERROR"
        assert str(product_id) not in response.text


def test_empty_filter_dictionaries_are_served_before_the_slug_route(client: TestClient) -> None:
    response = client.get(f"{PATH}/filters")
    assert response.status_code == 200
    assert response.json() == {"brands": [], "countries": [], "price_range": None}


def test_filter_dictionaries_cover_all_visible_pages_and_include_out_of_stock_products(
    client: TestClient, catalog: None, migrated_database: Database
) -> None:
    with migrated_database.sessions.begin() as session:
        session.add(Brand(id=4, slug="unused", name="Unused"))
        for product_id in range(1, 14):
            add_product(session, product_id, price="50.25" if product_id == 1 else "480.15")
        add_product(session, 14, brand_id=2, country="CN", on_hand=0, reserved=0)
        add_product(session, 15, brand_id=2, country="KR")
        add_product(session, 16, brand_id=2, country="TH", price="3000.75")
        add_product(session, 17, brand_id=3, country="US", price="9999999999.99")
        add_product(session, 18, category_id=5, country="DE", price="0.00")
    expected = {
        "brands": [{"value": "aki", "label": "Aki"}, {"value": "midori", "label": "Мидори"}],
        "countries": [
            {"value": "CN", "label": "Китай"},
            {"value": "TH", "label": "Таиланд"},
            {"value": "KR", "label": "Южная Корея"},
            {"value": "JP", "label": "Япония"},
        ],
        "price_range": {"min": "50.25", "max": "3000.75"},
    }
    response = client.get(f"{PATH}/filters")
    assert response.status_code == 200
    assert response.json() == expected
    # Saved list filters must not turn the global dictionaries into page-specific options.
    assert (
        client.get(
            f"{PATH}/filters",
            params={"q": "absent", "page": "99", "in_stock": "true", "brand": "aki"},
        ).json()
        == expected
    )
    with migrated_database.sessions.begin() as session:
        session.execute(update(Brand).where(Brand.id == 2).values(name="Aki"))
    assert client.get(f"{PATH}/filters").json()["brands"] == [
        {"value": "aki", "label": "Aki"},
        {"value": "midori", "label": "Aki"},
    ]


def test_product_detail_has_exact_sale_unit_metadata_and_ordered_images(
    client: TestClient, catalog: None, migrated_database: Database
) -> None:
    with migrated_database.sessions.begin() as session:
        product = add_product(session, 1, category_id=3, price="480.15", country="KR")
        product.description = "Описание"
        product.ingredients = "Состав"
        product.manufacturer = "Aki Goods"
        product.characteristics = {"Форма": "Пенка", "Объем": "150 мл"}
        product.sku.net_quantity = Decimal("150.125")
        product.sku.barcode = "private-barcode"
        product.images = [
            ProductImage(id=11, url="/later.jpg", position=2),
            ProductImage(id=12, url="/first.jpg", position=1, alt="Вид сбоку"),
            ProductImage(id=13, url="https://example.com/primary.jpg", position=9, is_primary=True),
            ProductImage(id=14, url="/tie.jpg", position=1),
        ]
    response = client.get(f"{PATH}/product-1")
    assert response.status_code == 200
    assert response.json() == {
        "id": 1,
        "slug": "product-1",
        "name": "Товар 01",
        "brand": "Aki",
        "country": "Южная Корея",
        "manufacturer": "Aki Goods",
        "description": "Описание",
        "ingredients": "Состав",
        "category": {"slug": "cleansing", "name": "Очищение"},
        "images": [
            {"id": 13, "url": "https://example.com/primary.jpg", "alt": "", "is_primary": True},
            {"id": 12, "url": "/first.jpg", "alt": "Вид сбоку", "is_primary": False},
            {"id": 14, "url": "/tie.jpg", "alt": "", "is_primary": False},
            {"id": 11, "url": "/later.jpg", "alt": "", "is_primary": False},
        ],
        "sku": {
            "id": 1,
            "sku": "MID-1",
            "price": "480.15",
            "net_quantity": "150.125",
            "net_unit": "PCS",
            "is_active": True,
            "available": True,
            "max_quantity": 3,
        },
        "characteristics": [
            {"label": "Объем", "value": "150 мл"},
            {"label": "Форма", "value": "Пенка"},
        ],
        "rating_average": None,
        "rating_count": 0,
    }
    assert "private-" not in response.text


def test_detail_allows_empty_optional_text_and_preserves_numeric_limits_and_article(
    client: TestClient, catalog: None, migrated_database: Database
) -> None:
    with migrated_database.sessions.begin() as session:
        product = add_product(session, 1, price="9999999999.99", country="ZZ", reserved=5)
        product.sku.net_quantity = Decimal("99999999.999")
        product.sku.sku = "aki_001 / 30"
        product.description = ""
    response = client.get(f"{PATH}/product-1")
    assert response.status_code == 200
    body = response.json()
    assert (body["manufacturer"], body["description"], body["ingredients"]) == ("", "", "")
    assert body["images"] == [] and body["characteristics"] == []
    assert body["country"] == "ZZ"
    assert body["sku"]["price"] == "9999999999.99"
    assert body["sku"]["net_quantity"] == "99999999.999"
    assert body["sku"]["sku"] == "aki_001 / 30"
    assert body["sku"]["is_active"] and not body["sku"]["available"]
    assert body["sku"]["max_quantity"] == 0
    assert not client.get(PATH).json()["items"][0]["available"]


@pytest.mark.parametrize(
    "on_hand,reserved,expected", [(0, 0, 0), (3, 0, 3), (5, 2, 3), (5, 5, 0), (150, 1, 99)]
)
def test_detail_purchase_limit_excludes_reserved_stock_and_caps_each_cart_line(
    client: TestClient,
    catalog: None,
    migrated_database: Database,
    on_hand: int,
    reserved: int,
    expected: int,
) -> None:
    with migrated_database.sessions.begin() as session:
        add_product(session, 1, on_hand=on_hand, reserved=reserved)
    response = client.get(f"{PATH}/product-1")
    assert response.status_code == 200, response.text
    sku = response.json()["sku"]
    assert sku["max_quantity"] == expected
    assert sku["available"] is (expected > 0)
    assert "on_hand" not in sku and "reserved" not in sku
    with migrated_database.sessions() as session:
        inventory = session.get(Inventory, 1)
        assert inventory is not None
        assert (inventory.on_hand, inventory.reserved) == (on_hand, reserved)


@pytest.mark.parametrize("endpoint", ["filters", "product-1"])
def test_new_product_reads_use_one_snapshot_without_requiring_auth_or_changing_stock(
    client: TestClient, catalog: None, migrated_database: Database, app: FastAPI, endpoint: str
) -> None:
    with migrated_database.sessions.begin() as session:
        add_product(session, 1)
    with migrated_database.engine.connect() as connection:
        before = connection.execute(select(Inventory.__table__)).all()
    statements: list[str] = []

    def archive_after_read(
        connection: Connection,
        cursor: Any,
        statement: str,
        parameters: Any,
        context: ExecutionContext,
        executemany: bool,
    ) -> None:
        statements.append(statement)
        with migrated_database.sessions.begin() as other:
            other.execute(
                update(Product).where(Product.id == 1).values(status=ProductStatus.ARCHIVED)
            )

    engine = app.state.database.engine
    client.cookies.set("midori_session", "invalid-session")
    client.cookies.set("csrf_token", "invalid-csrf")
    event.listen(engine, "after_cursor_execute", archive_after_read)
    try:
        response = client.get(f"{PATH}/{endpoint}")
    finally:
        event.remove(engine, "after_cursor_execute", archive_after_read)
    assert response.status_code == 200
    assert "Set-Cookie" not in response.headers
    assert len(statements) == 1
    if endpoint == "filters":
        assert response.json()["brands"] == [{"value": "aki", "label": "Aki"}]
        assert client.get(f"{PATH}/{endpoint}").json() == {
            "brands": [],
            "countries": [],
            "price_range": None,
        }
    else:
        assert response.json()["id"] == 1 and response.json()["images"] == []
        assert client.get(f"{PATH}/{endpoint}").status_code == 404
    with migrated_database.engine.connect() as connection:
        assert connection.execute(select(Inventory.__table__)).all() == before


@pytest.mark.parametrize("endpoint", ["filters", "product-1"])
def test_new_product_reads_fail_safely_and_allow_retry(
    client: TestClient, catalog: None, migrated_database: Database, app: FastAPI, endpoint: str
) -> None:
    with migrated_database.sessions.begin() as session:
        add_product(session, 1)

    def fail_query(
        connection: Connection,
        cursor: Any,
        statement: str,
        parameters: Any,
        context: ExecutionContext,
        executemany: bool,
    ) -> None:
        raise SQLAlchemyError("private-query-and-credentials")

    engine = app.state.database.engine
    event.listen(engine, "before_cursor_execute", fail_query)
    try:
        response = client.get(f"{PATH}/{endpoint}")
    finally:
        event.remove(engine, "before_cursor_execute", fail_query)
    assert response.status_code == 500
    assert response.json()["error"]["code"] == "INTERNAL_ERROR"
    assert response.json()["request_id"] == response.headers["X-Request-ID"]
    assert "private-" not in response.text
    assert client.get(f"{PATH}/{endpoint}").status_code == 200


def test_invalid_stored_image_urls_fail_without_exposing_values(
    client: TestClient, catalog: None, migrated_database: Database
) -> None:
    with migrated_database.sessions.begin() as session:
        product = add_product(session, 1)
        product.images = [ProductImage(id=1, url="/valid.jpg")]
    for url in (
        "http://private.example/image.jpg",
        "//private.example/image.jpg",
        "https://private:password@example.com/image.jpg",
        "/private\\image.jpg",
        "/private image.jpg",
        "private.jpg",
        "javascript:private",
    ):
        with migrated_database.sessions.begin() as session:
            session.execute(update(ProductImage).where(ProductImage.id == 1).values(url=url))
        response = client.get(f"{PATH}/product-1")
        assert response.status_code == 500
        assert response.json()["error"]["code"] == "INTERNAL_ERROR"
        assert "private" not in response.text


@pytest.mark.parametrize("field", ["sku", "image"])
@pytest.mark.parametrize("identifier", [2**53 - 1, 2**53])
def test_detail_ids_preserve_javascript_precision_or_fail_safely(
    client: TestClient, catalog: None, migrated_database: Database, field: str, identifier: int
) -> None:
    with migrated_database.sessions.begin() as session:
        product = add_product(session, 1)
        if field == "sku":
            product.sku.id = identifier
        else:
            product.images = [ProductImage(id=identifier, url="/image.jpg")]
    response = client.get(f"{PATH}/product-1")
    if identifier == 2**53 - 1:
        assert response.status_code == 200
        body = response.json()
        assert (body["sku"]["id"] if field == "sku" else body["images"][0]["id"]) == identifier
    else:
        assert response.status_code == 500
        assert response.json()["error"]["code"] == "INTERNAL_ERROR"
        assert str(identifier) not in response.text


def test_detail_accepts_the_longest_product_slug(
    client: TestClient, catalog: None, migrated_database: Database
) -> None:
    with migrated_database.sessions.begin() as session:
        add_product(session, 1).slug = "a" * 200
    response = client.get(f"{PATH}/{'a' * 200}")
    assert response.status_code == 200
    assert response.json()["slug"] == "a" * 200
