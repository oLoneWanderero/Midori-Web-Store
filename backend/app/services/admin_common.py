"""Administration authorization rechecked after acquiring transaction locks."""

from sqlalchemy.orm import Session

from app.core.errors import ApiError
from app.models import User, UserRole
from app.services.auth import current_user


def lock_admin(session: Session, token: str | None) -> User:
    actor = current_user(session, token, lock=True)
    if actor.role is not UserRole.ADMIN:
        raise ApiError(403, "FORBIDDEN", "Недостаточно прав для выполнения операции.")
    return actor
