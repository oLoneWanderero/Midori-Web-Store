"""Create one atomic preorder and reserve stock under stable database locks."""

import hashlib
from dataclasses import dataclass
from datetime import timedelta
from decimal import Decimal

from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.errors import ApiError
from app.models import (
    CartItem,
    Inventory,
    Order,
    OrderActorType,
    OrderItem,
    OrderStatus,
    OrderStatusHistory,
    Product,
    Sku,
)
from app.schemas.order import CreateOrderRequest, CreateOrderResponse
from app.services.cart import CartOwner, lock_cart
from app.services.cart_availability import lock_catalog_item, quantity_conflict, unavailable
from app.services.order_requests import replay_order, request_hash
from app.services.products import public_product_query


@dataclass(frozen=True)
class CreationResult:
    response: CreateOrderResponse
    created: bool


def existing_order(session: Session, data: CreateOrderRequest) -> Order | None:
    return session.scalar(select(Order).where(Order.client_request_id == data.client_request_id))


def lock_request(session: Session, data: CreateOrderRequest) -> None:
    digest = hashlib.sha256(b"preorder-request:" + data.client_request_id.bytes).digest()
    key = int.from_bytes(digest[:8], "big", signed=True)
    # A hash collision only serializes unrelated keys. Lookup still uses the full UUID.
    session.execute(select(func.pg_advisory_xact_lock(key)))


def persist_order(
    session: Session,
    owner: CartOwner,
    data: CreateOrderRequest,
    settings: Settings,
    fingerprint: str,
) -> CreateOrderResponse:
    current_cart = lock_cart(session, owner)
    saved = (
        []
        if current_cart is None
        else session.execute(
            select(CartItem.sku_id, CartItem.quantity)
            .where(CartItem.cart_id == current_cart.id)
            .order_by(CartItem.sku_id)
        ).all()
    )
    if list(saved) != [(item.sku_id, item.quantity) for item in data.items]:
        raise ApiError(409, "CART_CHANGED", "Состав корзины изменился. Проверьте заказ заново.")
    assert current_cart is not None

    snapshots = []
    total = Decimal("0.00")
    for position, item in enumerate(data.items):
        lock_catalog_item(session, item.sku_id, for_reservation=True)
        row = session.execute(
            public_product_query()
            .with_only_columns(
                Product.name,
                Product.slug,
                Sku.sku,
                Sku.price,
                (Inventory.on_hand - Inventory.reserved).label("available"),
            )
            .where(Sku.id == item.sku_id)
        ).one_or_none()
        if row is None or row.available <= 0:
            raise unavailable()
        if row.available < item.quantity:
            raise quantity_conflict()
        inventory = session.get(Inventory, item.sku_id, populate_existing=True)
        assert inventory is not None
        inventory.reserved += item.quantity
        line_total = row.price * item.quantity
        total += line_total
        snapshots.append(
            OrderItem(
                sku_id=item.sku_id,
                position=position,
                name=row.name,
                article=row.sku,
                product_slug=row.slug,
                quantity=item.quantity,
                unit_price=row.price,
                line_total=line_total,
            )
        )

    # Measure the lifetime after all waits; transaction start may be much earlier.
    now = session.execute(select(func.clock_timestamp())).scalar_one()
    order = Order(
        client_request_id=data.client_request_id,
        request_hash=fingerprint,
        user_id=owner.user_id,
        guest_token_hash=owner.guest_token_hash,
        customer_name=data.customer_name,
        phone=data.phone,
        email=data.email,
        comment=data.comment,
        total_quantity=sum(item.quantity for item in data.items),
        total=total,
        created_at=now,
        updated_at=now,
        reserved_until=now + timedelta(hours=settings.order_initial_reservation_hours),
        items=snapshots,
        history=[
            OrderStatusHistory(
                status=OrderStatus.NEW,
                actor_type=OrderActorType.CUSTOMER,
                actor_user_id=owner.user_id,
                actor_name=data.customer_name,
                created_at=now,
            )
        ],
    )
    session.add(order)
    session.execute(delete(CartItem).where(CartItem.cart_id == current_cart.id))
    current_cart.updated_at = now
    session.flush()
    return CreateOrderResponse(public_id=order.public_id)


def create_order(
    session: Session, owner: CartOwner, data: CreateOrderRequest, settings: Settings
) -> CreationResult:
    fingerprint = request_hash(data)
    try:
        lock_request(session, data)
        previous = existing_order(session, data)
        if previous is not None:
            result = CreationResult(replay_order(previous, owner, fingerprint), created=False)
        else:
            result = CreationResult(
                persist_order(session, owner, data, settings, fingerprint), created=True
            )
        session.commit()
        return result
    except IntegrityError as error:
        session.rollback()
        # The unique key remains the backstop if another writer bypasses our advisory lock.
        constraint = getattr(getattr(error.orig, "diag", None), "constraint_name", None)
        if constraint != "uq_orders_client_request_id":
            raise
        previous = existing_order(session, data)
        if previous is None:
            raise
        try:
            response = replay_order(previous, owner, fingerprint)
        finally:
            session.rollback()
        return CreationResult(response, created=False)
    except Exception:
        session.rollback()
        raise
