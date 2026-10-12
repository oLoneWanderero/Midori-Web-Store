"""Append deterministic local catalog fixtures without resetting existing records."""

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.orm import Session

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
from app.services.products import PRODUCT_PLACEHOLDER

DEFAULT_PRODUCT_COUNT = 60
MAX_PRODUCT_COUNT = 100_000
BATCH_SIZE = 500


@dataclass(frozen=True)
class CategoryFixture:
    slug: str
    name: str
    parent: str | None = None
    active: bool = True


CATEGORIES = (
    CategoryFixture("demo-care", "Уход"),
    CategoryFixture("demo-face", "Уход за лицом", "demo-care"),
    CategoryFixture("demo-cleansing", "Очищение", "demo-face"),
    CategoryFixture("demo-supplements", "Витамины и добавки"),
    CategoryFixture("demo-home", "Для дома"),
    CategoryFixture("demo-tea", "Чай"),
    CategoryFixture("demo-hidden", "Скрытая категория", active=False),
    CategoryFixture("demo-hidden-child", "Скрытая подкатегория", "demo-hidden"),
)
BRANDS = (("demo-aki", "Aki"), ("demo-mori", "Mori"), ("demo-sora", "Sora"))


@dataclass(frozen=True)
class ProductFixture:
    name: str
    category: str
    quantity: str
    unit: NetUnit


PRODUCTS = (
    ProductFixture("Пенка для умывания", "demo-cleansing", "150", NetUnit.ML),
    ProductFixture("Крем для рук", "demo-care", "50", NetUnit.ML),
    ProductFixture("Витамин C", "demo-supplements", "30", NetUnit.PCS),
    ProductFixture("Тканевая сумка", "demo-home", "1", NetUnit.PCS),
    ProductFixture("Зеленый чай", "demo-tea", "100", NetUnit.G),
    ProductFixture("Настольный органайзер", "demo-home", "1", NetUnit.PCS),
)


@dataclass(frozen=True)
class SeedResult:
    created: int
    skipped: int


def seed_references(session: Session) -> tuple[dict[str, Category], dict[str, Brand]]:
    categories = {
        category.slug: category
        for category in session.scalars(
            select(Category).where(Category.slug.in_([item.slug for item in CATEGORIES]))
        )
    }
    # Parents precede children, including when extending an existing dataset.
    for position, item in enumerate(CATEGORIES):
        if item.slug not in categories:
            category = Category(
                slug=item.slug,
                name=item.name,
                parent_id=categories[item.parent].id if item.parent else None,
                sort_order=position,
                is_active=item.active,
            )
            session.add(category)
            session.flush()
            categories[item.slug] = category

    brand_fixtures = (*BRANDS, ("demo-inactive", "Неактивный бренд"))
    brands = {
        brand.slug: brand
        for brand in session.scalars(
            select(Brand).where(Brand.slug.in_([slug for slug, _ in brand_fixtures]))
        )
    }
    for slug, name in brand_fixtures:
        if slug not in brands:
            brand = Brand(slug=slug, name=name, is_active=slug != "demo-inactive")
            session.add(brand)
            brands[slug] = brand
    session.flush()
    return categories, brands


def product_fixture(
    number: int, categories: dict[str, Category], brands: dict[str, Brand]
) -> Product:
    template = PRODUCTS[(number - 1) % len(PRODUCTS)]
    scenario = number % 20
    brand_slug, _ = BRANDS[((number - 1) // len(PRODUCTS)) % len(BRANDS)]
    brand = brands["demo-inactive" if scenario == 17 else brand_slug]
    category = categories["demo-hidden-child" if scenario == 19 else template.category]
    status = {15: ProductStatus.DRAFT, 16: ProductStatus.ARCHIVED}.get(
        scenario, ProductStatus.PUBLISHED
    )
    on_hand = 0 if number % 10 == 0 else 20 + number % 30
    reserved = on_hand if number % 10 == 1 else min(number % 5, on_hand)
    product = Product(
        slug=f"demo-product-{number:06d}",
        name=f"{template.name} {brand.name} {number:06d}",
        category_id=category.id,
        brand_id=brand.id,
        country_of_origin=("JP", "KR", "CN")[((number - 1) // 3) % 3],
        manufacturer=f"{brand.name} Goods",
        description=f"{template.name}. Демонстрационная карточка каталога.",
        ingredients="",
        characteristics={"Упаковка": f"{template.quantity} {template.unit.value}"},
        status=status,
        published_at=(
            None
            if status == ProductStatus.DRAFT
            else datetime(2026, 1, 1, tzinfo=UTC) + timedelta(minutes=number)
        ),
        sku=Sku(
            sku=f"DEMO-{number:06d}",
            price=Decimal(18_000 + (number * 7_531) % 300_000) / 100,
            net_quantity=Decimal(template.quantity),
            net_unit=template.unit,
            is_active=scenario != 18,
            inventory=Inventory(on_hand=on_hand, reserved=reserved),
        ),
    )
    if number % 3:
        product.images = [ProductImage(url=PRODUCT_PLACEHOLDER, alt=product.name, is_primary=True)]
    return product


def seed_catalog(session: Session, *, product_count: int = DEFAULT_PRODUCT_COUNT) -> SeedResult:
    """Commit the entire addition, or roll back every new record on failure."""
    if isinstance(product_count, bool) or not 1 <= product_count <= MAX_PRODUCT_COUNT:
        raise ValueError("Product count is outside the supported range")
    created = 0
    with session.begin():
        # Serialize only this command; concurrent runs cannot duplicate natural keys.
        session.execute(select(func.pg_advisory_xact_lock(0x4D49444F, 0x53454544)))
        categories, brands = seed_references(session)
        for start in range(1, product_count + 1, BATCH_SIZE):
            numbers = range(start, min(start + BATCH_SIZE, product_count + 1))
            slugs = [f"demo-product-{number:06d}" for number in numbers]
            existing = set(session.scalars(select(Product.slug).where(Product.slug.in_(slugs))))
            additions = [
                product_fixture(number, categories, brands)
                for number, slug in zip(numbers, slugs, strict=True)
                if slug not in existing
            ]
            session.add_all(additions)
            session.flush()
            created += len(additions)
    return SeedResult(created=created, skipped=product_count - created)
