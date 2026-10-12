"""Local fixtures are repeatable, transactional and preserve previously edited data."""

from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal
from threading import Barrier

import pytest
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from app.db.session import Database
from app.models import Brand, Category, Inventory, NetUnit, Product, ProductImage, Sku
from app.schemas.product import ProductQuery
from app.services.catalog_seed import SeedResult, seed_catalog
from app.services.products import (
    PRODUCT_PLACEHOLDER,
    get_public_product,
    list_product_filters,
    list_public_products,
)

pytestmark = pytest.mark.postgres


def test_seed_creates_complete_cards_and_varied_public_scenarios(
    migrated_database: Database,
) -> None:
    with migrated_database.sessions() as session:
        assert seed_catalog(session) == SeedResult(created=60, skipped=0)
        for model, count in (
            (Category, 8),
            (Brand, 4),
            (Product, 60),
            (Sku, 60),
            (Inventory, 60),
            (ProductImage, 40),
        ):
            assert session.scalar(select(func.count()).select_from(model)) == count
        page = list_public_products(session, ProductQuery())
        assert page.total == 45
        assert len(page.items) == 12
        assert all(item.image_url == PRODUCT_PLACEHOLDER for item in page.items)
        assert list_public_products(session, ProductQuery(in_stock=True)).total == 33
        assert list_public_products(session, ProductQuery(q="ПЕНКА")).total > 0
        assert list_public_products(session, ProductQuery(category="demo-hidden")).total == 0
        filters = list_product_filters(session)
        assert {item.value for item in filters.brands} == {"demo-aki", "demo-mori", "demo-sora"}
        assert {item.value for item in filters.countries} == {"JP", "KR", "CN"}
        detail = get_public_product(session, "demo-product-000002")
        assert detail.sku.price == "330.62"
        assert detail.sku.net_quantity == "50.000"
        assert detail.sku.sku == "DEMO-000002"
        assert detail.images[0].url == PRODUCT_PLACEHOLDER
        assert get_public_product(session, "demo-product-000003").images == []


def test_reseed_and_extension_preserve_edits_balances_and_identifiers(
    migrated_database: Database,
) -> None:
    with migrated_database.sessions() as session:
        seed_catalog(session)
        product = session.scalar(select(Product).where(Product.slug == "demo-product-000002"))
        assert product is not None
        original_id = product.id
        product.name = "Измененная карточка"
        product.sku.price = Decimal("999.99")
        product.sku.is_active = False
        product.sku.inventory.on_hand = 100
        product.sku.inventory.reserved = 99
        product.brand.name = "Измененный бренд"
        product.category.is_active = False
        session.commit()
        assert seed_catalog(session) == SeedResult(created=0, skipped=60)
        assert seed_catalog(session, product_count=65) == SeedResult(created=5, skipped=60)
        assert seed_catalog(session, product_count=10) == SeedResult(created=0, skipped=10)
    with migrated_database.sessions() as session:
        product = session.get(Product, original_id)
        assert product is not None
        assert product.name == "Измененная карточка"
        assert product.sku.price == Decimal("999.99")
        assert not product.sku.is_active
        assert product.sku.inventory.on_hand == 100
        assert product.sku.inventory.reserved == 99
        assert product.brand.name == "Измененный бренд"
        assert not product.category.is_active
        assert session.scalar(select(func.count()).select_from(Product)) == 65


def test_article_conflict_rolls_back_all_new_data(migrated_database: Database) -> None:
    with migrated_database.sessions() as session:
        category = Category(slug="existing", name="Своя категория")
        brand = Brand(slug="existing", name="Свой бренд")
        existing = Product(
            slug="existing",
            name="Свой товар",
            country_of_origin="JP",
            category=category,
            brand=brand,
            sku=Sku(
                sku="DEMO-000502",
                price=Decimal("1.23"),
                net_quantity=Decimal("1"),
                net_unit=NetUnit.PCS,
                inventory=Inventory(on_hand=7, reserved=3),
            ),
        )
        session.add(existing)
        session.commit()
        with pytest.raises(IntegrityError):
            seed_catalog(session, product_count=505)
        for model in (Category, Brand, Product, Sku, Inventory):
            assert session.scalar(select(func.count()).select_from(model)) == 1
        assert session.scalar(select(func.count()).select_from(ProductImage)) == 0
        assert existing.sku.inventory.available == 4


def test_simultaneous_seed_runs_do_not_duplicate_cards(migrated_database: Database) -> None:
    barrier = Barrier(2)

    def run() -> SeedResult:
        with migrated_database.sessions() as session:
            barrier.wait(timeout=10)
            return seed_catalog(session, product_count=20)

    with ThreadPoolExecutor(max_workers=2) as executor:
        futures = [executor.submit(run) for _ in range(2)]
        results = [future.result(timeout=30) for future in futures]
    assert sorted(result.created for result in results) == [0, 20]
    assert sorted(result.skipped for result in results) == [0, 20]
    with migrated_database.sessions() as session:
        for model in (Product, Sku, Inventory):
            assert session.scalar(select(func.count()).select_from(model)) == 20
