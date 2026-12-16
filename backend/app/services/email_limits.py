"""Share the existing PostgreSQL quota infrastructure across all email actions."""

from datetime import timedelta
from math import ceil

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.errors import ApiError
from app.services.login_limits import (
    cleanup_expired_limits,
    normalize_client_ip,
    quota_key,
    reserve_quota,
)


def consume_email_attempt(
    session: Session, settings: Settings, *, client_ip: str, email: str | None = None
) -> None:
    now = session.execute(select(func.clock_timestamp())).scalar_one()
    retry_at = reserve_quota(
        session,
        key=quota_key(settings, "email-ip", normalize_client_ip(client_ip)),
        limit=settings.email_ip_limit,
        now=now,
        expires_at=now + timedelta(seconds=settings.email_window_seconds),
    )
    if retry_at is None and email is not None:
        retry_at = reserve_quota(
            session,
            key=quota_key(settings, "email-cooldown", email),
            limit=1,
            now=now,
            expires_at=now + timedelta(seconds=settings.email_cooldown_seconds),
        )
    cleanup_expired_limits(session, now)
    if retry_at is not None:
        now = session.execute(select(func.clock_timestamp())).scalar_one()
    session.commit()
    if retry_at is not None:
        raise ApiError(
            429,
            "RATE_LIMITED",
            "Слишком много запросов. Подождите перед повторной попыткой.",
            headers={"Retry-After": str(max(1, ceil((retry_at - now).total_seconds())))},
        )
