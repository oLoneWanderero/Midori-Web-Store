"""Create the first administrator without promoting an existing account."""

from sqlalchemy import select, text
from sqlalchemy.orm import Session

from app.core.errors import ApiError
from app.core.passwords import hash_password
from app.models import User, UserRole
from app.schemas.auth import RegisterRequest


def create_first_admin(session: Session, *, name: str, email: str, password: str) -> User:
    try:
        account = RegisterRequest(name=name, email=email, password=password)
        # Argon2 is deliberately outside the short transaction that serializes bootstrapping.
        password_hash = hash_password(account.password.get_secret_value())
        session.execute(text("LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE"))
        if session.scalar(select(User.id).where(User.role == UserRole.ADMIN).limit(1)) is not None:
            raise ApiError(409, "ADMIN_ALREADY_EXISTS", "Администратор уже существует.")
        if session.scalar(select(User.id).where(User.email == account.email)) is not None:
            raise ApiError(409, "EMAIL_ALREADY_USED", "Почта уже используется другим аккаунтом.")

        user = User(
            name=account.name,
            email=account.email,
            password_hash=password_hash,
            role=UserRole.ADMIN,
            is_blocked=False,
        )
        session.add(user)
        session.commit()
        return user
    except Exception:
        session.rollback()
        raise
