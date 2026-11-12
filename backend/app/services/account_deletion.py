"""Remove account credentials and private state while preserving store records."""

from datetime import UTC, datetime
from uuid import uuid4

from sqlalchemy import delete, or_, select, text
from sqlalchemy.orm import Session

from app.core.errors import ApiError
from app.core.passwords import hash_password, verify_password
from app.core.session_tokens import generate_session_token
from app.models import Cart, EmailAction, ProductReview, UserRole, UserSession
from app.services.admin_users import protect_last_admin
from app.services.auth import current_user
from app.services.email_actions import lock_email


def delete_account(session: Session, token: str | None, *, password: str) -> None:
    identity = current_user(session, token)
    email = identity.email
    # Mail actions lock email before the account. Administration uses this gate before rows.
    action_emails = session.scalars(
        select(EmailAction.email).where(EmailAction.user_id == identity.id)
    )
    for address in sorted({email, *action_emails}):
        lock_email(session, address)
    session.execute(text("SELECT pg_advisory_xact_lock(91703, 2)"))
    user = current_user(session, token, lock=True)
    if user.email != email:
        raise ApiError(409, "ACCOUNT_CHANGED", "Данные аккаунта изменились. Обновите страницу.")
    if not verify_password(password, user.password_hash):
        raise ApiError(400, "INVALID_PASSWORD", "Текущий пароль указан неверно.")
    protect_last_admin(session, user)

    try:
        # The author lock prevents new reviews. Match product deletion's ascending
        # review-ID order, without acquiring product locks after review locks.
        session.scalars(
            select(ProductReview.id)
            .where(ProductReview.user_id == user.id)
            .order_by(ProductReview.id)
            .with_for_update()
        ).all()
        session.execute(delete(ProductReview).where(ProductReview.user_id == user.id))
        session.execute(delete(UserSession).where(UserSession.user_id == user.id))
        session.execute(delete(Cart).where(Cart.user_id == user.id))
        session.execute(
            delete(EmailAction).where(
                or_(EmailAction.user_id == user.id, EmailAction.email == email)
            )
        )
        # Historical foreign keys keep this inaccessible identity, never the reusable email.
        user.name = "Удалённый пользователь"
        user.email = f"deleted-{uuid4().hex}@account.invalid"
        user.password_hash = hash_password(generate_session_token())
        user.role = UserRole.CUSTOMER
        user.is_blocked = True
        user.deleted_at = datetime.now(UTC)
        session.commit()
    except Exception:
        session.rollback()
        raise
