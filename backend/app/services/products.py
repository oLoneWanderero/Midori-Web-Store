"""Filter and paginate visible products in one PostgreSQL snapshot."""

from decimal import Decimal
from typing import Any

from sqlalchemy import ColumnElement, Select, false, func, or_, select, true
from sqlalchemy.orm import Session
from sqlalchemy.sql.selectable import CTE

from app.core.errors import ApiError
from app.models import Brand, Category, Inventory, Product, ProductImage, ProductStatus, Sku
from app.schemas.product import (
    FilterOptionResponse,
    ProductCategoryResponse,
    ProductCharacteristicResponse,
    ProductDetailResponse,
    ProductFiltersResponse,
    ProductImageResponse,
    ProductPageResponse,
    ProductPriceRangeResponse,
    ProductQuery,
    ProductSkuResponse,
    ProductSort,
    ProductSummaryResponse,
)
from app.services.categories import public_category_ids
from app.services.product_ratings import product_ratings_query, round_rating_average

COUNTRY_NAMES = {"JP": "Япония", "KR": "Южная Корея", "CN": "Китай", "TH": "Таиланд"}
PRODUCT_PLACEHOLDER = "/images/product-placeholder.svg"


def matching_category_ids(slug: str | None) -> CTE:
    visible = public_category_ids()
    if slug is None:
        return visible
    descendants = (
        select(Category.id)
        .join(visible, Category.id == visible.c.id)
        .where(Category.slug == slug)
        .cte("selected_categories", recursive=True)
    )
    return descendants.union_all(
        select(Category.id)
        .join(descendants, Category.parent_id == descendants.c.id)
        .where(Category.is_active.is_(True))
    )


def product_order(source: CTE, sort: ProductSort) -> tuple[ColumnElement[Any], ...]:
    sorts = {
        ProductSort.NAME_ASC: source.c.name.asc(),
        ProductSort.PRICE_ASC: source.c.price.asc(),
        ProductSort.PRICE_DESC: source.c.price.desc(),
        ProductSort.NEWEST: source.c.published_at.desc(),
        ProductSort.RATING_DESC: source.c.rating_average.desc().nulls_last(),
        ProductSort.RATING_ASC: source.c.rating_average.asc().nulls_last(),
    }
    return sorts[sort], source.c.id.asc()


def public_product_query(
    category_slug: str | None = None,
) -> Select[Product, Brand, Category, Sku, bool]:
    """Keep visibility identical for summaries, details and filter dictionaries."""
    categories = matching_category_ids(category_slug)
    return (
        select(
            Product,
            Brand,
            Category,
            Sku,
            (Inventory.on_hand > Inventory.reserved).label("available"),
        )
        .select_from(Product)
        .join(Category, Product.category_id == Category.id)
        .join(Brand, Product.brand_id == Brand.id)
        .join(Sku, Sku.product_id == Product.id)
        .join(Inventory, Inventory.sku_id == Sku.id)
        .join(categories, Product.category_id == categories.c.id)
        .where(
            Product.status == ProductStatus.PUBLISHED,
            Product.published_at.is_not(None),
            Brand.is_active.is_(True),
            Sku.is_active.is_(True),
        )
    )


def product_page_query(filters: ProductQuery) -> Select[Any]:
    """Build the actual API statement, also used for EXPLAIN checks."""
    available = Inventory.on_hand > Inventory.reserved
    ratings = product_ratings_query().subquery("product_ratings")
    matching = (
        public_product_query(filters.category)
        .outerjoin(ratings, ratings.c.product_id == Product.id)
        .with_only_columns(
            Product.id,
            Product.slug,
            Product.name,
            Brand.name.label("brand"),
            Product.country_of_origin.label("country"),
            Sku.price,
            available.label("available"),
            Product.published_at,
            ratings.c.rating_average,
            func.coalesce(ratings.c.rating_count, 0).label("rating_count"),
        )
    )
    if filters.q:
        matching = matching.where(
            or_(
                Product.name.collate("pg_unicode_fast").icontains(filters.q, autoescape=True),
                Brand.name.collate("pg_unicode_fast").icontains(filters.q, autoescape=True),
            )
        )
    if filters.brand is not None:
        matching = matching.where(Brand.slug == filters.brand)
    if filters.country is not None:
        matching = matching.where(Product.country_of_origin == filters.country)
    if filters.price_min is not None:
        matching = matching.where(Sku.price >= Decimal(filters.price_min))
    if filters.price_max is not None:
        matching = matching.where(Sku.price <= Decimal(filters.price_max))
    if filters.rating_min is not None:
        matching = matching.where(ratings.c.rating_average >= Decimal(filters.rating_min))
    if filters.in_stock:
        matching = matching.where(available)

    filtered = matching.cte("filtered_products")
    page = (
        select(filtered)
        .order_by(*product_order(filtered, filters.sort))
        .limit(filters.page_size)
        .offset((filters.page - 1) * filters.page_size)
        .cte("product_page")
    )
    total = select(func.count().label("total")).select_from(filtered).cte("product_total")
    image = (
        select(ProductImage.url)
        .where(ProductImage.product_id == page.c.id)
        .order_by(ProductImage.is_primary.desc(), ProductImage.position, ProductImage.id)
        .limit(1)
        .scalar_subquery()
    )
    # The left join retains total even when the requested page has no items.
    return (
        select(
            page.c.id,
            page.c.slug,
            page.c.name,
            page.c.brand,
            page.c.country,
            page.c.price,
            page.c.available,
            page.c.rating_average,
            page.c.rating_count,
            func.coalesce(image, PRODUCT_PLACEHOLDER).label("image_url"),
            total.c.total,
        )
        .select_from(total.outerjoin(page, true()))
        .order_by(*product_order(page, filters.sort))
    )


def list_public_products(session: Session, filters: ProductQuery) -> ProductPageResponse:
    rows = session.execute(product_page_query(filters)).all()
    return ProductPageResponse(
        items=[
            ProductSummaryResponse(
                id=row.id,
                slug=row.slug,
                name=row.name,
                brand=row.brand,
                country=COUNTRY_NAMES.get(row.country, row.country),
                price=format(row.price, ".2f"),
                image_url=row.image_url,
                available=row.available,
                rating_average=round_rating_average(row.rating_average),
                rating_count=row.rating_count,
            )
            for row in rows
            if row.id is not None
        ],
        total=rows[0].total,
        page=filters.page,
        page_size=filters.page_size,
    )


def product_filters_query() -> Select[str, str, str, Decimal, Decimal]:
    # Dictionaries and price limits use the same snapshot of the entire visible catalog.
    return (
        public_product_query()
        .with_only_columns(
            Brand.slug,
            Brand.name,
            Product.country_of_origin,
            func.min(Sku.price).label("min_price"),
            func.max(Sku.price).label("max_price"),
        )
        .group_by(Brand.slug, Brand.name, Product.country_of_origin)
    )


def list_product_filters(session: Session) -> ProductFiltersResponse:
    rows = session.execute(product_filters_query()).all()
    brands = {row.slug: row.name for row in rows}
    countries = {row.country_of_origin for row in rows}
    return ProductFiltersResponse(
        brands=[
            FilterOptionResponse(value=slug, label=name)
            for slug, name in sorted(brands.items(), key=lambda item: (item[1], item[0]))
        ],
        countries=[
            FilterOptionResponse(value=code, label=COUNTRY_NAMES.get(code, code))
            for code in sorted(countries, key=lambda code: (COUNTRY_NAMES.get(code, code), code))
        ],
        price_range=(
            ProductPriceRangeResponse(
                min=format(min(row.min_price for row in rows), ".2f"),
                max=format(max(row.max_price for row in rows), ".2f"),
            )
            if rows
            else None
        ),
    )


def product_detail_query(
    slug: str,
) -> Select[Product, Brand, Category, Sku, bool, int, ProductImage, Decimal | None, int]:
    if slug.isdecimal():
        product_id = int(slug) if len(slug) <= 16 and not slug.startswith("0") else 0
        identity = Product.id == product_id if 0 < product_id <= 2**53 - 1 else false()
    else:
        identity = Product.slug == slug
    # A legacy slug also needs a bounded review scan, not aggregates for the whole catalog.
    ratings = product_ratings_query(select(Product.id).where(identity)).subquery("product_ratings")
    return (
        public_product_query()
        .outerjoin(ratings, ratings.c.product_id == Product.id)
        .add_columns(
            func.least(99, func.greatest(0, Inventory.on_hand - Inventory.reserved)).label(
                "max_quantity"
            ),
            ProductImage,
            ratings.c.rating_average,
            func.coalesce(ratings.c.rating_count, 0).label("rating_count"),
        )
        .outerjoin(ProductImage, ProductImage.product_id == Product.id)
        .where(identity)
        .order_by(ProductImage.is_primary.desc(), ProductImage.position, ProductImage.id)
    )


def get_public_product(session: Session, slug: str) -> ProductDetailResponse:
    rows = session.execute(product_detail_query(slug)).all()
    if not rows:
        raise ApiError(404, "NOT_FOUND", "Товар не найден.")
    product, brand, category, sku, available, max_quantity, _, average, count = rows[0]
    return ProductDetailResponse(
        id=product.id,
        slug=product.slug,
        name=product.name,
        brand=brand.name,
        country=COUNTRY_NAMES.get(product.country_of_origin, product.country_of_origin),
        manufacturer=product.manufacturer,
        description=product.description,
        ingredients=product.ingredients,
        rating_average=round_rating_average(average),
        rating_count=count,
        category=ProductCategoryResponse(slug=category.slug, name=category.name),
        images=[
            ProductImageResponse.model_validate(image)
            for _, _, _, _, _, _, image, _, _ in rows
            if image is not None
        ],
        sku=ProductSkuResponse(
            id=sku.id,
            sku=sku.sku,
            net_quantity=format(sku.net_quantity, ".3f"),
            net_unit=sku.net_unit,
            price=format(sku.price, ".2f"),
            available=available,
            max_quantity=max_quantity,
            is_active=sku.is_active,
        ),
        characteristics=[
            ProductCharacteristicResponse(label=label, value=value)
            for label, value in sorted(product.characteristics.items())
        ],
    )
