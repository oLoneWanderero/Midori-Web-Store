"""Shared order locks, reservation release and historical state transitions."""

from datetime import datetime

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
        "Состояние заказа не позволяет выполнить операцию.",
        details={"current_status": order.status.value},
    )


def lock_reserved_stock(session: Session, order: Order) -> list[tuple[Inventory, int]]:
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
    return [(row, quantities[row.sku_id]) for row in inventory]


def transition(
    session: Session,
    order: Order,
    status: OrderStatus,
    now: datetime,
    actor: User | None = None,
    *,
    actor_type: OrderActorType = OrderActorType.SYSTEM,
) -> None:
    session.add(
        OrderStatusHistory(
            order_id=order.id,
            from_status=order.status,
            status=status,
            actor_type=actor_type,
            actor_user_id=actor.id if actor else None,
            actor_name=actor.name if actor else None,
            created_at=now,
        )
    )
    order.status = status
    order.updated_at = now


def release_reservation(order: Order, stock: list[tuple[Inventory, int]], now: datetime) -> None:
    for inventory, quantity in stock:
        inventory.reserved -= quantity
        inventory.updated_at = now
    order.reserved_until = None


def expire_locked_order(
    session: Session, order: Order, stock: list[tuple[Inventory, int]], now: datetime
) -> bool:
    if order.reserved_until is not None and order.reserved_until <= now:
        release_reservation(order, stock, now)
        transition(session, order, OrderStatus.EXPIRED, now)
        return True
    return False


def reservation_clock(session: Session) -> datetime:
    now: datetime = session.execute(select(func.clock_timestamp())).scalar_one()
    return now
