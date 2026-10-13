"""Keep cart quantity checks stable until commit, without reserving stock."""

from sqlalchemy import Select, select
from sqlalchemy.orm import Session

from app.core.errors import ApiError
from app.models import Brand, Category, Inventory, Product, Sku
from app.services.products import public_product_query


def unavailable() -> ApiError:
    return ApiError(409, "SKU_UNAVAILABLE", "Товар недоступен для заказа.")


def quantity_conflict() -> ApiError:
    return ApiError(409, "QUANTITY_CONFLICT", "Не удалось применить выбранное количество.")


def category_ancestors_query(category_id: int) -> Select[tuple[int]]:
    ancestors = (
        select(Category.id, Category.parent_id)
        .where(Category.id == category_id)
        .cte("cart_category_ancestors", recursive=True)
    )
    ancestors = ancestors.union_all(
        select(Category.id, Category.parent_id).join(
            ancestors, Category.id == ancestors.c.parent_id
        )
    )
    return select(ancestors.c.id)


def lock_catalog_item(session: Session, sku_id: int, *, for_reservation: bool = False) -> None:
    # Lock inactive rows too; visibility is rechecked after every relevant lock is held.
    # Order: product, SKU, brand, ancestors by ID, inventory. Locks are shared so
    # independent carts can check the same stock without blocking each other.
    # Reservations take the exclusive inventory lock immediately, avoiding lock upgrades.
    product = session.scalar(
        select(Product)
        .join(Sku, Sku.product_id == Product.id)
        .where(Sku.id == sku_id)
        .with_for_update(read=True, of=Product)
        .execution_options(populate_existing=True)
    )
    if product is None:
        raise unavailable()
    sku = session.scalar(
        select(Sku)
        .where(Sku.id == sku_id)
        .with_for_update(read=True)
        .execution_options(populate_existing=True)
    )
    if sku is None or sku.product_id != product.id:
        # A concurrent SKU reassignment invalidates the product selected above.
        raise unavailable()
    session.scalar(select(Brand.id).where(Brand.id == product.brand_id).with_for_update(read=True))

    ancestors_query = category_ancestors_query(product.category_id)
    ancestor_ids = set(session.scalars(ancestors_query))
    locked_ids = set(
        session.scalars(
            select(Category.id)
            .where(Category.id.in_(ancestor_ids))
            .order_by(Category.id)
            .with_for_update(read=True)
        )
    )
    # Parent links can change while we wait. Never validate an unlocked new branch.
    current_ids = set(session.scalars(ancestors_query))
    if not current_ids or not current_ids.issubset(locked_ids):
        raise unavailable()

    inventory_id = session.scalar(
        select(Inventory.sku_id)
        .where(Inventory.sku_id == sku_id)
        .with_for_update(read=not for_reservation)
    )
    if inventory_id is None:
        # Do not accept a newly inserted balance that this transaction has not locked.
        raise unavailable()


def quantity_limit(session: Session, sku_id: int) -> int:
    """Return a stable positive limit, or reject an unavailable catalog position."""
    lock_catalog_item(session, sku_id)
    # A fresh READ COMMITTED statement sees changes committed by a writer we waited for.
    stock = session.scalar(
        public_product_query()
        .with_only_columns(Inventory.on_hand - Inventory.reserved)
        .where(Sku.id == sku_id)
    )
    if stock is None or stock <= 0:
        raise unavailable()
    return min(stock, 99)


def check_quantity(session: Session, sku_id: int, quantity: int) -> None:
    if not 1 <= quantity <= 99:
        raise quantity_conflict()
    if quantity > quantity_limit(session, sku_id):
        raise quantity_conflict()
