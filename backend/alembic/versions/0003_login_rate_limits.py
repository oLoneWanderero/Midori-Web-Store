"""Add shared, pseudonymous login attempt quotas."""

import sqlalchemy as sa
from alembic import op

revision: str = "0003_login_rate_limits"
down_revision: str | None = "0002_users_sessions"
branch_labels: str | None = None
depends_on: str | None = None


def upgrade() -> None:
    op.create_table(
        "login_rate_limits",
        sa.Column("key_hash", sa.String(64), nullable=False),
        sa.Column("attempts", sa.Integer(), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "key_hash ~ '^[a-f0-9]{64}$'", name=op.f("ck_login_rate_limits_key_hash")
        ),
        sa.CheckConstraint("attempts > 0", name=op.f("ck_login_rate_limits_positive_attempts")),
        sa.PrimaryKeyConstraint("key_hash", name=op.f("pk_login_rate_limits")),
    )
    op.create_index("ix_login_rate_limits_expires_at", "login_rate_limits", ["expires_at"])


def downgrade() -> None:
    op.drop_index("ix_login_rate_limits_expires_at", table_name="login_rate_limits")
    op.drop_table("login_rate_limits")
