"""Bounded expiration passes with one order per transaction and parallel-safe picking."""

from threading import Event

from sqlalchemy import select, text
from sqlalchemy.orm import Session

from app.models import Order
from app.services.order_lifecycle import (
    ACTIVE_STATUSES,
    expire_locked_order,
    lock_reserved_stock,
    reservation_clock,
)


def expire_orders(session: Session, *, batch_size: int = 100, stop: Event | None = None) -> int:
    if not 1 <= batch_size <= 1000:
        raise ValueError("Expiration batch size must be between 1 and 1000")
    expired = 0
    for _ in range(batch_size):
        if stop is not None and stop.is_set():
            break
        try:
            session.execute(text("SET LOCAL lock_timeout = '5s'"))
            now = reservation_clock(session)
            order = session.scalar(
                select(Order)
                .where(Order.status.in_(ACTIVE_STATUSES), Order.reserved_until <= now)
                .order_by(Order.reserved_until, Order.id)
                .limit(1)
                .with_for_update(skip_locked=True)
                .execution_options(populate_existing=True)
            )
            if order is None:
                session.rollback()
                break
            stock = lock_reserved_stock(session, order)
            changed = expire_locked_order(session, order, stock, reservation_clock(session))
            session.commit()
            expired += int(changed)
        except Exception:
            session.rollback()
            raise
    return expired
