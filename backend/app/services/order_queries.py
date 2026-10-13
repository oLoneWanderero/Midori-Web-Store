"""Build one consistent snapshot of order details for an explicit audience."""

from typing import Any

from sqlalchemy import Select, String, cast, func, select
from sqlalchemy.dialects.postgresql import aggregate_order_by

from app.models import Order, OrderItem, OrderStatusHistory


def order_details_query(*, staff: bool = False) -> Select[*tuple[Any, ...]]:
    item_fields: list[Any] = [
        "name",
        OrderItem.name,
        "quantity",
        OrderItem.quantity,
        "unit_price",
        cast(OrderItem.unit_price, String),
        "line_total",
        cast(OrderItem.line_total, String),
    ]
    history_fields: list[Any] = [
        "status",
        OrderStatusHistory.status,
        "created_at",
        OrderStatusHistory.created_at,
    ]
    if staff:
        item_fields.extend(["sku_id", OrderItem.sku_id, "article", OrderItem.article])
        history_fields.extend(
            [
                "id",
                OrderStatusHistory.id,
                "actor_type",
                OrderStatusHistory.actor_type,
                "actor_name",
                OrderStatusHistory.actor_name,
            ]
        )
    items = (
        select(
            func.jsonb_agg(
                aggregate_order_by(func.jsonb_build_object(*item_fields), OrderItem.position)
            )
        )
        .where(OrderItem.order_id == Order.id)
        .scalar_subquery()
    )
    history = (
        select(
            func.jsonb_agg(
                aggregate_order_by(
                    func.jsonb_build_object(*history_fields),
                    OrderStatusHistory.created_at,
                    OrderStatusHistory.id,
                )
            )
        )
        .where(OrderStatusHistory.order_id == Order.id)
        .scalar_subquery()
    )
    query: Select[*tuple[Any, ...]] = select(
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
    )
    if staff:
        query = query.add_columns(Order.payment_status, func.clock_timestamp().label("observed_at"))
    return query
