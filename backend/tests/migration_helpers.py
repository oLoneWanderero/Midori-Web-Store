"""Read historical schemas independently of today's ORM columns."""

from sqlalchemy import Connection, MetaData, Table
from sqlalchemy.orm import Session


def historical_tables(connection: Connection) -> list[Table]:
    metadata = MetaData()
    metadata.reflect(bind=connection)
    return [table for table in metadata.sorted_tables if table.name != "alembic_version"]


def insert_historical_user(session: Session, **values: object) -> int:
    table = Table("users", MetaData(), autoload_with=session.connection())
    user_id = session.scalar(table.insert().values(**values).returning(table.c.id))
    assert isinstance(user_id, int)
    return user_id
