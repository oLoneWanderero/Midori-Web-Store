"""Run migrations using application settings and the complete model registry."""

from alembic import context
from sqlalchemy import Connection

from app.core.config import get_settings
from app.db.session import create_database_engine
from app.models import Base


def migrate_connection(connection: Connection) -> None:
    context.configure(connection=connection, target_metadata=Base.metadata, compare_type=True)
    with context.begin_transaction():
        context.run_migrations()


def run_migrations() -> None:
    if context.is_offline_mode():
        context.configure(
            url=get_settings().database_url.get_secret_value(),
            target_metadata=Base.metadata,
            literal_binds=True,
            dialect_opts={"paramstyle": "named"},
            compare_type=True,
        )
        with context.begin_transaction():
            context.run_migrations()
        return

    connection = context.config.attributes.get("connection")
    if connection is not None:
        if not isinstance(connection, Connection):
            raise TypeError("Alembic connection must be a synchronous SQLAlchemy Connection")
        migrate_connection(connection)
        return

    engine = create_database_engine(get_settings())
    try:
        with engine.connect() as connection:
            migrate_connection(connection)
    finally:
        engine.dispose()


run_migrations()
