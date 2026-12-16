"""Cancel or expire a locked order, leaving the transaction boundary to the caller."""

from sqlalchemy.orm import Session

from app.models import Order, OrderActorType, OrderStatus, User
from app.services.order_lifecycle import (
    ACTIVE_STATUSES,
    expire_locked_order,
    lock_reserved_stock,
    release_reservation,
    reservation_clock,
    state_conflict,
    transition,
)


def cancel_reserved_order(
    session: Session,
    order: Order,
    actor: User,
    *,
    actor_type: OrderActorType = OrderActorType.CUSTOMER,
) -> bool:
    """Caller holds account/order locks. False means expiration must commit before 409."""
    if order.status not in ACTIVE_STATUSES or order.reserved_until is None:
        raise state_conflict(order)
    stock = lock_reserved_stock(session, order)
    now = reservation_clock(session)
    if expire_locked_order(session, order, stock, now):
        return False
    release_reservation(order, stock, now)
    transition(session, order, OrderStatus.CANCELLED, now, actor, actor_type=actor_type)
    return True
