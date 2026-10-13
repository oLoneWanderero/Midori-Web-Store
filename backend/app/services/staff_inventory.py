"""Warehouse reads and audited physical-stock changes that preserve reservations."""

from typing import Any

from sqlalchemy import Select, func, or_, select
from sqlalchemy.orm import Session

from app.models import Inventory, Product, Sku, StockMovement, StockMovementType
from app.schemas.account_order import AccountOrderQuery
from app.schemas.staff_catalog import StaffPage, StaffSearchQuery
from app.schemas.staff_inventory import StaffInventoryResponse, StockMovementResponse
from app.services.staff_catalog_common import conflict, lock_staff, missing, page_rows, staff_change
from app.services.staff_products import primary_image


def inventory_query() -> Select[*tuple[Any, ...]]:
    return (
        select(
            Inventory.sku_id,
            Product.id.label("product_id"),
            Product.name.label("product_name"),
            Product.slug.label("product_slug"),
            primary_image().label("image_url"),
            Sku.sku.label("article"),
            Sku.is_active,
            Inventory.on_hand,
            Inventory.reserved,
            (Inventory.on_hand - Inventory.reserved).label("available"),
            Inventory.updated_at,
        )
        .select_from(Inventory)
        .join(Sku, Sku.id == Inventory.sku_id)
        .join(Product, Product.id == Sku.product_id)
    )


def read_inventory(session: Session, sku_id: int) -> StaffInventoryResponse:
    row = (
        session.execute(inventory_query().where(Inventory.sku_id == sku_id))
        .mappings()
        .one_or_none()
    )
    if row is None:
        raise missing("INVENTORY_NOT_FOUND")
    return StaffInventoryResponse.model_validate(row)


def list_inventory(
    session: Session, filters: StaffSearchQuery
) -> StaffPage[StaffInventoryResponse]:
    query = inventory_query()
    if filters.q:
        query = query.where(
            or_(
                Product.name.collate("pg_unicode_fast").icontains(filters.q, autoescape=True),
                Sku.sku.collate("pg_unicode_fast").icontains(filters.q, autoescape=True),
            )
        )
    rows, total = page_rows(
        session, query, filters, key="sku_id", ordering=("updated_at", "sku_id")
    )
    return StaffPage[StaffInventoryResponse](
        items=[StaffInventoryResponse.model_validate(row) for row in rows],
        total=total,
        page=filters.page,
        page_size=filters.page_size,
    )


def list_movements(
    session: Session, sku_id: int, filters: AccountOrderQuery
) -> StaffPage[StockMovementResponse]:
    read_inventory(session, sku_id)
    query = select(
        StockMovement.id,
        StockMovement.sku_id,
        StockMovement.movement_type.label("type"),
        StockMovement.quantity,
        StockMovement.actor_name.label("employee_name"),
        StockMovement.order_id,
        StockMovement.reason,
        StockMovement.created_at,
    ).where(StockMovement.sku_id == sku_id)
    rows, total = page_rows(session, query, filters, ordering=("created_at", "id"))
    return StaffPage[StockMovementResponse](
        items=[StockMovementResponse.model_validate(row) for row in rows],
        total=total,
        page=filters.page,
        page_size=filters.page_size,
    )


def lock_active_inventory(session: Session, sku_id: int) -> Inventory:
    product = session.scalar(
        select(Product)
        .join(Sku, Sku.product_id == Product.id)
        .where(Sku.id == sku_id)
        .with_for_update(read=True, of=Product)
        .execution_options(populate_existing=True)
    )
    if product is None:
        raise missing("INVENTORY_NOT_FOUND")
    sku = session.scalar(
        select(Sku)
        .where(Sku.id == sku_id)
        .with_for_update(read=True)
        .execution_options(populate_existing=True)
    )
    if sku is None or sku.product_id != product.id:
        raise conflict("SKU_INACTIVE")
    if not sku.is_active:
        raise conflict("SKU_INACTIVE")
    inventory = session.scalar(
        select(Inventory)
        .where(Inventory.sku_id == sku_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if inventory is None:
        raise missing("INVENTORY_NOT_FOUND")
    return inventory


def change_stock(
    session: Session,
    token: str | None,
    sku_id: int,
    movement_type: StockMovementType,
    amount: int,
    reason: str,
) -> StaffInventoryResponse:
    with staff_change(session):
        actor = lock_staff(session, token)
        inventory = lock_active_inventory(session, sku_id)
        if movement_type is StockMovementType.RECEIPT:
            delta = amount
            if inventory.on_hand + delta > 2**31 - 1:
                raise conflict("STOCK_LIMIT_EXCEEDED")
        elif movement_type is StockMovementType.WRITE_OFF:
            delta = -amount
            if amount > inventory.available:
                raise conflict("INSUFFICIENT_AVAILABLE_STOCK")
        elif movement_type is StockMovementType.ADJUSTMENT:
            delta = amount - inventory.on_hand
            if amount < inventory.reserved:
                raise conflict("ADJUSTMENT_BELOW_RESERVED")
            if delta == 0:
                raise conflict("NO_STOCK_CHANGE")
        else:
            raise ValueError("Sales must be recorded by order issuance")
        inventory.on_hand += delta
        now = session.execute(select(func.clock_timestamp())).scalar_one()
        inventory.updated_at = now
        session.add(
            StockMovement(
                sku_id=sku_id,
                movement_type=movement_type,
                quantity=delta,
                actor_user_id=actor.id,
                actor_name=actor.name,
                reason=reason,
                created_at=now,
            )
        )
        session.flush()
        response = read_inventory(session, sku_id)
    return response
