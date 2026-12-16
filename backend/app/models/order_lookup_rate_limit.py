"""Shared public lookup quotas without retaining IP addresses or order identifiers."""

from datetime import datetime

from sqlalchemy import CheckConstraint, DateTime, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class OrderLookupRateLimit(Base):
    __tablename__ = "order_lookup_rate_limits"
    __table_args__ = (
        CheckConstraint("key_hash ~ '^[a-f0-9]{64}$'", name="key_hash"),
        CheckConstraint("attempts > 0", name="positive_attempts"),
    )

    key_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    attempts: Mapped[int] = mapped_column(Integer)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
