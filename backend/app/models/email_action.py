"""Pending registrations and single-use recovery links, containing only credential hashes."""

from datetime import datetime
from enum import StrEnum

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    DateTime,
    Enum,
    ForeignKey,
    Identity,
    String,
    UniqueConstraint,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class EmailActionPurpose(StrEnum):
    REGISTER = "REGISTER"
    PASSWORD_RESET = "PASSWORD_RESET"


class EmailAction(Base):
    __tablename__ = "email_actions"
    __table_args__ = (
        UniqueConstraint("purpose", "email", name="uq_email_actions_purpose_email"),
        CheckConstraint("token_hash ~ '^[a-f0-9]{64}$'", name="token_hash"),
        CheckConstraint("expires_at > created_at", name="expires_after_creation"),
        CheckConstraint(
            "email = lower(btrim(email)) AND char_length(email) BETWEEN 3 AND 254",
            name="email_normalized",
        ),
        CheckConstraint(
            "(purpose = 'REGISTER' AND name IS NOT NULL AND user_id IS NULL) OR "
            "(purpose = 'PASSWORD_RESET' AND name IS NULL AND user_id IS NOT NULL)",
            name="purpose_payload",
        ),
        CheckConstraint(
            "name IS NULL OR (char_length(name) BETWEEN 2 AND 100 AND btrim(name) <> '')",
            name="name",
        ),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    purpose: Mapped[EmailActionPurpose] = mapped_column(
        Enum(
            EmailActionPurpose,
            native_enum=False,
            create_constraint=True,
            validate_strings=True,
            name="email_action_purpose",
        )
    )
    email: Mapped[str] = mapped_column(String(254))
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    name: Mapped[str | None] = mapped_column(String(100))
    password_hash: Mapped[str] = mapped_column(String(255))
    user_id: Mapped[int | None] = mapped_column(
        BigInteger, ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
