"""Ledger migration, sale uniqueness, direction and historical references."""

from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from order_helpers import create_account, saved_order
from sqlalchemy import inspect, select, text
from sqlalchemy.exc import DBAPIError, IntegrityError

from app.core.passwords import hash_password
from app.db.session import Database
from app.models import Base, Sku, StockMovement, StockMovementType
from app.services.catalog_seed import seed_catalog

pytestmark = pytest.mark.postgres


def test_ledger_upgrade_and_empty_downgrade_preserve_stored_data(database: Database) -> None:
    config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    with database.engine.connect() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, "0008_order_lookup_limits")
    with database.sessions() as session:
        seed_catalog(session, product_count=3)
    with database.engine.connect() as connection:
        existing = set(inspect(connection).get_table_names())
        tables = [table for table in Base.metadata.sorted_tables if table.name in existing]
        before = [
            connection.execute(select(table).order_by(*table.primary_key)).all() for table in tables
        ]
        connection.rollback()
        config.attributes["connection"] = connection
        command.upgrade(config, "head")
        assert "stock_movements" in inspect(connection).get_table_names()
        assert [
            connection.execute(select(table).order_by(*table.primary_key)).all() for table in tables
        ] == before
        connection.rollback()
        command.check(config)
        command.downgrade(config, "0008_order_lookup_limits")
        assert "stock_movements" not in inspect(connection).get_table_names()
        connection.rollback()
        command.upgrade(config, "head")
        command.check(config)


def test_a_sale_cannot_be_duplicated_deleted_through_its_references_or_lost_in_downgrade(
    migrated_database: Database,
) -> None:
    account = create_account(migrated_database, hash_password("test-password-123"))
    with migrated_database.sessions() as session:
        seed_catalog(session, product_count=3)
        sku = session.scalar(select(Sku).order_by(Sku.id).offset(1).limit(1))
        assert sku is not None
    order = saved_order(migrated_database, account.user.id, [sku])
    values = dict(
        sku_id=sku.id,
        movement_type=StockMovementType.SALE,
        quantity=-2,
        actor_user_id=account.user.id,
        actor_name="Сотрудник",
        order_id=order.id,
        reason="Выдача",
    )
    with migrated_database.sessions.begin() as session:
        session.add(StockMovement(**values))
    with pytest.raises(IntegrityError), migrated_database.sessions.begin() as session:
        session.add(StockMovement(**values))
    for table, key in (("orders", order.id), ("users", account.user.id), ("skus", sku.id)):
        with pytest.raises(IntegrityError), migrated_database.engine.begin() as connection:
            connection.execute(text(f"DELETE FROM {table} WHERE id = :id"), {"id": key})
    config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    with migrated_database.engine.connect() as connection:
        config.attributes["connection"] = connection
        with pytest.raises(DBAPIError):
            command.downgrade(config, "0008_order_lookup_limits")
        connection.rollback()
        assert connection.scalar(select(StockMovement.quantity)) == -2
    another = saved_order(migrated_database, account.user.id, [sku])
    for changes in (
        {"quantity": 2},
        {"quantity": 0},
        {"order_id": None},
        {"movement_type": StockMovementType.RECEIPT},
        {"reason": " "},
    ):
        with pytest.raises(IntegrityError), migrated_database.sessions.begin() as session:
            session.add(StockMovement(**{**values, "order_id": another.id, **changes}))
