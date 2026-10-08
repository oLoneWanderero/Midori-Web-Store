"""Update the current account atomically, preserving credentials and sessions."""

from psycopg.errors import UniqueViolation
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.errors import ApiError
from app.models import User
from app.services.auth import current_user


def update_profile(
    session: Session, token: str | None, *, name: str | None, email: str | None
) -> User:
    # Serialize with login/logout-all and recheck the session after obtaining the lock.
    user = current_user(session, token, lock=True)
    if name is not None:
        user.name = name
    if email is not None:
        user.email = email
    try:
        session.commit()
    except IntegrityError as error:
        session.rollback()
        # The database also arbitrates simultaneous claims of the same email.
        if isinstance(error.orig, UniqueViolation) and error.orig.diag.constraint_name == (
            "uq_users_email"
        ):
            raise ApiError(
                409,
                "EMAIL_ALREADY_USED",
                "Не удалось сохранить электронную почту.",
                details={"fields": {"email": "ALREADY_REGISTERED"}},
            ) from None
        raise
    return user
