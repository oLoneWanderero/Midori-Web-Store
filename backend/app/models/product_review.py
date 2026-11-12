"""One review per product and author, with explicit administrative hiding."""

from datetime import datetime

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Identity,
    Index,
    SmallInteger,
    String,
    Text,
    UniqueConstraint,
    false,
    func,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base
from app.models.catalog import Product
from app.models.user import User


class ProductReview(Base):
    __tablename__ = "product_reviews"
    __table_args__ = (
        UniqueConstraint("product_id", "user_id", name="uq_product_reviews_product_user"),
        CheckConstraint("rating BETWEEN 1 AND 5", name="rating_range"),
        CheckConstraint("version BETWEEN 1 AND 9007199254740991", name="version_range"),
        CheckConstraint(
            "comment IS NULL OR (char_length(comment) BETWEEN 1 AND 2000 "
            "AND comment ~ '[^[:space:]]')",
            name="comment",
        ),
        CheckConstraint(
            "hidden_reason IS NULL OR (char_length(hidden_reason) BETWEEN 3 AND 500 "
            "AND hidden_reason ~ '[^[:space:]]')",
            name="hidden_reason",
        ),
        CheckConstraint(
            "(is_hidden AND hidden_reason IS NOT NULL AND hidden_at IS NOT NULL "
            "AND hidden_by IS NOT NULL) OR "
            "(NOT is_hidden AND hidden_reason IS NULL AND hidden_at IS NULL "
            "AND hidden_by IS NULL)",
            name="visibility",
        ),
        Index(
            "ix_product_reviews_product_visibility_created",
            "product_id",
            "is_hidden",
            text("created_at DESC"),
            text("id DESC"),
        ),
        Index("ix_product_reviews_created", text("created_at DESC"), text("id DESC")),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    product_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("products.id", ondelete="CASCADE")
    )
    user_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    rating: Mapped[int] = mapped_column(SmallInteger)
    comment: Mapped[str | None] = mapped_column(Text)
    version: Mapped[int] = mapped_column(BigInteger, default=1, server_default="1")
    is_hidden: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())
    hidden_reason: Mapped[str | None] = mapped_column(String(500))
    hidden_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    hidden_by: Mapped[int | None] = mapped_column(
        BigInteger, ForeignKey("users.id", ondelete="RESTRICT")
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )

    product: Mapped[Product] = relationship()
    author: Mapped[User] = relationship(foreign_keys=[user_id])
    moderator: Mapped[User | None] = relationship(foreign_keys=[hidden_by])
