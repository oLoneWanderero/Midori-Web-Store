"""Authorized order workflow with atomic reservation, sale and expiration changes."""

from datetime import datetime, timedelta

from sqlalchemy import func, select, true
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.errors import ApiError
from app.models import (
    Order,
    OrderActorType,
    OrderStatus,
    PaymentStatus,
    StockMovement,
    StockMovementType,
    UserRole,
)
from app.schemas.account_order import AccountOrderSummaryResponse
from app.schemas.staff_order import (
    StaffOrderCommand,
    StaffOrderPageResponse,
    StaffOrderQuery,
    StaffOrderResponse,
)
from app.services.auth import current_user
from app.services.order_lifecycle import (
    ACTIVE_STATUSES,
    expire_locked_order,
    lock_reserved_stock,
    release_reservation,
    reservation_clock,
    state_conflict,
    transition,
)
from app.services.order_queries import order_details_query
from app.services.order_tracking import order_not_found

COMMAND_STATES = {
    StaffOrderCommand.START_ASSEMBLING: (OrderStatus.NEW, OrderStatus.ASSEMBLING),
    StaffOrderCommand.MARK_READY: (OrderStatus.ASSEMBLING, OrderStatus.READY),
    StaffOrderCommand.COMPLETE: (OrderStatus.READY, OrderStatus.COMPLETED),
}


def available_actions(
    status: OrderStatus, deadline: datetime | None, now: datetime
) -> list[StaffOrderCommand]:
    if status not in ACTIVE_STATUSES or deadline is None or deadline <= now:
        return []
    return [
        command
        for command in StaffOrderCommand
        if command is StaffOrderCommand.CANCEL or COMMAND_STATES[command][0] is status
    ]


def list_staff_orders(session: Session, filters: StaffOrderQuery) -> StaffOrderPageResponse:
    matching = select(
        Order.id,
        Order.public_id,
        Order.status,
        Order.created_at,
        Order.reserved_until,
        Order.total_quantity,
        Order.total,
    )
    if filters.status is not None:
        matching = matching.where(Order.status == filters.status)
    filtered = matching.cte("staff_orders")
    page = (
        select(filtered)
        .order_by(filtered.c.created_at.desc(), filtered.c.id.desc())
        .limit(filters.page_size)
        .offset((filters.page - 1) * filters.page_size)
        .cte("staff_order_page")
    )
    count = select(func.count().label("total_count")).select_from(filtered).cte("staff_order_count")
    rows = session.execute(
        select(page, count.c.total_count)
        .select_from(count.outerjoin(page, true()))
        .order_by(page.c.created_at.desc(), page.c.id.desc())
    ).all()
    return StaffOrderPageResponse(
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


def read_staff_order(session: Session, order_id: int) -> StaffOrderResponse:
    row = session.execute(order_details_query(staff=True).where(Order.id == order_id)).one_or_none()
    if row is None:
        raise order_not_found()
    return StaffOrderResponse.model_validate(
        {
            **row._mapping,
            "available_actions": available_actions(row.status, row.reserved_until, row.observed_at),
        }
    )


def command_order(
    session: Session,
    token: str | None,
    order_id: int,
    command: StaffOrderCommand,
    settings: Settings,
) -> StaffOrderResponse:
    conflict = None
    try:
        actor = current_user(session, token, lock=True)
        if actor.role not in {UserRole.STAFF, UserRole.ADMIN}:
            raise ApiError(403, "FORBIDDEN", "Недостаточно прав для выполнения операции.")
        order = session.scalar(
            select(Order)
            .where(Order.id == order_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if order is None:
            raise order_not_found()
        if order.status not in ACTIVE_STATUSES or order.reserved_until is None:
            raise state_conflict(order)
        stock = lock_reserved_stock(session, order)
        now = reservation_clock(session)
        if expire_locked_order(session, order, stock, now):
            conflict = state_conflict(order)
        else:
            if (
                command is not StaffOrderCommand.CANCEL
                and COMMAND_STATES[command][0] is not order.status
            ):
                raise state_conflict(order)
            target = (
                OrderStatus.CANCELLED
                if command is StaffOrderCommand.CANCEL
                else COMMAND_STATES[command][1]
            )
            if command is StaffOrderCommand.MARK_READY:
                order.reserved_until = now + timedelta(
                    hours=settings.order_pickup_reservation_hours
                )
            elif command is StaffOrderCommand.COMPLETE:
                for inventory, quantity in stock:
                    inventory.on_hand -= quantity
                    session.add(
                        StockMovement(
                            sku_id=inventory.sku_id,
                            movement_type=StockMovementType.SALE,
                            quantity=-quantity,
                            actor_user_id=actor.id,
                            actor_name=actor.name,
                            order_id=order.id,
                            reason="Выдача предварительного заказа",
                            created_at=now,
                        )
                    )
                release_reservation(order, stock, now)
                order.payment_status = PaymentStatus.PAID
            elif command is StaffOrderCommand.CANCEL:
                release_reservation(order, stock, now)
            transition(session, order, target, now, actor, actor_type=OrderActorType.STAFF)
        session.flush()
        response = read_staff_order(session, order.id)
        session.commit()
    except Exception:
        session.rollback()
        raise
    if conflict is not None:
        raise conflict
    return response
