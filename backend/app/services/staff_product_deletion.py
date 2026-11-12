"""Delete unused catalog cards without removing order or warehouse history."""

from pathlib import Path

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.models import (
    CartItem,
    Inventory,
    OrderItem,
    Product,
    ProductImage,
    ProductReview,
    Sku,
    StockMovement,
)
from app.services.product_images import remove_files, stored_path
from app.services.staff_catalog_common import conflict, lock_product, lock_staff, staff_change


def delete_product(
    session: Session, token: str | None, product_id: int, settings: Settings
) -> None:
    cleanup: list[Path] = []
    with staff_change(session):
        lock_staff(session, token)
        product, sku = lock_product(session, product_id)
        inventory = session.scalar(
            select(Inventory)
            .where(Inventory.sku_id == sku.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if inventory is not None and (inventory.on_hand or inventory.reserved):
            raise conflict("PRODUCT_STOCK_CONFLICT")
        if session.scalar(select(OrderItem.sku_id).where(OrderItem.sku_id == sku.id).limit(1)) or (
            session.scalar(select(StockMovement.id).where(StockMovement.sku_id == sku.id).limit(1))
        ):
            raise conflict("PRODUCT_HISTORY_CONFLICT")
        # Cascading review deletion uses the same ascending row order as account deletion.
        session.scalars(
            select(ProductReview.id)
            .where(ProductReview.product_id == product.id)
            .order_by(ProductReview.id)
            .with_for_update()
        ).all()
        for url in session.scalars(
            select(ProductImage.url).where(ProductImage.product_id == product.id)
        ):
            if (path := stored_path(url, settings)) is not None:
                cleanup.append(path)
        # Cart entries are transient. Product/SKU locks serialize catalog and stock writers.
        session.execute(delete(CartItem).where(CartItem.sku_id == sku.id))
        session.execute(delete(Inventory).where(Inventory.sku_id == sku.id))
        session.execute(delete(Sku).where(Sku.id == sku.id))
        session.execute(delete(Product).where(Product.id == product.id))
    remove_files(cleanup)
