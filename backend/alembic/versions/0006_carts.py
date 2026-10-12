"""Add current guest/user carts and their unique SKU entries."""

import sqlalchemy as sa
from alembic import op

revision: str = "0006_carts"
down_revision: str | None = "0005_catalog_invariants"
branch_labels: str | None = None
depends_on: str | None = None


def upgrade() -> None:
    op.create_table(
        "carts",
        sa.Column("id", sa.BigInteger(), sa.Identity(), nullable=False),
        sa.Column("user_id", sa.BigInteger(), nullable=True),
        sa.Column("guest_token_hash", sa.String(64), nullable=True),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.CheckConstraint(
            "(user_id IS NOT NULL) <> (guest_token_hash IS NOT NULL)",
            name=op.f("ck_carts_exactly_one_owner"),
        ),
        sa.CheckConstraint(
            "guest_token_hash IS NULL OR guest_token_hash ~ '^[a-f0-9]{64}$'",
            name=op.f("ck_carts_guest_token_hash"),
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["users.id"], name=op.f("fk_carts_user_id_users"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_carts")),
        sa.UniqueConstraint("user_id", name=op.f("uq_carts_user_id")),
        sa.UniqueConstraint("guest_token_hash", name=op.f("uq_carts_guest_token_hash")),
    )
    op.create_table(
        "cart_items",
        sa.Column("cart_id", sa.BigInteger(), nullable=False),
        sa.Column("sku_id", sa.BigInteger(), nullable=False),
        sa.Column("quantity", sa.Integer(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.CheckConstraint("quantity BETWEEN 1 AND 99", name=op.f("ck_cart_items_quantity_range")),
        sa.ForeignKeyConstraint(
            ["cart_id"], ["carts.id"], name=op.f("fk_cart_items_cart_id_carts"), ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["sku_id"], ["skus.id"], name=op.f("fk_cart_items_sku_id_skus"), ondelete="RESTRICT"
        ),
        sa.PrimaryKeyConstraint("cart_id", "sku_id", name=op.f("pk_cart_items")),
    )
    op.create_index(op.f("ix_cart_items_sku_id"), "cart_items", ["sku_id"], unique=False)


def downgrade() -> None:
    op.drop_index(op.f("ix_cart_items_sku_id"), table_name="cart_items")
    op.drop_table("cart_items")
    op.drop_table("carts")
