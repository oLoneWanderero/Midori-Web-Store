"""Atomic maintenance of a product, its sole SKU and its publication state."""

from typing import Any

from sqlalchemy import Select, String, cast, func, or_, select
from sqlalchemy.dialects.postgresql import aggregate_order_by
from sqlalchemy.orm import Session

from app.models import Brand, Category, Inventory, Product, ProductImage, ProductStatus, Sku
from app.schemas.staff_catalog import (
    StaffCatalogOptions,
    StaffPage,
    StaffProductInput,
    StaffProductQuery,
    StaffProductResponse,
    StaffProductSummary,
)
from app.services.categories import public_category_ids
from app.services.staff_catalog_common import (
    conflict,
    lock_product,
    lock_references,
    lock_staff,
    missing,
    page_rows,
    staff_change,
)

PRODUCT_FIELDS = (
    "name",
    "slug",
    "description",
    "category_id",
    "brand_id",
    "country_of_origin",
    "manufacturer",
    "ingredients",
)


def primary_image() -> Any:
    return (
        select(ProductImage.url)
        .where(ProductImage.product_id == Product.id)
        .order_by(ProductImage.is_primary.desc(), ProductImage.position, ProductImage.id)
        .limit(1)
        .correlate(Product)
        .scalar_subquery()
    )


def product_details_query() -> Select[*tuple[Any, ...]]:
    images = (
        select(
            func.coalesce(
                func.jsonb_agg(
                    aggregate_order_by(
                        func.jsonb_build_object(
                            "id",
                            ProductImage.id,
                            "url",
                            ProductImage.url,
                            "alt",
                            ProductImage.alt,
                            "position",
                            ProductImage.position,
                            "is_primary",
                            ProductImage.is_primary,
                        ),
                        ProductImage.position,
                        ProductImage.id,
                    )
                ),
                func.jsonb_build_array(),
            )
        )
        .where(ProductImage.product_id == Product.id)
        .correlate(Product)
        .scalar_subquery()
    )
    sku = func.jsonb_build_object(
        "id",
        Sku.id,
        "sku",
        Sku.sku,
        "barcode",
        Sku.barcode,
        "net_quantity",
        cast(Sku.net_quantity, String),
        "net_unit",
        Sku.net_unit,
        "price",
        cast(Sku.price, String),
        "is_active",
        Sku.is_active,
    )
    return select(*Product.__table__.c, sku.label("sku"), images.label("images")).join(
        Sku, Sku.product_id == Product.id
    )


def read_product(session: Session, product_id: int) -> StaffProductResponse:
    row = (
        session.execute(product_details_query().where(Product.id == product_id))
        .mappings()
        .one_or_none()
    )
    if row is None:
        raise missing("PRODUCT_NOT_FOUND")
    return StaffProductResponse.model_validate(row)


def list_products(session: Session, filters: StaffProductQuery) -> StaffPage[StaffProductSummary]:
    query = (
        select(
            Product.id,
            Product.name,
            Product.slug,
            Product.status,
            Product.updated_at,
            Category.name.label("category_name"),
            Brand.name.label("brand_name"),
            Sku.sku,
            cast(Sku.price, String).label("price"),
            primary_image().label("image_url"),
        )
        .join(Category, Category.id == Product.category_id)
        .join(Brand, Brand.id == Product.brand_id)
        .join(Sku, Sku.product_id == Product.id)
    )
    if filters.status is not None:
        query = query.where(Product.status == filters.status)
    if filters.q:
        query = query.where(
            or_(
                Product.name.collate("pg_unicode_fast").icontains(filters.q, autoescape=True),
                Sku.sku.collate("pg_unicode_fast").icontains(filters.q, autoescape=True),
            )
        )
    rows, total = page_rows(session, query, filters)
    return StaffPage[StaffProductSummary](
        items=[StaffProductSummary.model_validate(row) for row in rows],
        total=total,
        page=filters.page,
        page_size=filters.page_size,
    )


def catalog_options(session: Session) -> StaffCatalogOptions:
    visible = public_category_ids()
    # Both dictionaries share a statement snapshot, including inherited category activity.
    category_json = select(
        func.coalesce(
            func.jsonb_agg(
                aggregate_order_by(
                    func.jsonb_build_object(
                        "id",
                        Category.id,
                        "name",
                        Category.name,
                        "is_active",
                        Category.id.in_(select(visible.c.id)),
                    ),
                    Category.name,
                    Category.id,
                )
            ),
            func.jsonb_build_array(),
        )
    ).scalar_subquery()
    brand_json = select(
        func.coalesce(
            func.jsonb_agg(
                aggregate_order_by(
                    func.jsonb_build_object(
                        "id", Brand.id, "name", Brand.name, "is_active", Brand.is_active
                    ),
                    Brand.name,
                    Brand.id,
                )
            ),
            func.jsonb_build_array(),
        )
    ).scalar_subquery()
    row = (
        session.execute(select(category_json.label("categories"), brand_json.label("brands")))
        .mappings()
        .one()
    )
    return StaffCatalogOptions.model_validate(row)


def ensure_editable(product: Product) -> None:
    if product.status is ProductStatus.ARCHIVED:
        raise conflict("PRODUCT_STATE_CONFLICT")


def ensure_publishable(session: Session, product: Product, sku: Sku) -> None:
    lock_references(session, product.brand_id, product.category_id)
    has_image = session.scalar(
        select(ProductImage.id)
        .where(ProductImage.product_id == product.id, ProductImage.is_primary.is_(True))
        .limit(1)
    )
    if not sku.is_active or not product.description.strip() or has_image is None:
        raise conflict("PUBLISH_REQUIREMENTS")


def save_product(
    session: Session,
    token: str | None,
    data: StaffProductInput,
    product_id: int | None = None,
) -> StaffProductResponse:
    with staff_change(session):
        lock_staff(session, token)
        if product_id is None:
            lock_references(session, data.brand_id, data.category_id, require_active=False)
            product = Product(
                **{name: getattr(data, name) for name in PRODUCT_FIELDS},
                characteristics=data.characteristics,
                status=ProductStatus.DRAFT,
            )
            sku = Sku(**data.sku.model_dump(), is_active=True)
            product.sku = sku
            session.add(product)
            session.flush()
            session.add(Inventory(sku_id=sku.id, on_hand=0, reserved=0))
        else:
            product, sku = lock_product(session, product_id)
            ensure_editable(product)
            lock_references(
                session,
                data.brand_id,
                data.category_id,
                existing=product,
                require_active=product.status is ProductStatus.PUBLISHED,
            )
            for name in PRODUCT_FIELDS:
                setattr(product, name, getattr(data, name))
            if "characteristics" in data.model_fields_set:
                product.characteristics = data.characteristics
            for name, value in data.sku.model_dump().items():
                setattr(sku, name, value)
            product.updated_at = func.clock_timestamp()
        session.flush()
        if product.status is ProductStatus.PUBLISHED:
            ensure_publishable(session, product, sku)
        response = read_product(session, product.id)
    return response


def change_product_state(
    session: Session,
    token: str | None,
    product_id: int,
    *,
    publish: bool,
) -> StaffProductResponse:
    with staff_change(session):
        lock_staff(session, token)
        product, sku = lock_product(session, product_id)
        if publish:
            if product.status is not ProductStatus.DRAFT:
                raise conflict("PRODUCT_STATE_CONFLICT")
            ensure_publishable(session, product, sku)
            product.status = ProductStatus.PUBLISHED
            product.published_at = func.clock_timestamp()
        else:
            ensure_editable(product)
            product.status = ProductStatus.ARCHIVED
            sku.is_active = False
        product.updated_at = func.clock_timestamp()
        session.flush()
        response = read_product(session, product.id)
    return response


def restore_product(session: Session, token: str | None, product_id: int) -> StaffProductResponse:
    with staff_change(session):
        lock_staff(session, token)
        product, sku = lock_product(session, product_id)
        if product.status is not ProductStatus.ARCHIVED:
            raise conflict("PRODUCT_STATE_CONFLICT")
        if not lock_references(
            session, product.brand_id, product.category_id, existing=product, require_active=False
        ):
            raise conflict("PRODUCT_RESTORE_REFERENCE_CONFLICT")
        product.status = ProductStatus.DRAFT
        product.published_at = None
        product.updated_at = func.clock_timestamp()
        sku.is_active = True
        session.flush()
        response = read_product(session, product_id)
    return response
