"""Keep anonymized account references for permanent order and stock history."""

import sqlalchemy as sa
from alembic import op

revision: str = "0011_account_deletion"
down_revision: str | None = "0010_email_actions"
branch_labels: str | None = None
depends_on: str | None = None


def upgrade() -> None:
    op.add_column("users", sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True))
    op.create_check_constraint(
        "deleted_account", "users", "deleted_at IS NULL OR (is_blocked AND role = 'CUSTOMER')"
    )


def downgrade() -> None:
    op.drop_constraint(op.f("ck_users_deleted_account"), "users", type_="check")
    op.drop_column("users", "deleted_at")
