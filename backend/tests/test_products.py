"""Public product queries filter, count and paginate real PostgreSQL rows."""

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Connection, ExecutionContext, delete, event, select, update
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
    with migrated_database.sessions.begin() as session:
        session.execute(update(Category).where(Category.id == 1).values(is_active=False))
    assert item_ids(client) == []
    with migrated_database.sessions.begin() as session:
        session.execute(update(Category).where(Category.id == 1).values(is_active=True))
    assert item_ids(client) == [1]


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
    assert by_id[9]["country"] == "TH"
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
    assert item_ids(client, q="aKI") == [2, 3, 5, 4]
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
