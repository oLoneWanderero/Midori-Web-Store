"""Anonymous lookup quotas persist across requests and cannot race past the limit."""

from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from threading import Barrier

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select, update

from app.core.config import Settings
from app.core.errors import ApiError
from app.db.session import Database
from app.main import create_app
from app.models import OrderLookupRateLimit
from app.services.order_lookup_limits import consume_lookup

pytestmark = pytest.mark.postgres


def test_quota_normalizes_ip_and_resets_after_expiry(migrated_database: Database) -> None:
    settings = Settings(order_lookup_limit=1)
    with migrated_database.sessions() as session:
        consume_lookup(session, settings, "127.0.0.1")
        with pytest.raises(ApiError) as limited:
            consume_lookup(session, settings, "::ffff:127.0.0.1")
        assert limited.value.status_code == 429 and limited.value.headers is not None
        assert 1 <= int(limited.value.headers["Retry-After"]) <= 60
        quota = session.scalar(select(OrderLookupRateLimit))
        assert quota is not None and quota.attempts == 1 and len(quota.key_hash) == 64
        assert "127.0.0.1" not in quota.key_hash
        session.execute(
            update(OrderLookupRateLimit).values(expires_at=datetime.now(UTC) - timedelta(seconds=1))
        )
        session.commit()
        consume_lookup(session, settings, "127.0.0.1")
        assert session.scalar(select(OrderLookupRateLimit.attempts)) == 1
        consume_lookup(session, settings, "127.0.0.2")
        assert session.scalar(select(func.count()).select_from(OrderLookupRateLimit)) == 2


def test_concurrent_requests_share_one_postgres_quota(migrated_database: Database) -> None:
    start = Barrier(8)

    def lookup() -> bool:
        with migrated_database.sessions() as session:
            start.wait(timeout=10)
            try:
                consume_lookup(session, Settings(order_lookup_limit=2), "127.0.0.1")
                return True
            except ApiError as error:
                assert error.code == "RATE_LIMITED"
                return False

    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(lambda _: lookup(), range(8)))
    assert sum(results) == 2
    with migrated_database.sessions() as session:
        assert session.scalar(select(OrderLookupRateLimit.attempts)) == 2


def test_unknown_ids_and_spoofed_forwarding_headers_consume_the_same_quota(
    migrated_database: Database,
) -> None:
    settings = Settings(
        database_url=migrated_database.engine.url.render_as_string(hide_password=False),
        order_lookup_limit=2,
    )
    with TestClient(create_app(settings)) as browser:
        for number, identifier in enumerate(
            ("invalid", "30000000-0000-4000-8000-000000000001", "another")
        ):
            response = browser.get(
                "/api/v1/orders/public/" + identifier,
                headers={"X-Forwarded-For": f"127.0.0.{number + 1}", "Origin": "http://testserver"},
            )
            assert response.status_code == (429 if number == 2 else 404)
            assert response.headers["Cache-Control"] == "no-store"
            assert response.headers["Referrer-Policy"] == "same-origin"
            assert response.headers["X-Robots-Tag"] == "noindex, nofollow"
            assert response.headers["X-Content-Type-Options"] == "nosniff"
        assert response.headers["Retry-After"].isdigit()
        assert "Retry-After" in response.headers["Access-Control-Expose-Headers"]


def test_cleanup_is_bounded_and_preserves_live_quotas(migrated_database: Database) -> None:
    with migrated_database.sessions.begin() as session:
        session.add_all(
            [
                OrderLookupRateLimit(
                    key_hash=f"{i:064x}",
                    attempts=1,
                    expires_at=datetime.now(UTC) - timedelta(minutes=1),
                )
                for i in range(105)
            ]
        )
        session.add(
            OrderLookupRateLimit(
                key_hash="f" * 64, attempts=1, expires_at=datetime.now(UTC) + timedelta(minutes=1)
            )
        )
    with migrated_database.sessions() as session:
        consume_lookup(session, Settings(), "127.0.0.1")
        assert session.scalar(select(func.count()).select_from(OrderLookupRateLimit)) == 7
        assert session.get(OrderLookupRateLimit, "f" * 64) is not None
