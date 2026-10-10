"""Filter and paginate visible products in one PostgreSQL snapshot."""

from decimal import Decimal
from typing import Any

from sqlalchemy import ColumnElement, func, or_, select, true
from sqlalchemy.orm import Session
from sqlalchemy.sql.selectable import CTE

from app.models import Brand, Category, Inventory, Product, ProductImage, ProductStatus, Sku
from app.schemas.product import (
    ProductPageResponse,
    ProductQuery,
    ProductSort,
    ProductSummaryResponse,
)
from app.services.categories import public_category_ids

COUNTRY_NAMES = {"JP": "Япония", "KR": "Южная Корея", "CN": "Китай"}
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
    }
    return sorts[sort], source.c.id.asc()


def list_public_products(session: Session, filters: ProductQuery) -> ProductPageResponse:
    categories = matching_category_ids(filters.category)
    available = Inventory.on_hand > Inventory.reserved
    matching = (
        select(
            Product.id,
            Product.slug,
            Product.name,
            Brand.name.label("brand"),
            Product.country_of_origin.label("country"),
            Sku.price,
            available.label("available"),
            Product.published_at,
        )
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
    rows = session.execute(
        select(
            page.c.id,
            page.c.slug,
            page.c.name,
            page.c.brand,
            page.c.country,
            page.c.price,
            page.c.available,
            func.coalesce(image, PRODUCT_PLACEHOLDER).label("image_url"),
            total.c.total,
        )
        .select_from(total.outerjoin(page, true()))
        .order_by(*product_order(page, filters.sort))
    ).all()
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
            )
            for row in rows
            if row.id is not None
        ],
        total=rows[0].total,
        page=filters.page,
        page_size=filters.page_size,
    )
