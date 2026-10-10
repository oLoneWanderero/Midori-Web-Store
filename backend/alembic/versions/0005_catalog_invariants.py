"""Protect the category tree and the primary product image.

Revision ID: 0005_catalog_invariants
Revises: 0004_catalog_inventory
"""

import sqlalchemy as sa
from alembic import op

revision = "0005_catalog_invariants"
down_revision = "0004_catalog_inventory"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Freeze category writes while validating rows created before the trigger existed.
    op.execute("LOCK TABLE categories IN SHARE ROW EXCLUSIVE MODE")
    op.execute(
        """
        DO $$
        BEGIN
            IF EXISTS (
                WITH RECURSIVE reachable(id) AS (
                    SELECT id FROM categories WHERE parent_id IS NULL
                    UNION
                    SELECT child.id FROM categories AS child
                    JOIN reachable AS parent ON child.parent_id = parent.id
                )
                SELECT 1 FROM categories WHERE id NOT IN (SELECT id FROM reachable)
            ) THEN
                RAISE EXCEPTION USING
                    ERRCODE = '23514',
                    CONSTRAINT = 'ck_categories_acyclic',
                    MESSAGE = 'Category tree must be acyclic';
            END IF;
        END;
        $$
        """
    )
    op.execute(
        """
        CREATE FUNCTION check_category_acyclic() RETURNS trigger
        LANGUAGE plpgsql VOLATILE AS $$
        DECLARE
            ancestor_id bigint := NEW.parent_id;
            visited bigint[] := ARRAY[NEW.id];
        BEGIN
            WHILE ancestor_id IS NOT NULL LOOP
                IF ancestor_id = ANY(visited) THEN
                    RAISE EXCEPTION USING
                        ERRCODE = '23514',
                        CONSTRAINT = 'ck_categories_acyclic',
                        MESSAGE = 'Category tree must be acyclic';
                END IF;
                visited := array_append(visited, ancestor_id);
                -- Shared row locks prevent concurrent moves of checked ancestors.
                SELECT parent_id INTO ancestor_id FROM categories
                WHERE id = ancestor_id FOR SHARE;
            END LOOP;
            RETURN NEW;
        END;
        $$
        """
    )
    # AFTER sees every changed row, including multi-row inserts and updates.
    op.execute(
        """
        CREATE TRIGGER categories_acyclic
        AFTER INSERT OR UPDATE OF id, parent_id ON categories
        FOR EACH ROW EXECUTE FUNCTION check_category_acyclic()
        """
    )
    op.create_index(
        "uq_product_images_primary_per_product",
        "product_images",
        ["product_id"],
        unique=True,
        postgresql_where=sa.text("is_primary"),
    )


def downgrade() -> None:
    op.drop_index("uq_product_images_primary_per_product", table_name="product_images")
    op.execute("DROP TRIGGER categories_acyclic ON categories")
    op.execute("DROP FUNCTION check_category_acyclic()")
