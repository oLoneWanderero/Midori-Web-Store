"""Create accounts and manage independently revocable database-backed sessions."""

from datetime import UTC, datetime, timedelta

from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.core.errors import ApiError
from app.core.passwords import hash_password, password_needs_rehash, verify_password
from app.core.session_tokens import generate_session_token, hash_session_token
from app.models import User, UserSession

# Unknown accounts still perform a real Argon2 verification. This is not an account credential.
_DUMMY_PASSWORD_HASH = hash_password(generate_session_token())


def invalid_credentials() -> ApiError:
    return ApiError(401, "INVALID_CREDENTIALS", "Неверная почта или пароль.")


def auth_required() -> ApiError:
    return ApiError(401, "AUTH_REQUIRED", "Необходимо войти в аккаунт.")


def token_digest(token: str | None) -> str | None:
    if token is None:
        return None
    try:
        return hash_session_token(token)
    except ValueError:
        return None


def register(session: Session, *, name: str, email: str, password: str) -> None:
    password_hash = hash_password(password)
    # The unique constraint resolves simultaneous registrations. A duplicate never changes data.
    session.execute(
        insert(User)
        .values(name=name, email=email, password_hash=password_hash)
        .on_conflict_do_nothing(index_elements=[User.email])
    )
    session.commit()


def login(
    session: Session, *, email: str, password: str, expire_hours: int, previous_token: str | None
) -> str:
    user = session.scalar(select(User).where(User.email == email))
    saved_hash = user.password_hash if user is not None else _DUMMY_PASSWORD_HASH
    valid_password = verify_password(password, saved_hash)
    if user is None or not valid_password:
        raise invalid_credentials()

    # All session creation and logout-all serialize on the account, not on individual devices.
    user = session.scalar(
        select(User)
        .where(User.id == user.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if (
        user is None
        or user.email != email
        or (user.password_hash != saved_hash and not verify_password(password, user.password_hash))
    ):
        raise invalid_credentials()
    if user.is_blocked:
        raise ApiError(403, "ACCOUNT_BLOCKED", "Доступ к аккаунту ограничен.")
    if password_needs_rehash(user.password_hash):
        user.password_hash = hash_password(password)
    previous_digest = token_digest(previous_token)
    if previous_digest is not None:
        session.execute(delete(UserSession).where(UserSession.token_hash == previous_digest))

    token = generate_session_token()
    now = datetime.now(UTC)
    session.add(
        UserSession(
            user_id=user.id,
            token_hash=hash_session_token(token),
            created_at=now,
            expires_at=now + timedelta(hours=expire_hours),
        )
    )
    session.commit()
    return token


def current_user(session: Session, token: str | None, *, lock: bool = False) -> User:
    digest = token_digest(token)
    if digest is None:
        raise auth_required()
    record = session.scalar(select(UserSession).where(UserSession.token_hash == digest))
    if record is None:
        raise auth_required()
    query = select(User).where(User.id == record.user_id)
    if lock:
        query = query.with_for_update()
    user = session.scalar(query.execution_options(populate_existing=True))
    if user is None:
        raise auth_required()
    if lock:
        # Re-read after waiting for another session operation; an earlier lookup can be stale.
        record = session.scalar(
            select(UserSession)
            .where(UserSession.token_hash == digest)
            .execution_options(populate_existing=True)
        )
        if record is None:
            raise auth_required()
    if record.expires_at <= datetime.now(UTC):
        raise ApiError(401, "SESSION_EXPIRED", "Срок сессии истёк. Войдите снова.")
    if user.is_blocked:
        raise ApiError(403, "ACCOUNT_BLOCKED", "Доступ к аккаунту ограничен.")
    return user


def logout(session: Session, token: str | None) -> None:
    digest = token_digest(token)
    if digest is not None:
        user_id = session.scalar(
            select(UserSession.user_id).where(UserSession.token_hash == digest)
        )
        if user_id is not None:
            session.scalar(select(User.id).where(User.id == user_id).with_for_update())
        session.execute(delete(UserSession).where(UserSession.token_hash == digest))
    session.commit()


def logout_all(session: Session, token: str | None) -> None:
    user = current_user(session, token, lock=True)
    session.execute(delete(UserSession).where(UserSession.user_id == user.id))
    session.commit()
