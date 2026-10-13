"""Read public snapshots with one statement and an explicit field allowlist."""

from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import ApiError
from app.models import Order, OrderItem
from app.schemas.order import PublicOrderItemResponse, PublicOrderResponse


def order_not_found() -> ApiError:
    return ApiError(404, "ORDER_NOT_FOUND", "Заказ не найден.")


def read_public_order(session: Session, public_id: str) -> PublicOrderResponse:
    try:
        identifier = UUID(public_id)
    except ValueError:
        raise order_not_found() from None
    if identifier.version != 4 or str(identifier) != public_id.lower():
        raise order_not_found()
    rows = session.execute(
        select(
            Order.public_id,
            Order.status,
            Order.created_at,
            Order.reserved_until,
            Order.total_quantity,
            Order.total,
            OrderItem.name,
            OrderItem.quantity,
            OrderItem.unit_price,
            OrderItem.line_total,
        )
        .join(OrderItem, OrderItem.order_id == Order.id)
        .where(Order.public_id == identifier)
        .order_by(OrderItem.position)
    ).all()
    if not rows:
        raise order_not_found()
    order = rows[0]
    return PublicOrderResponse(
        public_id=order.public_id,
        status=order.status,
        created_at=order.created_at,
        reserved_until=order.reserved_until,
        total_quantity=order.total_quantity,
        total=f"{order.total:.2f}",
        items=[
            PublicOrderItemResponse(
                name=row.name,
                quantity=row.quantity,
                unit_price=f"{row.unit_price:.2f}",
                line_total=f"{row.line_total:.2f}",
            )
            for row in rows
        ],
    )
