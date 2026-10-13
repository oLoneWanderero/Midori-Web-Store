"""Order storage constraints, historical snapshots and reversible empty migrations."""

from datetime import UTC, datetime, timedelta
from decimal import Decimal
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import inspect, select, text, update
from sqlalchemy.exc import DBAPIError, IntegrityError

from app.db.session import Database
from app.models import (
    Base,
    Order,
    OrderActorType,
    OrderItem,
    OrderStatus,
    OrderStatusHistory,
    Sku,
)
from app.services.catalog_seed import seed_catalog

pytestmark = pytest.mark.postgres
HEAD = "0008_order_lookup_limits"
TABLES = {"orders", "order_items", "order_status_history"}


@pytest.fixture
def sku(migrated_database: Database) -> Sku:
    with migrated_database.sessions() as session:
        seed_catalog(session, product_count=3)
        value = session.scalar(select(Sku).order_by(Sku.id).offset(1).limit(1))
        assert value is not None
        return value


def order_values() -> dict[str, object]:
    now = datetime.now(UTC)
    return dict(
        client_request_id=uuid4(),
        request_hash="a" * 64,
        guest_token_hash="b" * 64,
        customer_name="Анна",
        phone="+79141234567",
        total_quantity=2,
        total=Decimal("10.00"),
        created_at=now,
        reserved_until=now + timedelta(hours=24),
    )


def test_order_migration_preserves_catalog_and_empty_upgrade_downgrade(database: Database) -> None:
    config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    with database.engine.connect() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, "0006_carts")
    with database.sessions() as session:
        seed_catalog(session, product_count=3)
    with database.engine.connect() as connection:
        existing = set(inspect(connection).get_table_names())
        old_tables = [table for table in Base.metadata.sorted_tables if table.name in existing]
        before = [
            connection.execute(select(table).order_by(*table.primary_key)).all()
            for table in old_tables
        ]
        connection.rollback()
        config.attributes["connection"] = connection
        command.upgrade(config, HEAD)
        assert set(inspect(connection).get_table_names()) >= TABLES
        assert [
            connection.execute(select(table).order_by(*table.primary_key)).all()
            for table in old_tables
        ] == before
        connection.rollback()
        command.check(config)
        command.downgrade(config, "0006_carts")
        assert TABLES.isdisjoint(inspect(connection).get_table_names())
        connection.rollback()
        command.upgrade(config, HEAD)
        command.check(config)


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("guest_token_hash", None),
        ("guest_token_hash", "plain-token"),
        ("request_hash", "invalid"),
        ("client_request_id", UUID(int=0)),
        ("public_id", UUID(int=0)),
        ("customer_name", " "),
        ("phone", "123"),
        ("email", " UPPER@example.com "),
        ("comment", " "),
        ("payment_method", "CARD"),
        ("fulfillment_method", "DELIVERY"),
        ("currency", "USD"),
        ("total_quantity", 0),
        ("total", Decimal("-0.01")),
        ("total", Decimal("NaN")),
        ("reserved_until", None),
        ("reserved_until", datetime(2000, 1, 1, tzinfo=UTC)),
    ],
)
def test_order_rejects_invalid_owner_identity_contacts_and_amounts(
    migrated_database: Database,
    field: str,
    value: object,
) -> None:
    values = {**order_values(), field: value}
    with pytest.raises(IntegrityError), migrated_database.sessions.begin() as session:
        session.add(Order(**values))


def test_request_key_is_globally_unique_and_public_id_is_independent(
    migrated_database: Database,
) -> None:
    values = order_values()
    with migrated_database.sessions.begin() as session:
        order = Order(**values)
        session.add(order)
    assert order.public_id.version == 4 and order.public_id != order.client_request_id
    with pytest.raises(IntegrityError), migrated_database.sessions.begin() as session:
        session.add(Order(**{**values, "guest_token_hash": "c" * 64}))


def test_items_history_and_sku_references_are_preserved_and_snapshots_are_independent(
    migrated_database: Database,
    sku: Sku,
) -> None:
    with migrated_database.sessions.begin() as session:
        order = Order(**order_values())
        order.items = [
            OrderItem(
                sku_id=sku.id,
                position=0,
                name="Снимок",
                article="OLD-001",
                product_slug="old-product",
                quantity=2,
                unit_price=Decimal("5.00"),
                line_total=Decimal("10.00"),
            )
        ]
        order.history = [
            OrderStatusHistory(status=OrderStatus.NEW, actor_type=OrderActorType.CUSTOMER)
        ]
        session.add(order)
    with migrated_database.sessions.begin() as session:
        session.execute(
            update(Sku).where(Sku.id == sku.id).values(price=Decimal("9.00"), sku="NEW-001")
        )
    with migrated_database.sessions() as session:
        item = session.scalar(select(OrderItem))
        assert item is not None and item.article == "OLD-001" and item.unit_price == Decimal("5.00")
        history = session.scalar(select(OrderStatusHistory))
        assert (
            history is not None
            and history.from_status is None
            and history.status is OrderStatus.NEW
        )
    for table, key in (("skus", sku.id), ("orders", order.id)):
        with pytest.raises(IntegrityError), migrated_database.engine.begin() as connection:
            connection.execute(text(f"DELETE FROM {table} WHERE id = :id"), {"id": key})
    config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    with migrated_database.engine.connect() as connection:
        config.attributes["connection"] = connection
        with pytest.raises(DBAPIError):
            command.downgrade(config, "0006_carts")
        connection.rollback()
        assert connection.scalar(select(Order.id)) == order.id


@pytest.mark.parametrize(
    "status", [OrderStatus.ASSEMBLING, OrderStatus.COMPLETED, OrderStatus.EXPIRED]
)
def test_history_cannot_start_with_a_later_status(
    migrated_database: Database, status: OrderStatus
) -> None:
    with pytest.raises(IntegrityError), migrated_database.sessions.begin() as session:
        order = Order(**order_values())
        order.history = [OrderStatusHistory(status=status, actor_type=OrderActorType.SYSTEM)]
        session.add(order)
