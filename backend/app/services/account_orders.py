"""Read only cookie-owned orders using one PostgreSQL snapshot per representation."""

import re

from sqlalchemy import func, select, true
from sqlalchemy.orm import Session

from app.models import Order
from app.schemas.account_order import (
    AccountOrderPageResponse,
    AccountOrderQuery,
    AccountOrderResponse,
    AccountOrderSummaryResponse,
)
from app.services.auth import current_user
from app.services.order_cancellation import cancel_reserved_order
from app.services.order_lifecycle import state_conflict
from app.services.order_queries import order_details_query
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
    row = session.execute(
        order_details_query().where(Order.id == order_id, Order.user_id == user_id)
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
        cancelled = cancel_reserved_order(session, order, user)
        session.flush()
        response = read_account_order(session, user.id, order.id)
        session.commit()
        conflict = None if cancelled else state_conflict(order)
    except Exception:
        session.rollback()
        raise
    # An expected conflict after expiration must not undo the committed release.
    if conflict is not None:
        raise conflict
    return response
