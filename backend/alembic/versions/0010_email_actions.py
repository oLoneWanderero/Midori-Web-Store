"""Store pending registrations and password recovery links without changing existing accounts."""

import sqlalchemy as sa
from alembic import op

revision: str = "0010_email_actions"
down_revision: str | None = "0009_stock_movements"
branch_labels: str | None = None
depends_on: str | None = None


def upgrade() -> None:
    op.create_table(
        "email_actions",
        sa.Column("id", sa.BigInteger(), sa.Identity(), primary_key=True),
        sa.Column(
            "purpose",
            sa.Enum(
                "REGISTER",
                "PASSWORD_RESET",
                native_enum=False,
                create_constraint=True,
                name="email_action_purpose",
            ),
            nullable=False,
        ),
        sa.Column("email", sa.String(254), nullable=False),
        sa.Column("token_hash", sa.String(64), nullable=False, unique=True),
        sa.Column("name", sa.String(100), nullable=True),
        sa.Column("password_hash", sa.String(255), nullable=False),
        sa.Column(
            "user_id", sa.BigInteger(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=True
        ),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("purpose", "email", name="uq_email_actions_purpose_email"),
        sa.CheckConstraint("token_hash ~ '^[a-f0-9]{64}$'", name="token_hash"),
        sa.CheckConstraint("expires_at > created_at", name="expires_after_creation"),
        sa.CheckConstraint(
            "email = lower(btrim(email)) AND char_length(email) BETWEEN 3 AND 254",
            name="email_normalized",
        ),
        sa.CheckConstraint(
            "(purpose = 'REGISTER' AND name IS NOT NULL AND user_id IS NULL) OR "
            "(purpose = 'PASSWORD_RESET' AND name IS NULL AND user_id IS NOT NULL)",
            name="purpose_payload",
        ),
        sa.CheckConstraint(
            "name IS NULL OR (char_length(name) BETWEEN 2 AND 100 AND btrim(name) <> '')",
            name="name",
        ),
    )
    op.create_index("ix_email_actions_user_id", "email_actions", ["user_id"])
    op.create_index("ix_email_actions_expires_at", "email_actions", ["expires_at"])


def downgrade() -> None:
    op.drop_table("email_actions")
