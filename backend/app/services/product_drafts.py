"""Assign immutable catalog identifiers while atomically creating a draft."""

from secrets import randbelow

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.errors import ApiError
from app.models import Inventory, Product, ProductStatus, Sku
from app.schemas.staff_catalog import StaffProductInput


def generate_article() -> str:
    return f"MID-{randbelow(1_000_000):06d}"


def create_product_draft(session: Session, data: StaffProductInput) -> Product:
    for _ in range(10):
        product_id = session.scalar(
            select(func.nextval(func.pg_get_serial_sequence(Product.__tablename__, "id")))
        )
        product = Product(
            id=product_id,
            slug=str(product_id),
            **data.model_dump(exclude={"sku"}),
            status=ProductStatus.DRAFT,
        )
        product.sku = Sku(sku=generate_article(), **data.sku.model_dump(), is_active=True)
        try:
            # The unique constraints also protect simultaneous creators. A collision
            # rolls back only this attempt, keeping staff and reference locks held.
            with session.begin_nested():
                session.add(product)
                session.flush()
                session.add(Inventory(sku_id=product.sku.id, on_hand=0, reserved=0))
                session.flush()
            return product
        except IntegrityError as error:
            constraint = getattr(getattr(error.orig, "diag", None), "constraint_name", None)
            if constraint not in {"uq_skus_sku", "uq_products_slug"}:
                raise
    raise ApiError(
        503,
        "PRODUCT_IDENTIFIERS_UNAVAILABLE",
        "Не удалось назначить артикул товара. Повторите создание карточки.",
    )
