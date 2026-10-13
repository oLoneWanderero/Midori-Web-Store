"""Release a locked active order's reservation exactly once, without changing stock."""

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.errors import ApiError
from app.models import (
    Inventory,
    Order,
    OrderActorType,
    OrderItem,
    OrderStatus,
    OrderStatusHistory,
    User,
)

ACTIVE_STATUSES = frozenset({OrderStatus.NEW, OrderStatus.ASSEMBLING, OrderStatus.READY})


def state_conflict(order: Order) -> ApiError:
    return ApiError(
        409,
        "ORDER_STATE_CONFLICT",
        "Заказ нельзя отменить в текущем состоянии.",
        details={"current_status": order.status.value},
    )


def cancel_reserved_order(
    session: Session,
    order: Order,
    actor: User,
    *,
    actor_type: OrderActorType = OrderActorType.CUSTOMER,
) -> None:
    """Caller holds the actor/account and order locks; commit belongs to that caller."""
    if order.status not in ACTIVE_STATUSES or order.reserved_until is None:
        raise state_conflict(order)
    quantities = dict(
        session.execute(
            select(OrderItem.sku_id, OrderItem.quantity).where(OrderItem.order_id == order.id)
        ).all()
    )
    inventory = list(
        session.scalars(
            select(Inventory)
            .where(Inventory.sku_id.in_(quantities))
            .order_by(Inventory.sku_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    )
    if (
        not quantities
        or len(inventory) != len(quantities)
        or any(row.reserved < quantities[row.sku_id] for row in inventory)
    ):
        raise RuntimeError("Order reservation balance is inconsistent")
    # Time is checked after both order and inventory lock waits.
    now = session.execute(select(func.clock_timestamp())).scalar_one()
    if order.reserved_until <= now:
        raise state_conflict(order)
    for row in inventory:
        row.reserved -= quantities[row.sku_id]
        row.updated_at = now
    previous = order.status
    order.status = OrderStatus.CANCELLED
    order.reserved_until = None
    order.updated_at = now
    session.add(
        OrderStatusHistory(
            order_id=order.id,
            from_status=previous,
            status=OrderStatus.CANCELLED,
            actor_type=actor_type,
            actor_user_id=actor.id,
            actor_name=actor.name,
            created_at=now,
        )
    )
