"""Change account availability and revoke sessions under the account lock."""

from sqlalchemy import delete, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.core.errors import ApiError
from app.models import User, UserSession


def set_user_blocked(session: Session, user_id: int, *, is_blocked: bool) -> User:
    """Block or unblock an account; callers must separately authorize the administrator.

    Login and authenticated writes acquire the same row lock. A completed block
    therefore leaves no sessions, even when another request was already signing in.
    Unblocking never restores revoked tokens or revokes a later, legitimate login.
    """
    user = session.scalar(
        select(User)
        .where(User.id == user_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if user is None or user.deleted_at is not None:
        raise ApiError(404, "NOT_FOUND", "Запрашиваемый ресурс не найден.")

    try:
        user.is_blocked = is_blocked
        if is_blocked:
            session.execute(delete(UserSession).where(UserSession.user_id == user.id))
        session.commit()
    except SQLAlchemyError:
        session.rollback()
        raise
    return user
