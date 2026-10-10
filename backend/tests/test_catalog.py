"""Catalog creation persists a complete draft and never leaves partial stock data."""

from decimal import Decimal
from typing import Any

import pytest
from sqlalchemy import Connection, ExecutionContext, delete, event, func, select, update
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import Session

from app.db.session import Database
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
from app.schemas.catalog import ProductCreate, SkuCreate
from app.services.catalog import create_product

pytestmark = pytest.mark.postgres


@pytest.fixture
def references(migrated_database: Database) -> tuple[Category, Brand]:
    with migrated_database.sessions.begin() as session:
        category = Category(name="Уход", slug="care")
        brand = Brand(name="Мидори", slug="midori")
        session.add_all([category, brand])
    return category, brand


@pytest.fixture
def product_data(references: tuple[Category, Brand]) -> ProductCreate:
    category, brand = references
    return ProductCreate(
        name="  Пенка для умывания  ",
        slug="cleansing-foam",
        category_id=category.id,
        brand_id=brand.id,
        country_of_origin="JP",
        description="Описание товара",
        manufacturer="Midori Goods",
        ingredients="Состав товара",
        characteristics={"Тип": "Пенка"},
        sku=SkuCreate(
            sku=" MID-001 ",
            barcode="1234567890",
            price=Decimal("480.15"),
            net_quantity=Decimal("150.125"),
            net_unit=NetUnit.ML,
        ),
    )


def counts(session: Session) -> tuple[int, int, int]:
    products = session.scalar(select(func.count()).select_from(Product)) or 0
    skus = session.scalar(select(func.count()).select_from(Sku)) or 0
    inventory = session.scalar(select(func.count()).select_from(Inventory)) or 0
    return products, skus, inventory


def test_create_draft_persists_exact_decimals_one_sku_and_zero_stock(
    migrated_database: Database, product_data: ProductCreate
) -> None:
    with migrated_database.sessions() as session:
        product = create_product(session, product_data)
        product_id = product.id
        assert not session.in_transaction()
    with migrated_database.sessions() as session:
        saved = session.get(Product, product_id)
        assert saved is not None
        assert saved.name == "Пенка для умывания"
        assert saved.status is ProductStatus.DRAFT
        assert saved.published_at is None
        assert saved.created_at.tzinfo is not None
        assert saved.updated_at == saved.created_at
        assert saved.category.id == product_data.category_id
        assert saved.brand.id == product_data.brand_id
        assert saved.characteristics == {"Тип": "Пенка"}
        assert saved.images == []
        assert saved.sku.sku == "MID-001"
        assert saved.sku.price == Decimal("480.15")
        assert saved.sku.net_quantity == Decimal("150.125")
        assert saved.sku.net_unit is NetUnit.ML
        assert saved.sku.is_active
        assert saved.sku.inventory.sku_id == saved.sku.id
        assert (saved.sku.inventory.on_hand, saved.sku.inventory.reserved) == (0, 0)
        assert saved.sku.inventory.available == 0
        assert counts(session) == (1, 1, 1)


@pytest.mark.parametrize("stage", ["inventory", "commit"])
def test_failure_rolls_back_product_sku_and_stock_and_allows_retry(
    migrated_database: Database, product_data: ProductCreate, stage: str
) -> None:
    def reject_inventory(
        connection: Connection,
        cursor: Any,
        statement: str,
        parameters: Any,
        context: ExecutionContext,
        executemany: bool,
    ) -> None:
        if statement.startswith("INSERT INTO inventory"):
            raise SQLAlchemyError("Simulated inventory write failure")

    def reject_commit(session: Session) -> None:
        raise SQLAlchemyError("Simulated commit failure")

    with migrated_database.sessions() as session:
        if stage == "inventory":
            event.listen(migrated_database.engine, "before_cursor_execute", reject_inventory)
        else:
            event.listen(session, "before_commit", reject_commit)
        try:
            with pytest.raises(SQLAlchemyError):
                create_product(session, product_data)
            assert not session.in_transaction()
        finally:
            if stage == "inventory":
                event.remove(migrated_database.engine, "before_cursor_execute", reject_inventory)
            else:
                event.remove(session, "before_commit", reject_commit)
        assert counts(session) == (0, 0, 0)
        assert session.scalar(select(func.count()).select_from(Category)) == 1
        assert session.scalar(select(func.count()).select_from(Brand)) == 1
    with migrated_database.sessions() as session:
        create_product(session, product_data)
        assert counts(session) == (1, 1, 1)


def test_other_connection_cannot_see_partially_created_draft(
    migrated_database: Database, product_data: ProductCreate
) -> None:
    observed: list[tuple[int, int, int]] = []

    def observe(
        connection: Connection,
        cursor: Any,
        statement: str,
        parameters: Any,
        context: ExecutionContext,
        executemany: bool,
    ) -> None:
        if statement.startswith("INSERT INTO inventory"):
            with migrated_database.sessions() as other:
                observed.append(counts(other))

    event.listen(migrated_database.engine, "before_cursor_execute", observe)
    try:
        with migrated_database.sessions() as session:
            create_product(session, product_data)
    finally:
        event.remove(migrated_database.engine, "before_cursor_execute", observe)
    assert observed == [(0, 0, 0)]
    with migrated_database.sessions() as session:
        assert counts(session) == (1, 1, 1)


def test_duplicate_article_rolls_back_the_entire_new_card(
    migrated_database: Database, product_data: ProductCreate
) -> None:
    with migrated_database.sessions() as session:
        original = create_product(session, product_data)
        conflicting = product_data.model_copy(update={"slug": "another-foam"})
        with pytest.raises(IntegrityError):
            create_product(session, conflicting)
        assert not session.in_transaction()
        assert counts(session) == (1, 1, 1)
        assert session.get(Product, original.id) is original


@pytest.mark.parametrize("field", ["category_id", "brand_id"])
def test_missing_reference_prevents_partial_creation(
    migrated_database: Database, product_data: ProductCreate, field: str
) -> None:
    missing = product_data.model_copy(update={field: 999_999})
    with migrated_database.sessions() as session:
        with pytest.raises(IntegrityError):
            create_product(session, missing)
        assert not session.in_transaction()
        assert counts(session) == (0, 0, 0)


@pytest.fixture
def product(migrated_database: Database, product_data: ProductCreate) -> Product:
    with migrated_database.sessions() as session:
        return create_product(session, product_data)


def test_second_sku_for_same_product_is_rejected_by_database(
    migrated_database: Database, product: Product
) -> None:
    with pytest.raises(IntegrityError), migrated_database.sessions.begin() as session:
        session.add(
            Sku(
                product_id=product.id,
                sku="MID-002",
                price=Decimal("0"),
                net_quantity=Decimal("1"),
                net_unit=NetUnit.PCS,
            )
        )
    with migrated_database.sessions() as session:
        assert counts(session) == (1, 1, 1)


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("price", Decimal("-0.01")),
        ("price", Decimal("NaN")),
        ("net_quantity", Decimal("0")),
        ("net_quantity", Decimal("-1")),
        ("net_quantity", Decimal("NaN")),
        ("barcode", "   "),
    ],
)
def test_invalid_sale_unit_values_are_rejected_without_schema_validation(
    migrated_database: Database, product: Product, field: str, value: object
) -> None:
    with pytest.raises(IntegrityError), migrated_database.sessions.begin() as session:
        session.execute(update(Sku).where(Sku.id == product.sku.id).values({field: value}))


@pytest.mark.parametrize(("on_hand", "reserved"), [(-1, 0), (0, -1), (2, 3)])
def test_inventory_rejects_negative_or_excessive_reserves(
    migrated_database: Database, product: Product, on_hand: int, reserved: int
) -> None:
    with pytest.raises(IntegrityError), migrated_database.sessions.begin() as session:
        session.execute(
            update(Inventory)
            .where(Inventory.sku_id == product.sku.id)
            .values(on_hand=on_hand, reserved=reserved)
        )
    with migrated_database.sessions() as session:
        balance = session.get(Inventory, product.sku.id)
        assert balance is not None and balance.available == 0


def test_category_hierarchy_image_order_and_derived_availability(
    migrated_database: Database, product: Product
) -> None:
    with migrated_database.sessions.begin() as session:
        parent = session.get(Category, product.category_id)
        child = Category(name="Лицо", slug="face", parent=parent, sort_order=2)
        session.add(child)
        session.add_all(
            [
                ProductImage(product_id=product.id, url="/media/second.webp", position=2),
                ProductImage(product_id=product.id, url="/media/first.webp", is_primary=True),
            ]
        )
        session.execute(
            update(Inventory)
            .where(Inventory.sku_id == product.sku.id)
            .values(on_hand=8, reserved=3)
        )
    with migrated_database.sessions() as session:
        saved = session.get(Product, product.id)
        assert saved is not None
        assert saved.category.children[0].parent is saved.category
        assert saved.category.children[0].sort_order == 2
        assert [image.url for image in saved.images] == ["/media/first.webp", "/media/second.webp"]
        assert saved.sku.inventory.available == 5


@pytest.mark.parametrize("entity", ["category", "brand", "product", "sku"])
def test_referenced_catalog_rows_cannot_be_cascade_deleted(
    migrated_database: Database, product: Product, entity: str
) -> None:
    with pytest.raises(IntegrityError), migrated_database.sessions.begin() as session:
        if entity == "category":
            session.execute(delete(Category).where(Category.id == product.category_id))
        elif entity == "brand":
            session.execute(delete(Brand).where(Brand.id == product.brand_id))
        elif entity == "product":
            session.execute(delete(Product).where(Product.id == product.id))
        else:
            session.execute(delete(Sku).where(Sku.id == product.sku.id))
    with migrated_database.sessions() as session:
        assert counts(session) == (1, 1, 1)
