"""Cart migrations match ORM metadata and preserve existing account/catalog data."""

from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import func, inspect, select, text

from app.core.passwords import hash_password
from app.db.session import Database
from app.models import Base, Cart, CartItem, LoginRateLimit, Sku, User, UserSession
from app.services.catalog_seed import seed_catalog

pytestmark = pytest.mark.postgres
HEAD = "0006_carts"
PREVIOUS = "0005_catalog_invariants"
CART_TABLES = {"carts", "cart_items"}


def test_cart_upgrade_downgrade_and_reupgrade_preserve_existing_data(database: Database) -> None:
    config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    with database.engine.connect() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, PREVIOUS)
    with database.sessions() as session:
        seed_catalog(session)
    now = datetime.now(UTC)
    with database.sessions.begin() as session:
        user = User(name="Анна", email="anna@example.com", password_hash=hash_password("test-pass"))
        session.add(user)
        session.flush()
        session.add_all(
            [
                UserSession(
                    user_id=user.id, token_hash="a" * 64, expires_at=now + timedelta(days=1)
                ),
                LoginRateLimit(
                    key_hash="b" * 64, attempts=2, expires_at=now + timedelta(minutes=15)
                ),
            ]
        )
    with database.engine.connect() as connection:
        original_tables = [
            table
            for table in Base.metadata.sorted_tables
            if table.name in inspect(connection).get_table_names() and table.name not in CART_TABLES
        ]
        before = [
            connection.execute(select(table).order_by(*table.primary_key)).all()
            for table in original_tables
        ]
        connection.rollback()
        config.attributes["connection"] = connection
        command.upgrade(config, HEAD)
        assert connection.scalar(text("SELECT version_num FROM alembic_version")) == HEAD
        assert set(inspect(connection).get_table_names()) >= CART_TABLES
        assert [
            connection.execute(select(table).order_by(*table.primary_key)).all()
            for table in original_tables
        ] == before
        connection.rollback()

    with database.sessions.begin() as session:
        sku_id = session.scalar(select(Sku.id).order_by(Sku.id).limit(1))
        assert sku_id is not None
        session.add(Cart(user_id=user.id, items=[CartItem(sku_id=sku_id, quantity=2)]))
    with database.engine.connect() as connection:
        config.attributes["connection"] = connection
        command.downgrade(config, PREVIOUS)
        assert connection.scalar(text("SELECT version_num FROM alembic_version")) == PREVIOUS
        assert CART_TABLES.isdisjoint(inspect(connection).get_table_names())
        assert [
            connection.execute(select(table).order_by(*table.primary_key)).all()
            for table in original_tables
        ] == before
        connection.rollback()
        command.upgrade(config, HEAD)
        assert connection.scalar(select(func.count()).select_from(Cart)) == 0
        command.upgrade(config, "head")
        command.check(config)


def test_cart_keys_indexes_and_columns_match_owner_and_quantity_rules(
    migrated_database: Database,
) -> None:
    inspector = inspect(migrated_database.engine)
    assert inspector.get_pk_constraint("cart_items")["constrained_columns"] == ["cart_id", "sku_id"]
    assert {tuple(item["column_names"]) for item in inspector.get_unique_constraints("carts")} == {
        ("user_id",),
        ("guest_token_hash",),
    }
    assert any(index["column_names"] == ["sku_id"] for index in inspector.get_indexes("cart_items"))
    foreign_keys = {
        (table, key["constrained_columns"][0]): key["options"]["ondelete"]
        for table in ("carts", "cart_items")
        for key in inspector.get_foreign_keys(table)
    }
    assert foreign_keys == {
        ("carts", "user_id"): "CASCADE",
        ("cart_items", "cart_id"): "CASCADE",
        ("cart_items", "sku_id"): "RESTRICT",
    }
    assert {column["name"] for column in inspector.get_columns("carts")} == {
        "id",
        "user_id",
        "guest_token_hash",
        "created_at",
        "updated_at",
    }
    assert {column["name"] for column in inspector.get_columns("cart_items")} == {
        "cart_id",
        "sku_id",
        "quantity",
        "created_at",
        "updated_at",
    }
