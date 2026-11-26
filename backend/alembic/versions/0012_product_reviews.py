"""Store product reviews and their current moderation state."""

import sqlalchemy as sa
from alembic import op

revision: str = "0012_product_reviews"
down_revision: str | None = "0011_account_deletion"
branch_labels: str | None = None
depends_on: str | None = None


def upgrade() -> None:
    op.create_table(
        "product_reviews",
        sa.Column("id", sa.BigInteger(), sa.Identity(), primary_key=True),
        sa.Column(
            "product_id",
            sa.BigInteger(),
            sa.ForeignKey("products.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "user_id",
            sa.BigInteger(),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("rating", sa.SmallInteger(), nullable=False),
        sa.Column("comment", sa.Text(), nullable=True),
        sa.Column("version", sa.BigInteger(), server_default="1", nullable=False),
        sa.Column("is_hidden", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.Column("hidden_reason", sa.String(500), nullable=True),
        sa.Column("hidden_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "hidden_by",
            sa.BigInteger(),
            sa.ForeignKey("users.id", ondelete="RESTRICT"),
            nullable=True,
        ),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.UniqueConstraint("product_id", "user_id", name="uq_product_reviews_product_user"),
        sa.CheckConstraint("rating BETWEEN 1 AND 5", name="rating_range"),
        sa.CheckConstraint("version BETWEEN 1 AND 9007199254740991", name="version_range"),
        sa.CheckConstraint(
            "comment IS NULL OR (char_length(comment) BETWEEN 1 AND 2000 "
            "AND comment ~ '[^[:space:]]')",
            name="comment",
        ),
        sa.CheckConstraint(
            "hidden_reason IS NULL OR (char_length(hidden_reason) BETWEEN 3 AND 500 "
            "AND hidden_reason ~ '[^[:space:]]')",
            name="hidden_reason",
        ),
        sa.CheckConstraint(
            "(is_hidden AND hidden_reason IS NOT NULL AND hidden_at IS NOT NULL "
            "AND hidden_by IS NOT NULL) OR "
            "(NOT is_hidden AND hidden_reason IS NULL AND hidden_at IS NULL "
            "AND hidden_by IS NULL)",
            name="visibility",
        ),
    )
    op.create_index("ix_product_reviews_user_id", "product_reviews", ["user_id"])
    op.create_index(
        "ix_product_reviews_product_visibility_created",
        "product_reviews",
        ["product_id", "is_hidden", sa.text("created_at DESC"), sa.text("id DESC")],
    )
    op.create_index(
        "ix_product_reviews_created",
        "product_reviews",
        [sa.text("created_at DESC"), sa.text("id DESC")],
    )


def downgrade() -> None:
    op.drop_table("product_reviews")
