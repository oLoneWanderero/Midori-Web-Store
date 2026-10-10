"""Catalog migrations preserve authentication data and match the ORM metadata."""

from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import Numeric, inspect, select, text

from app.core.passwords import hash_password
from app.db.session import Database
from app.models import Brand, Category, LoginRateLimit, User, UserSession
from app.schemas.catalog import ProductCreate, SkuCreate
from app.services.catalog import create_product

pytestmark = pytest.mark.postgres
HEAD = "0004_catalog_inventory"
PREVIOUS = "0003_login_rate_limits"
CATALOG_TABLES = {"categories", "brands", "products", "skus", "product_images", "inventory"}


def test_catalog_upgrade_and_downgrade_preserve_accounts_sessions_and_quotas(
    database: Database,
) -> None:
    config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    with database.engine.connect() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, PREVIOUS)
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
        auth_tables = [User.__table__, UserSession.__table__, LoginRateLimit.__table__]
        before = [connection.execute(select(table)).all() for table in auth_tables]
        config.attributes["connection"] = connection
        connection.rollback()
        command.upgrade(config, HEAD)
        assert connection.scalar(text("SELECT version_num FROM alembic_version")) == HEAD
        assert set(inspect(connection).get_table_names()) >= CATALOG_TABLES
        assert [connection.execute(select(table)).all() for table in auth_tables] == before
        connection.rollback()
        command.check(config)

    with database.sessions.begin() as session:
        category = Category(slug="care", name="Уход")
        brand = Brand(slug="midori", name="Мидори")
        session.add_all([category, brand])
    with database.sessions() as session:
        create_product(
            session,
            ProductCreate(
                name="Товар",
                slug="product",
                category_id=category.id,
                brand_id=brand.id,
                country_of_origin="JP",
                sku=SkuCreate(sku="MID-001", price="0", net_quantity="1", net_unit="PCS"),
            ),
        )
    with database.engine.connect() as connection:
        config.attributes["connection"] = connection
        command.downgrade(config, PREVIOUS)
        assert connection.scalar(text("SELECT version_num FROM alembic_version")) == PREVIOUS
        assert CATALOG_TABLES.isdisjoint(inspect(connection).get_table_names())
        assert [connection.execute(select(table)).all() for table in auth_tables] == before
        connection.rollback()
        command.upgrade(config, HEAD)
        assert [connection.execute(select(table)).all() for table in auth_tables] == before
        connection.rollback()
        command.check(config)


def test_catalog_foreign_keys_numeric_columns_and_lookup_indexes(
    migrated_database: Database,
) -> None:
    inspector = inspect(migrated_database.engine)
    for table, column in (
        ("categories", "parent_id"),
        ("products", "category_id"),
        ("products", "brand_id"),
        ("product_images", "product_id"),
    ):
        assert any(index["column_names"] == [column] for index in inspector.get_indexes(table))
    assert inspector.get_pk_constraint("inventory")["constrained_columns"] == ["sku_id"]
    assert inspector.get_foreign_keys("inventory")[0]["options"]["ondelete"] == "RESTRICT"
    columns = {column["name"]: column for column in inspector.get_columns("skus")}
    for name, precision, scale in (("price", 12, 2), ("net_quantity", 11, 3)):
        numeric_type = columns[name]["type"]
        assert isinstance(numeric_type, Numeric)
        assert numeric_type.precision == precision
        assert numeric_type.scale == scale
    assert "available" not in {column["name"] for column in inspector.get_columns("inventory")}
