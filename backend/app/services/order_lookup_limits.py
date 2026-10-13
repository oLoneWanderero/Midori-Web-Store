"""A shared quota for all public order lookups from one network peer."""

import hmac
from datetime import timedelta
from math import ceil

from sqlalchemy import case, delete, func, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.errors import ApiError
from app.models import OrderLookupRateLimit as Quota
from app.services.login_limits import normalize_client_ip


def consume_lookup(session: Session, settings: Settings, client_ip: str) -> None:
    key = hmac.new(
        settings.csrf_secret_key.get_secret_value().encode(),
        ("order-lookup:ip:" + normalize_client_ip(client_ip)).encode(),
        "sha256",
    ).hexdigest()
    now = session.execute(select(func.clock_timestamp())).scalar_one()
    expired = Quota.expires_at <= now
    accepted = session.scalar(
        insert(Quota)
        .values(
            key_hash=key,
            attempts=1,
            expires_at=now + timedelta(seconds=settings.order_lookup_window_seconds),
        )
        .on_conflict_do_update(
            index_elements=[Quota.key_hash],
            set_={
                "attempts": case((expired, 1), else_=Quota.attempts + 1),
                "expires_at": case(
                    (expired, now + timedelta(seconds=settings.order_lookup_window_seconds)),
                    else_=Quota.expires_at,
                ),
            },
            where=or_(expired, Quota.attempts < settings.order_lookup_limit),
        )
        .returning(Quota.key_hash)
    )
    retry_at = (
        None
        if accepted is not None
        else session.scalar(select(Quota.expires_at).where(Quota.key_hash == key))
    )
    old_keys = (
        select(Quota.key_hash)
        .where(Quota.expires_at <= now, Quota.key_hash != key)
        .order_by(Quota.key_hash)
        .limit(100)
        .with_for_update(skip_locked=True)
    )
    session.execute(delete(Quota).where(Quota.key_hash.in_(old_keys)))
    if retry_at is not None:
        now = session.execute(select(func.clock_timestamp())).scalar_one()
    # Commit before parsing or looking up the ID: missing orders consume the same quota.
    session.commit()
    if retry_at is not None:
        raise ApiError(
            429,
            "RATE_LIMITED",
            "Слишком много запросов. Попробуйте позже.",
            headers={"Retry-After": str(max(1, ceil((retry_at - now).total_seconds())))},
        )
