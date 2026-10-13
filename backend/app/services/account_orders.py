"""Read only cookie-owned orders using one PostgreSQL snapshot per representation."""

import re

from sqlalchemy import String, cast, func, select, true
from sqlalchemy.dialects.postgresql import aggregate_order_by
from sqlalchemy.orm import Session

from app.models import Order, OrderItem, OrderStatusHistory
from app.schemas.account_order import (
    AccountOrderPageResponse,
    AccountOrderQuery,
    AccountOrderResponse,
    AccountOrderSummaryResponse,
)
from app.services.auth import current_user
from app.services.order_cancellation import cancel_reserved_order
from app.services.order_tracking import order_not_found


def parse_order_id(value: str) -> int:
    if re.fullmatch(r"[1-9][0-9]{0,15}", value) is None or int(value) > 2**53 - 1:
        raise order_not_found()
    return int(value)


def list_account_orders(
    session: Session, user_id: int, filters: AccountOrderQuery
) -> AccountOrderPageResponse:
    owned = (
        select(
            Order.id,
            Order.public_id,
            Order.status,
            Order.created_at,
            Order.reserved_until,
            Order.total_quantity,
            Order.total,
        )
        .where(Order.user_id == user_id)
        .cte("owned_orders")
    )
    page = (
        select(owned)
        .order_by(owned.c.created_at.desc(), owned.c.id.desc())
        .limit(filters.page_size)
        .offset((filters.page - 1) * filters.page_size)
        .cte("order_page")
    )
    count = select(func.count().label("total_count")).select_from(owned).cte("order_count")
    rows = session.execute(
        select(page, count.c.total_count)
        .select_from(count.outerjoin(page, true()))
        .order_by(page.c.created_at.desc(), page.c.id.desc())
    ).all()
    return AccountOrderPageResponse(
        items=[
            AccountOrderSummaryResponse(
                id=row.id,
                public_id=row.public_id,
                status=row.status,
                created_at=row.created_at,
                reserved_until=row.reserved_until,
                total_quantity=row.total_quantity,
                total=f"{row.total:.2f}",
            )
            for row in rows
            if row.id is not None
        ],
        total=rows[0].total_count,
        page=filters.page,
        page_size=filters.page_size,
    )


def read_account_order(session: Session, user_id: int, order_id: int) -> AccountOrderResponse:
    # Separate correlated aggregates avoid multiplying items by history events.
    # Casting money inside JSON keeps decimals as exact strings, never float values.
    items = (
        select(
            func.jsonb_agg(
                aggregate_order_by(
                    func.jsonb_build_object(
                        "name",
                        OrderItem.name,
                        "quantity",
                        OrderItem.quantity,
                        "unit_price",
                        cast(OrderItem.unit_price, String),
                        "line_total",
                        cast(OrderItem.line_total, String),
                    ),
                    OrderItem.position,
                )
            )
        )
        .where(OrderItem.order_id == Order.id)
        .scalar_subquery()
    )
    history = (
        select(
            func.jsonb_agg(
                aggregate_order_by(
                    func.jsonb_build_object(
                        "status",
                        OrderStatusHistory.status,
                        "created_at",
                        OrderStatusHistory.created_at,
                    ),
                    OrderStatusHistory.created_at,
                    OrderStatusHistory.id,
                )
            )
        )
        .where(OrderStatusHistory.order_id == Order.id)
        .scalar_subquery()
    )
    row = session.execute(
        select(
            Order.id,
            Order.public_id,
            Order.status,
            Order.created_at,
            Order.reserved_until,
            Order.customer_name,
            Order.phone,
            Order.email,
            Order.comment,
            Order.payment_method,
            Order.fulfillment_method,
            Order.total_quantity,
            cast(Order.total, String).label("total"),
            Order.currency,
            items.label("items"),
            history.label("history"),
        ).where(Order.id == order_id, Order.user_id == user_id)
    ).one_or_none()
    if row is None:
        raise order_not_found()
    return AccountOrderResponse.model_validate(row._mapping)


def cancel_account_order(
    session: Session, token: str | None, order_id: int
) -> AccountOrderResponse:
    try:
        # Recheck expiry/revocation after waiting for login/logout or account blocking.
        user = current_user(session, token, lock=True)
        order = session.scalar(
            select(Order)
            .where(Order.id == order_id, Order.user_id == user.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if order is None:
            raise order_not_found()
        cancel_reserved_order(session, order, user)
        session.flush()
        response = read_account_order(session, user.id, order.id)
        session.commit()
        return response
    except Exception:
        session.rollback()
        raise
