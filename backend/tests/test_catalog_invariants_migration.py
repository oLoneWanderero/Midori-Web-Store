"""Constraint migrations preserve data and reject invalid legacy catalog rows."""

from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import inspect, select, text, update
from sqlalchemy.exc import IntegrityError

from app.core.passwords import hash_password
from app.db.session import Database
from app.models import Base, Brand, Category, ProductImage, User
from app.schemas.catalog import ProductCreate, SkuCreate
from app.services.catalog import create_product

pytestmark = pytest.mark.postgres
HEAD = "0005_catalog_invariants"
PREVIOUS = "0004_catalog_inventory"
PRIMARY_INDEX = "uq_product_images_primary_per_product"


def migrate(database: Database, revision: str, *, downgrade: bool = False) -> None:
    config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    with database.engine.connect() as connection:
        config.attributes["connection"] = connection
        if downgrade:
            command.downgrade(config, revision)
        else:
            command.upgrade(config, revision)


def snapshot(database: Database) -> list[list[tuple[object, ...]]]:
    with database.engine.connect() as connection:
        existing = set(inspect(connection).get_table_names())
        return [
            [tuple(row) for row in connection.execute(select(table).order_by(*table.primary_key))]
            for table in Base.metadata.sorted_tables
            if table.name in existing
        ]


def assert_revision(database: Database, revision: str, *, constrained: bool) -> None:
    with database.engine.connect() as connection:
        assert connection.scalar(text("SELECT version_num FROM alembic_version")) == revision
        assert (
            bool(connection.scalar(text("SELECT to_regprocedure('check_category_acyclic()')")))
            is constrained
        )
        assert (
            bool(
                connection.scalar(
                    text(
                        "SELECT 1 FROM pg_trigger WHERE tgrelid = 'categories'::regclass "
                        "AND tgname = 'categories_acyclic' AND NOT tgisinternal"
                    )
                )
            )
            is constrained
        )
        indexes = inspect(connection).get_indexes("product_images")
        assert any(index["name"] == PRIMARY_INDEX for index in indexes) is constrained


@pytest.fixture
def legacy_catalog(database: Database) -> tuple[int, int, int]:
    migrate(database, PREVIOUS)
    with database.sessions.begin() as session:
        root = Category(slug="care", name="Уход")
        child = Category(slug="face", name="Лицо", parent=root)
        brand = Brand(slug="midori", name="Мидори")
        session.add_all(
            [
                root,
                child,
                brand,
                User(
                    name="Анна", email="anna@example.com", password_hash=hash_password("test-pass")
                ),
            ]
        )
    with database.sessions() as session:
        product = create_product(
            session,
            ProductCreate(
                name="Товар",
                slug="product",
                category_id=child.id,
                brand_id=brand.id,
                country_of_origin="JP",
                sku=SkuCreate(sku="MID-001", price="100.25", net_quantity="1", net_unit="PCS"),
            ),
        )
    with database.sessions.begin() as session:
        session.add(ProductImage(product_id=product.id, url="/one.webp", is_primary=True))
    return root.id, child.id, product.id


def test_invariants_upgrade_downgrade_and_upgrade_preserve_all_existing_rows(
    database: Database, legacy_catalog: tuple[int, int, int]
) -> None:
    before = snapshot(database)
    migrate(database, HEAD)
    assert_revision(database, HEAD, constrained=True)
    assert snapshot(database) == before
    migrate(database, PREVIOUS, downgrade=True)
    assert_revision(database, PREVIOUS, constrained=False)
    assert snapshot(database) == before
    migrate(database, HEAD)
    assert_revision(database, HEAD, constrained=True)
    assert snapshot(database) == before
    config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    with database.engine.connect() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, "head")
        command.check(config)
        primary_index = next(
            index
            for index in inspect(connection).get_indexes("product_images")
            if index["name"] == PRIMARY_INDEX
        )
        assert primary_index["unique"]
        assert primary_index["column_names"] == ["product_id"]
        assert primary_index["dialect_options"]["postgresql_where"] == "is_primary"


def test_upgrade_rejects_legacy_cycle_without_modifying_data(
    database: Database, legacy_catalog: tuple[int, int, int]
) -> None:
    root_id, child_id, _ = legacy_catalog
    with database.engine.begin() as connection:
        connection.execute(
            update(Category).where(Category.id == root_id).values(parent_id=child_id)
        )
    before = snapshot(database)
    with pytest.raises(IntegrityError):
        migrate(database, HEAD)
    assert_revision(database, PREVIOUS, constrained=False)
    assert snapshot(database) == before
    with database.engine.begin() as connection:
        connection.execute(update(Category).where(Category.id == root_id).values(parent_id=None))
    migrate(database, HEAD)
    assert_revision(database, HEAD, constrained=True)


def test_upgrade_rejects_duplicate_primary_images_and_rolls_back_trigger_creation(
    database: Database, legacy_catalog: tuple[int, int, int]
) -> None:
    _, _, product_id = legacy_catalog
    with database.sessions.begin() as session:
        duplicate = ProductImage(product_id=product_id, url="/two.webp", is_primary=True)
        session.add(duplicate)
    before = snapshot(database)
    with pytest.raises(IntegrityError):
        migrate(database, HEAD)
    assert_revision(database, PREVIOUS, constrained=False)
    assert snapshot(database) == before
    with database.engine.begin() as connection:
        connection.execute(
            update(ProductImage).where(ProductImage.id == duplicate.id).values(is_primary=False)
        )
    migrate(database, HEAD)
    assert_revision(database, HEAD, constrained=True)
