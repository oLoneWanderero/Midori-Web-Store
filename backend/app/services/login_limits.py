"""Reserve short-lived PostgreSQL quotas before expensive password verification."""

import hmac
from datetime import datetime, timedelta
from ipaddress import IPv6Address, ip_address
from math import ceil

from sqlalchemy import case, delete, func, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.errors import ApiError
from app.models import LoginRateLimit

CLEANUP_BATCH_SIZE = 100


def normalize_client_ip(value: str) -> str:
    try:
        address = ip_address(value)
    except ValueError:
        # ASGI can omit a peer address; all unknown peers share a quota instead of bypassing it.
        return "unknown"
    if isinstance(address, IPv6Address) and address.ipv4_mapped is not None:
        return str(address.ipv4_mapped)
    return str(address)


def quota_key(settings: Settings, scope: str, value: str) -> str:
    return hmac.new(
        settings.csrf_secret_key.get_secret_value().encode(),
        f"login-rate-limit:{scope}:{value}".encode(),
        "sha256",
    ).hexdigest()


def reserve_quota(
    session: Session, *, key: str, limit: int, now: datetime, expires_at: datetime
) -> datetime | None:
    expired = LoginRateLimit.expires_at <= now
    result = session.scalar(
        insert(LoginRateLimit)
        .values(key_hash=key, attempts=1, expires_at=expires_at)
        .on_conflict_do_update(
            index_elements=[LoginRateLimit.key_hash],
            set_={
                "attempts": case((expired, 1), else_=LoginRateLimit.attempts + 1),
                "expires_at": case((expired, expires_at), else_=LoginRateLimit.expires_at),
            },
            where=or_(expired, LoginRateLimit.attempts < limit),
        )
        .returning(LoginRateLimit.expires_at)
    )
    if result is not None:
        return None
    # ON CONFLICT locks the exhausted row even when WHERE rejects its update.
    return session.execute(
        select(LoginRateLimit.expires_at).where(LoginRateLimit.key_hash == key)
    ).scalar_one()


def cleanup_expired_limits(session: Session, now: datetime) -> None:
    expired = (
        select(LoginRateLimit.key_hash)
        .where(LoginRateLimit.expires_at <= now)
        .order_by(LoginRateLimit.key_hash)
        .limit(CLEANUP_BATCH_SIZE)
        .with_for_update(skip_locked=True)
    )
    session.execute(delete(LoginRateLimit).where(LoginRateLimit.key_hash.in_(expired)))


def consume_login_attempt(
    session: Session, settings: Settings, *, email: str, client_ip: str
) -> None:
    """Commit quotas before auth runs, so a failed login cannot roll back its attempt.

    Call with a fresh request session and the canonical email from LoginRequest.
    Never hold account locks while reserving quotas or verifying a password.
    """
    now = session.execute(select(func.clock_timestamp())).scalar_one()
    expires_at = now + timedelta(seconds=settings.login_window_seconds)
    retry_at = reserve_quota(
        session,
        key=quota_key(settings, "ip", normalize_client_ip(client_ip)),
        limit=settings.login_ip_limit,
        now=now,
        expires_at=expires_at,
    )
    if retry_at is None:
        retry_at = reserve_quota(
            session,
            key=quota_key(settings, "account", email),
            limit=settings.login_account_limit,
            now=now,
            expires_at=expires_at,
        )
    cleanup_expired_limits(session, now)
    if retry_at is not None:
        # Row-lock waits must not inflate the delay reported to the browser.
        now = session.execute(select(func.clock_timestamp())).scalar_one()
    session.commit()
    if retry_at is not None:
        raise ApiError(
            429,
            "RATE_LIMITED",
            "Слишком много попыток входа. Попробуйте позже.",
            headers={"Retry-After": str(max(1, ceil((retry_at - now).total_seconds())))},
        )
