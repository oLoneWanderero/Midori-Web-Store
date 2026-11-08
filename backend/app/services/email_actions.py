"""Create accounts only after mailbox confirmation and consume recovery tokens atomically."""

import hashlib
from datetime import datetime, timedelta
from email.message import EmailMessage

from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.errors import ApiError
from app.core.passwords import hash_password
from app.core.session_tokens import generate_session_token, hash_session_token
from app.models import EmailAction, EmailActionPurpose, User, UserSession


def lock_email(session: Session, email: str) -> None:
    key = int.from_bytes(hashlib.sha256(f"email-action:{email}".encode()).digest()[:8], signed=True)
    session.execute(select(func.pg_advisory_xact_lock(key)))


def clean_expired_actions(session: Session, now: datetime) -> None:
    expired = (
        select(EmailAction.id)
        .where(EmailAction.expires_at <= now)
        .order_by(EmailAction.id)
        .limit(100)
        .with_for_update(skip_locked=True)
    )
    session.execute(delete(EmailAction).where(EmailAction.id.in_(expired)))


def action_message(settings: Settings, action: EmailAction, token: str) -> EmailMessage:
    registration = action.purpose is EmailActionPurpose.REGISTER
    path = "verify-email" if registration else "reset-password"
    link = f"{settings.public_site_url}/{path}#token={token}"
    lifetime = (
        f"{settings.email_verification_hours} ч."
        if registration
        else f"{settings.password_reset_minutes} мин."
    )
    message = EmailMessage()
    message["To"] = action.email
    message["Subject"] = (
        "Мидори — подтверждение регистрации" if registration else "Мидори — восстановление пароля"
    )
    message["Auto-Submitted"] = "auto-generated"
    message["X-Auto-Response-Suppress"] = "All"
    instruction = (
        "Подтвердите регистрацию в магазине «Мидори»"
        if registration
        else "Установите новый пароль для аккаунта «Мидори»"
    )
    message.set_content(
        f"{instruction}, открыв ссылку:\n\n{link}\n\n"
        f"Ссылка действует {lifetime} и может быть использована один раз.\n"
        "Если вы не отправляли этот запрос, проигнорируйте письмо.\n"
        "Никому не пересылайте эту ссылку.\n"
    )
    return message


def save_action(
    session: Session,
    settings: Settings,
    *,
    purpose: EmailActionPurpose,
    email: str,
    password_hash: str,
    name: str | None = None,
    user_id: int | None = None,
) -> EmailMessage:
    now = session.execute(select(func.clock_timestamp())).scalar_one()
    lifetime = (
        timedelta(hours=settings.email_verification_hours)
        if purpose is EmailActionPurpose.REGISTER
        else timedelta(minutes=settings.password_reset_minutes)
    )
    token = generate_session_token()
    values = dict(
        purpose=purpose,
        email=email,
        name=name,
        user_id=user_id,
        password_hash=password_hash,
        token_hash=hash_session_token(token),
        created_at=now,
        expires_at=now + lifetime,
    )
    action = session.scalars(
        insert(EmailAction)
        .values(**values)
        .on_conflict_do_update(constraint="uq_email_actions_purpose_email", set_=values)
        .returning(EmailAction),
        execution_options={"populate_existing": True},
    ).one()
    message = action_message(settings, action, token)
    clean_expired_actions(session, now)
    return message


def request_registration(
    session: Session, settings: Settings, *, name: str, email: str, password: str
) -> EmailMessage | None:
    password_hash = hash_password(password)
    lock_email(session, email)
    if session.scalar(select(User.id).where(User.email == email)) is not None:
        session.commit()
        return None
    message = save_action(
        session,
        settings,
        purpose=EmailActionPurpose.REGISTER,
        email=email,
        name=name,
        password_hash=password_hash,
    )
    session.commit()
    return message


def resend_registration(session: Session, settings: Settings, *, email: str) -> EmailMessage | None:
    lock_email(session, email)
    action = session.scalar(
        select(EmailAction).where(
            EmailAction.email == email,
            EmailAction.purpose == EmailActionPurpose.REGISTER,
            EmailAction.expires_at > func.clock_timestamp(),
        )
    )
    if action is None or session.scalar(select(User.id).where(User.email == email)) is not None:
        session.commit()
        return None
    message = save_action(
        session,
        settings,
        purpose=EmailActionPurpose.REGISTER,
        email=email,
        name=action.name,
        password_hash=action.password_hash,
    )
    session.commit()
    return message


def request_password_reset(
    session: Session, settings: Settings, *, email: str
) -> EmailMessage | None:
    lock_email(session, email)
    user = session.scalar(select(User).where(User.email == email, User.is_blocked.is_(False)))
    if user is None:
        session.commit()
        return None
    message = save_action(
        session,
        settings,
        purpose=EmailActionPurpose.PASSWORD_RESET,
        email=email,
        user_id=user.id,
        password_hash=user.password_hash,
    )
    session.commit()
    return message


def invalid_link() -> ApiError:
    return ApiError(
        400,
        "INVALID_EMAIL_TOKEN",
        "Ссылка недействительна или срок её действия истёк. Запросите новое письмо.",
    )


def consume_action(session: Session, token: str, purpose: EmailActionPurpose) -> EmailAction:
    try:
        digest = hash_session_token(token)
    except ValueError:
        raise invalid_link() from None
    email = session.scalar(
        select(EmailAction.email).where(
            EmailAction.token_hash == digest, EmailAction.purpose == purpose
        )
    )
    if email is None:
        raise invalid_link()
    lock_email(session, email)
    action = session.scalar(
        select(EmailAction)
        .where(
            EmailAction.token_hash == digest,
            EmailAction.purpose == purpose,
            EmailAction.expires_at > func.clock_timestamp(),
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if action is None:
        raise invalid_link()
    return action


def verify_registration(session: Session, token: str) -> None:
    action = consume_action(session, token, EmailActionPurpose.REGISTER)
    session.execute(
        insert(User)
        .values(name=action.name, email=action.email, password_hash=action.password_hash)
        .on_conflict_do_nothing(index_elements=[User.email])
    )
    session.execute(
        delete(EmailAction).where(
            EmailAction.email == action.email, EmailAction.purpose == EmailActionPurpose.REGISTER
        )
    )
    session.commit()


def reset_password(session: Session, *, token: str, password: str) -> None:
    password_hash = hash_password(password)
    action = consume_action(session, token, EmailActionPurpose.PASSWORD_RESET)
    user = session.scalar(
        select(User)
        .where(User.id == action.user_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if (
        user is None
        or user.is_blocked
        or user.email != action.email
        or user.password_hash != action.password_hash
    ):
        raise invalid_link()
    user.password_hash = password_hash
    session.execute(delete(UserSession).where(UserSession.user_id == user.id))
    session.execute(delete(EmailAction).where(EmailAction.email == action.email))
    session.commit()
