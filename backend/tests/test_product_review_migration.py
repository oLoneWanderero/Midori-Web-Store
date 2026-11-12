"""The review migration is reversible and preserves all pre-existing store data."""

from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from migration_helpers import historical_tables
from sqlalchemy import inspect, select, text

from app.core.passwords import hash_password
from app.db.session import Database
from app.models import Product, ProductReview, User
from app.services.catalog_seed import seed_catalog

pytestmark = pytest.mark.postgres
PREVIOUS = "0011_account_deletion"
REVISION = "0012_product_reviews"


def test_review_upgrade_populated_downgrade_and_reupgrade_preserve_existing_data(
    database: Database,
) -> None:
    config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    with database.engine.connect() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, PREVIOUS)
    with database.sessions() as session:
        seed_catalog(session, product_count=3)
    with database.sessions.begin() as session:
        author = User(
            name="Автор",
            email="author@example.test",
            password_hash=hash_password("review-test-password"),
        )
        session.add(author)
        product_id = session.scalar(select(Product.id).order_by(Product.id).limit(1))
        assert product_id is not None
    with database.engine.connect() as connection:
        original_tables = historical_tables(connection)
        before = [
            connection.execute(select(table).order_by(*table.primary_key)).all()
            for table in original_tables
        ]
        connection.rollback()
        config.attributes["connection"] = connection
        command.upgrade(config, REVISION)
        assert connection.scalar(text("SELECT version_num FROM alembic_version")) == REVISION
        assert "product_reviews" in inspect(connection).get_table_names()
        assert [
            connection.execute(select(table).order_by(*table.primary_key)).all()
            for table in original_tables
        ] == before
        connection.rollback()
        command.check(config)

    with database.sessions.begin() as session:
        session.add(ProductReview(product_id=product_id, user_id=author.id, rating=5))
    with database.engine.connect() as connection:
        config.attributes["connection"] = connection
        command.downgrade(config, PREVIOUS)
        assert connection.scalar(text("SELECT version_num FROM alembic_version")) == PREVIOUS
        assert "product_reviews" not in inspect(connection).get_table_names()
        assert [
            connection.execute(select(table).order_by(*table.primary_key)).all()
            for table in original_tables
        ] == before
        connection.rollback()
        command.upgrade(config, REVISION)
        assert connection.scalar(select(ProductReview.id)) is None
        assert [
            connection.execute(select(table).order_by(*table.primary_key)).all()
            for table in original_tables
        ] == before
        connection.rollback()
        command.check(config)
