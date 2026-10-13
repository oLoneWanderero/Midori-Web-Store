"""Consistent stored orders and sessions for account-order integration scenarios."""

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from uuid import uuid4

from sqlalchemy import select

from app.core.session_tokens import generate_session_token, hash_session_token
from app.db.session import Database
from app.models import (
    Inventory,
    Order,
    OrderActorType,
    OrderItem,
    OrderStatus,
    OrderStatusHistory,
    PaymentStatus,
    Sku,
    User,
    UserRole,
    UserSession,
)


@dataclass(frozen=True)
class Account:
    user: User
    token: str


def create_account(
    database: Database,
    password_hash: str,
    *,
    email: str = "buyer@example.com",
    role: UserRole = UserRole.CUSTOMER,
) -> Account:
    token = generate_session_token()
    with database.sessions.begin() as session:
        user = User(name="Покупатель", email=email, password_hash=password_hash, role=role)
        session.add(user)
        session.flush()
        session.add(
            UserSession(
                user_id=user.id,
                token_hash=hash_session_token(token),
                expires_at=datetime.now(UTC) + timedelta(hours=24),
            )
        )
    return Account(user, token)


def saved_order(
    database: Database,
    user_id: int | None,
    skus: list[Sku],
    *,
    status: OrderStatus = OrderStatus.NEW,
    created_at: datetime | None = None,
) -> Order:
    created_at = created_at or datetime.now(UTC) - timedelta(hours=1)
    active = status in {OrderStatus.NEW, OrderStatus.ASSEMBLING, OrderStatus.READY}
    chain = [OrderStatus.NEW]
    if status in {OrderStatus.ASSEMBLING, OrderStatus.READY, OrderStatus.COMPLETED}:
        chain.append(OrderStatus.ASSEMBLING)
    if status in {OrderStatus.READY, OrderStatus.COMPLETED}:
        chain.append(OrderStatus.READY)
    if status in {OrderStatus.CANCELLED, OrderStatus.EXPIRED, OrderStatus.COMPLETED}:
        chain.append(status)
    with database.sessions.begin() as session:
        order = Order(
            client_request_id=uuid4(),
            request_hash="a" * 64,
            user_id=user_id,
            guest_token_hash="b" * 64 if user_id is None else None,
            customer_name="Историческое имя",
            phone="+79141234567",
            email="snapshot@example.com",
            comment="Сохранённый комментарий",
            total_quantity=2 * len(skus),
            total=sum((sku.price * 2 for sku in skus), Decimal("0.00")),
            status=status,
            payment_status=PaymentStatus.PAID
            if status is OrderStatus.COMPLETED
            else PaymentStatus.UNPAID,
            created_at=created_at,
            updated_at=created_at,
            reserved_until=created_at + timedelta(days=1) if active else None,
            items=[
                OrderItem(
                    sku_id=sku.id,
                    position=index,
                    name=f"Снимок {sku.id}",
                    article=sku.sku,
                    product_slug=f"snapshot-{sku.id}",
                    quantity=2,
                    unit_price=sku.price,
                    line_total=sku.price * 2,
                )
                for index, sku in enumerate(skus)
            ],
            history=[
                OrderStatusHistory(
                    from_status=chain[index - 1] if index else None,
                    status=value,
                    actor_type=OrderActorType.STAFF if index else OrderActorType.CUSTOMER,
                    actor_name="Служебное имя" if index else "Историческое имя",
                    actor_user_id=None if index else user_id,
                    created_at=created_at + timedelta(seconds=index),
                )
                for index, value in enumerate(chain)
            ],
        )
        session.add(order)
        if active or status is OrderStatus.COMPLETED:
            for stock in session.scalars(
                select(Inventory).where(Inventory.sku_id.in_([sku.id for sku in skus]))
            ):
                if active:
                    stock.reserved += 2
                else:
                    stock.on_hand -= 2
    return order
