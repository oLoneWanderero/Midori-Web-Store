"""Permanent physical-stock ledger; reservations are recorded in order history."""

from datetime import datetime
from enum import StrEnum

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    DateTime,
    Enum,
    ForeignKey,
    Identity,
    Index,
    Integer,
    String,
    func,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class StockMovementType(StrEnum):
    RECEIPT = "RECEIPT"
    SALE = "SALE"
    WRITE_OFF = "WRITE_OFF"
    ADJUSTMENT = "ADJUSTMENT"


class StockMovement(Base):
    __tablename__ = "stock_movements"
    __table_args__ = (
        CheckConstraint("quantity <> 0", name="quantity_nonzero"),
        CheckConstraint(
            "(type = 'RECEIPT' AND quantity > 0) OR "
            "(type IN ('SALE', 'WRITE_OFF') AND quantity < 0) OR type = 'ADJUSTMENT'",
            name="quantity_direction",
        ),
        CheckConstraint("(type = 'SALE') = (order_id IS NOT NULL)", name="sale_order"),
        CheckConstraint("btrim(actor_name) <> ''", name="actor_name"),
        CheckConstraint("btrim(reason) <> ''", name="reason"),
        Index(
            "uq_stock_movements_order_sku_sale",
            "order_id",
            "sku_id",
            unique=True,
            postgresql_where=text("type = 'SALE'"),
        ),
        Index("ix_stock_movements_sku_created", "sku_id", "created_at", "id"),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    sku_id: Mapped[int] = mapped_column(BigInteger, ForeignKey("skus.id", ondelete="RESTRICT"))
    movement_type: Mapped[StockMovementType] = mapped_column(
        "type",
        Enum(
            StockMovementType,
            native_enum=False,
            create_constraint=True,
            validate_strings=True,
            name="type",
        ),
    )
    quantity: Mapped[int] = mapped_column(Integer)
    actor_user_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("users.id", ondelete="RESTRICT"), index=True
    )
    actor_name: Mapped[str] = mapped_column(String(100))
    order_id: Mapped[int | None] = mapped_column(
        BigInteger, ForeignKey("orders.id", ondelete="RESTRICT"), index=True
    )
    reason: Mapped[str] = mapped_column(String(500))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
