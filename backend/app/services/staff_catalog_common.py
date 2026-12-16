"""Shared staff access, consistent pagination and catalog lock ordering."""

from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from typing import Any

from sqlalchemy import Select, func, select, true
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.errors import ApiError
from app.models import Brand, Category, Product, Sku, User, UserRole
from app.schemas.account_order import AccountOrderQuery
from app.services.auth import current_user
from app.services.cart_availability import category_ancestors_query


def missing(code: str) -> ApiError:
    return ApiError(404, code, "Запрашиваемый объект не найден.")


def conflict(code: str) -> ApiError:
    return ApiError(409, code, "Операция конфликтует с текущими данными.")


def lock_staff(session: Session, token: str | None) -> User:
    actor = current_user(session, token, lock=True)
    if actor.role not in {UserRole.STAFF, UserRole.ADMIN}:
        raise ApiError(403, "FORBIDDEN", "Недостаточно прав для выполнения операции.")
    return actor


@contextmanager
def staff_change(session: Session) -> Iterator[None]:
    try:
        yield
        session.commit()
    except IntegrityError as error:
        session.rollback()
        name = getattr(getattr(error.orig, "diag", None), "constraint_name", None)
        codes = {
            "uq_products_slug": "SLUG_CONFLICT",
            "uq_brands_slug": "SLUG_CONFLICT",
            "uq_categories_slug": "SLUG_CONFLICT",
            "ck_categories_acyclic": "CATEGORY_CYCLE",
            "uq_skus_sku": "SKU_CONFLICT",
            "uq_skus_barcode": "SKU_CONFLICT",
        }
        if name in codes:
            raise conflict(codes[name]) from None
        raise
    except Exception:
        session.rollback()
        raise


def page_rows(
    session: Session,
    query: Select[*tuple[Any, ...]],
    filters: AccountOrderQuery,
    *,
    key: str = "id",
    ordering: tuple[str, ...] = ("updated_at", "id"),
) -> tuple[list[Mapping[str, Any]], int]:
    matching = query.cte("staff_matching")
    page = (
        select(matching)
        .order_by(*(matching.c[name].desc() for name in ordering))
        .limit(filters.page_size)
        .offset((filters.page - 1) * filters.page_size)
        .cte("staff_page")
    )
    count = select(func.count().label("total_count")).select_from(matching).cte("staff_count")
    rows = (
        session.execute(
            select(page, count.c.total_count)
            .select_from(count.outerjoin(page, true()))
            .order_by(*(page.c[name].desc() for name in ordering))
        )
        .mappings()
        .all()
    )
    return [dict(row) for row in rows if row[key] is not None], rows[0]["total_count"]


def lock_product(session: Session, product_id: int) -> tuple[Product, Sku]:
    product = session.scalar(
        select(Product)
        .where(Product.id == product_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if product is None:
        raise missing("PRODUCT_NOT_FOUND")
    sku = session.scalar(
        select(Sku)
        .where(Sku.product_id == product_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if sku is None:
        raise RuntimeError("Product has no sale unit")
    return product, sku


def lock_references(
    session: Session,
    brand_id: int,
    category_id: int,
    *,
    existing: Product | None = None,
    require_active: bool = True,
) -> bool:
    brand_ids = {brand_id} | ({existing.brand_id} if existing is not None else set())
    brands = list(
        session.scalars(
            select(Brand)
            .where(Brand.id.in_(brand_ids))
            .order_by(Brand.id)
            .with_for_update(read=True)
            .execution_options(populate_existing=True)
        )
    )
    brand = next((row for row in brands if row.id == brand_id), None)
    ancestor_ids = set(session.scalars(category_ancestors_query(category_id)))
    if existing is not None:
        ancestor_ids.update(session.scalars(category_ancestors_query(existing.category_id)))
    categories = list(
        session.scalars(
            select(Category)
            .where(Category.id.in_(ancestor_ids))
            .order_by(Category.id)
            .with_for_update(read=True)
            .execution_options(populate_existing=True)
        )
    )
    current_ids = set(session.scalars(category_ancestors_query(category_id)))
    locked_ids = {row.id for row in categories}
    if brand is None or category_id not in current_ids or not current_ids.issubset(locked_ids):
        raise conflict("CATALOG_REFERENCE_CONFLICT")
    active_category = all(row.is_active for row in categories if row.id in current_ids)
    active = brand.is_active and active_category
    if require_active and not active:
        raise conflict("PUBLISH_REQUIREMENTS")
    if not require_active:
        if not brand.is_active and (existing is None or existing.brand_id != brand_id):
            raise conflict("CATALOG_REFERENCE_CONFLICT")
        if not active_category and (existing is None or existing.category_id != category_id):
            raise conflict("CATALOG_REFERENCE_CONFLICT")
    return active
