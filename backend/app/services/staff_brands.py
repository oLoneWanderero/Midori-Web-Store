"""Brand maintenance that serializes dependencies with product reference changes."""

from typing import Any

from sqlalchemy import Select, func, select
from sqlalchemy.orm import Session

from app.models import Brand, Product, ProductStatus
from app.schemas.staff_catalog import BrandInput, BrandResponse, StaffPage, StaffSearchQuery
from app.services.staff_catalog_common import conflict, lock_staff, missing, page_rows, staff_change


def brand_query() -> Select[*tuple[Any, ...]]:
    product_count = (
        select(func.count())
        .select_from(Product)
        .where(Product.brand_id == Brand.id)
        .scalar_subquery()
    )
    return select(
        Brand.id,
        Brand.name,
        Brand.slug,
        Brand.description,
        Brand.is_active,
        Brand.updated_at,
        product_count.label("product_count"),
    )


def read_brand(session: Session, brand_id: int) -> BrandResponse:
    row = session.execute(brand_query().where(Brand.id == brand_id)).mappings().one_or_none()
    if row is None:
        raise missing("BRAND_NOT_FOUND")
    return BrandResponse.model_validate(row)


def list_brands(session: Session, filters: StaffSearchQuery) -> StaffPage[BrandResponse]:
    query = brand_query()
    if filters.q:
        query = query.where(
            Brand.name.collate("pg_unicode_fast").icontains(filters.q, autoescape=True)
        )
    rows, total = page_rows(session, query, filters)
    return StaffPage[BrandResponse](
        items=[BrandResponse.model_validate(row) for row in rows],
        total=total,
        page=filters.page,
        page_size=filters.page_size,
    )


def locked_brand(session: Session, brand_id: int) -> Brand:
    brand = session.scalar(
        select(Brand)
        .where(Brand.id == brand_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if brand is None:
        raise missing("BRAND_NOT_FOUND")
    return brand


def save_brand(
    session: Session, token: str | None, data: BrandInput, brand_id: int | None = None
) -> BrandResponse:
    with staff_change(session):
        lock_staff(session, token)
        if brand_id is None:
            brand = Brand(**data.model_dump())
            session.add(brand)
        else:
            brand = locked_brand(session, brand_id)
            brand.name, brand.slug = data.name, data.slug
            if "description" in data.model_fields_set:
                brand.description = data.description
            brand.updated_at = func.clock_timestamp()
        session.flush()
        response = read_brand(session, brand.id)
    return response


def change_brand_state(
    session: Session, token: str | None, brand_id: int, *, restore: bool
) -> BrandResponse:
    with staff_change(session):
        lock_staff(session, token)
        brand = locked_brand(session, brand_id)
        if brand.is_active == restore:
            raise conflict("BRAND_STATE_CONFLICT")
        if not restore:
            count = session.scalar(
                select(func.count())
                .select_from(Product)
                .where(Product.brand_id == brand_id, Product.status != ProductStatus.ARCHIVED)
            )
            if count:
                error = conflict("BRAND_DEPENDENCY_CONFLICT")
                error.details = {"product_count": count}
                raise error
        brand.is_active = restore
        brand.updated_at = func.clock_timestamp()
        session.flush()
        response = read_brand(session, brand.id)
    return response


def delete_brand(session: Session, token: str | None, brand_id: int) -> None:
    with staff_change(session):
        lock_staff(session, token)
        brand = locked_brand(session, brand_id)
        if session.scalar(select(Product.id).where(Product.brand_id == brand_id).limit(1)):
            raise conflict("BRAND_DELETE_DEPENDENCY_CONFLICT")
        session.delete(brand)
