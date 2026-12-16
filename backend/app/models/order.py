"""Preorders keep their owner, request identity and historical sale snapshots."""

from datetime import datetime
from decimal import Decimal
from enum import StrEnum
from uuid import UUID, uuid4

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    DateTime,
    Enum,
    ForeignKey,
    Identity,
    Index,
    Integer,
    Numeric,
    String,
    UniqueConstraint,
    Uuid,
    func,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base


class OrderStatus(StrEnum):
    NEW = "NEW"
    ASSEMBLING = "ASSEMBLING"
    READY = "READY"
    COMPLETED = "COMPLETED"
    CANCELLED = "CANCELLED"
    EXPIRED = "EXPIRED"


class PaymentStatus(StrEnum):
    UNPAID = "UNPAID"
    PAID = "PAID"


class OrderActorType(StrEnum):
    CUSTOMER = "CUSTOMER"
    STAFF = "STAFF"
    SYSTEM = "SYSTEM"


UUID4_CHECK = (
    "{}::text ~ '^[0-9a-f]{{8}}-[0-9a-f]{{4}}-4[0-9a-f]{{3}}-[89ab][0-9a-f]{{3}}-[0-9a-f]{{12}}$'"
)


class Order(Base):
    __tablename__ = "orders"
    __table_args__ = (
        CheckConstraint(
            "(user_id IS NOT NULL) <> (guest_token_hash IS NOT NULL)", name="exactly_one_owner"
        ),
        CheckConstraint(
            "guest_token_hash IS NULL OR guest_token_hash ~ '^[a-f0-9]{64}$'",
            name="guest_token_hash",
        ),
        CheckConstraint(UUID4_CHECK.format("public_id"), name="public_id_uuid4"),
        CheckConstraint(UUID4_CHECK.format("client_request_id"), name="client_request_id_uuid4"),
        CheckConstraint("request_hash ~ '^[a-f0-9]{64}$'", name="request_hash"),
        CheckConstraint(
            "char_length(customer_name) BETWEEN 2 AND 100 AND customer_name = btrim(customer_name)",
            name="customer_name",
        ),
        CheckConstraint("phone ~ '^\\+[0-9]{10,15}$'", name="phone"),
        CheckConstraint(
            "email IS NULL OR (char_length(email) BETWEEN 3 AND 254 "
            "AND email = lower(btrim(email)))",
            name="email",
        ),
        CheckConstraint(
            "comment IS NULL OR (char_length(comment) BETWEEN 1 AND 500 "
            "AND comment = btrim(comment))",
            name="comment",
        ),
        CheckConstraint("payment_method = 'PAY_ON_PICKUP'", name="payment_method"),
        CheckConstraint("fulfillment_method = 'PICKUP'", name="fulfillment_method"),
        CheckConstraint("currency = 'RUB'", name="currency"),
        CheckConstraint("total_quantity BETWEEN 1 AND 99000", name="total_quantity"),
        CheckConstraint("total >= 0 AND total <> 'NaN'::numeric", name="total_nonnegative"),
        CheckConstraint(
            "reserved_until IS NULL OR reserved_until > created_at",
            name="reservation_after_creation",
        ),
        CheckConstraint(
            "(status IN ('NEW', 'ASSEMBLING', 'READY')) = (reserved_until IS NOT NULL)",
            name="reservation_status",
        ),
        CheckConstraint(
            "(status = 'COMPLETED') = (payment_status = 'PAID')",
            name="payment_status_matches_completion",
        ),
        Index("ix_orders_user_created", "user_id", "created_at", "id"),
        Index("ix_orders_guest_created", "guest_token_hash", "created_at", "id"),
        Index(
            "ix_orders_active_reservation",
            "reserved_until",
            "id",
            postgresql_where=text("status IN ('NEW', 'ASSEMBLING', 'READY')"),
        ),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    public_id: Mapped[UUID] = mapped_column(
        Uuid, default=uuid4, server_default=text("gen_random_uuid()"), unique=True
    )
    client_request_id: Mapped[UUID] = mapped_column(Uuid, unique=True)
    request_hash: Mapped[str] = mapped_column(String(64))
    user_id: Mapped[int | None] = mapped_column(
        BigInteger, ForeignKey("users.id", ondelete="RESTRICT")
    )
    guest_token_hash: Mapped[str | None] = mapped_column(String(64))
    customer_name: Mapped[str] = mapped_column(String(100))
    phone: Mapped[str] = mapped_column(String(16))
    email: Mapped[str | None] = mapped_column(String(254))
    comment: Mapped[str | None] = mapped_column(String(500))
    payment_method: Mapped[str] = mapped_column(
        String(30), default="PAY_ON_PICKUP", server_default="PAY_ON_PICKUP"
    )
    fulfillment_method: Mapped[str] = mapped_column(
        String(10), default="PICKUP", server_default="PICKUP"
    )
    status: Mapped[OrderStatus] = mapped_column(
        Enum(
            OrderStatus,
            native_enum=False,
            create_constraint=True,
            validate_strings=True,
            name="status",
        ),
        default=OrderStatus.NEW,
        server_default=OrderStatus.NEW.value,
    )
    payment_status: Mapped[PaymentStatus] = mapped_column(
        Enum(
            PaymentStatus,
            native_enum=False,
            create_constraint=True,
            validate_strings=True,
            name="payment_status",
        ),
        default=PaymentStatus.UNPAID,
        server_default=PaymentStatus.UNPAID.value,
    )
    currency: Mapped[str] = mapped_column(String(3), default="RUB", server_default="RUB")
    total_quantity: Mapped[int] = mapped_column(Integer)
    total: Mapped[Decimal] = mapped_column(Numeric(20, 2))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )
    reserved_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    items: Mapped[list[OrderItem]] = relationship(
        back_populates="order", order_by="OrderItem.position", passive_deletes="all"
    )
    history: Mapped[list[OrderStatusHistory]] = relationship(
        back_populates="order", order_by="OrderStatusHistory.id", passive_deletes="all"
    )


class OrderItem(Base):
    __tablename__ = "order_items"
    __table_args__ = (
        UniqueConstraint("order_id", "position", name="uq_order_items_position"),
        CheckConstraint("position BETWEEN 0 AND 999", name="position"),
        CheckConstraint("quantity BETWEEN 1 AND 99", name="quantity"),
        CheckConstraint("btrim(name) <> ''", name="name"),
        CheckConstraint("btrim(article) <> ''", name="article"),
        CheckConstraint("unit_price >= 0 AND unit_price <> 'NaN'::numeric", name="price"),
        CheckConstraint(
            "line_total = quantity * unit_price AND line_total <> 'NaN'::numeric", name="line_total"
        ),
    )

    order_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("orders.id", ondelete="RESTRICT"), primary_key=True
    )
    sku_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("skus.id", ondelete="RESTRICT"), primary_key=True, index=True
    )
    position: Mapped[int] = mapped_column(Integer)
    name: Mapped[str] = mapped_column(String(200))
    article: Mapped[str] = mapped_column(String(100))
    product_slug: Mapped[str] = mapped_column(String(200))
    quantity: Mapped[int] = mapped_column(Integer)
    unit_price: Mapped[Decimal] = mapped_column(Numeric(12, 2))
    line_total: Mapped[Decimal] = mapped_column(Numeric(16, 2))
    order: Mapped[Order] = relationship(back_populates="items")


class OrderStatusHistory(Base):
    __tablename__ = "order_status_history"
    __table_args__ = (
        CheckConstraint(
            "coalesce((from_status IS NULL AND status = 'NEW') OR "
            "(from_status = 'NEW' AND status IN ('ASSEMBLING', 'CANCELLED', 'EXPIRED')) OR "
            "(from_status = 'ASSEMBLING' AND status IN ('READY', 'CANCELLED', 'EXPIRED')) OR "
            "(from_status = 'READY' AND status IN ('COMPLETED', 'CANCELLED', 'EXPIRED')), false)",
            name="transition",
        ),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    order_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("orders.id", ondelete="RESTRICT"), index=True
    )
    from_status: Mapped[OrderStatus | None] = mapped_column(
        Enum(
            OrderStatus,
            native_enum=False,
            create_constraint=True,
            validate_strings=True,
            name="from_status",
        )
    )
    status: Mapped[OrderStatus] = mapped_column(
        Enum(
            OrderStatus,
            native_enum=False,
            create_constraint=True,
            validate_strings=True,
            name="status",
        )
    )
    actor_type: Mapped[OrderActorType] = mapped_column(
        Enum(
            OrderActorType,
            native_enum=False,
            create_constraint=True,
            validate_strings=True,
            name="actor_type",
        )
    )
    actor_user_id: Mapped[int | None] = mapped_column(
        BigInteger, ForeignKey("users.id", ondelete="RESTRICT"), index=True
    )
    actor_name: Mapped[str | None] = mapped_column(String(100))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    order: Mapped[Order] = relationship(back_populates="history")
