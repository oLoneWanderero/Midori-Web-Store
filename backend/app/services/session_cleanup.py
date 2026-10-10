"""Remove expired browser sessions in short, independently committed batches."""

from datetime import datetime

from sqlalchemy import DateTime, delete, func, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.models import UserSession

DEFAULT_BATCH_SIZE = 1000
MAX_BATCH_SIZE = 10_000


def _database_time(session: Session) -> datetime:
    return session.execute(select(func.clock_timestamp(type_=DateTime(timezone=True)))).scalar_one()


def cleanup_expired_sessions(session: Session, *, batch_size: int = DEFAULT_BATCH_SIZE) -> int:
    """Use a fresh session; each completed batch stays committed if a later batch fails.

    The cutoff is fixed at the start. Rows locked by another transaction are skipped
    and can be removed on the next run, without delaying an active login or logout.
    """
    if type(batch_size) is not int or not 1 <= batch_size <= MAX_BATCH_SIZE:
        raise ValueError(f"batch_size must be an integer between 1 and {MAX_BATCH_SIZE}")

    removed = 0
    try:
        cutoff = _database_time(session)
        while True:
            expired_ids = (
                select(UserSession.id)
                .where(UserSession.expires_at <= cutoff)
                .order_by(UserSession.expires_at, UserSession.id)
                .limit(batch_size)
                .with_for_update(skip_locked=True)
            )
            batch = session.scalars(
                delete(UserSession)
                .where(UserSession.id.in_(expired_ids))
                .returning(UserSession.id)
                .execution_options(synchronize_session=False)
            ).all()
            session.commit()
            removed += len(batch)
            if not batch:
                return removed
    except SQLAlchemyError:
        session.rollback()
        raise
