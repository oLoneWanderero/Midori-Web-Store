"""Check role and browser boundaries against every implemented private endpoint."""

from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from admin_helpers import input_category, state
from catalog_test_helpers import CatalogContext
from sqlalchemy import update

from app.models import User, UserRole, UserSession
from app.services import admin_users

pytestmark = pytest.mark.postgres


def admin_requests(ctx: CatalogContext) -> list[tuple[str, str, dict[str, Any] | None]]:
    category = f"/api/v1/admin/categories/{ctx.category.id}"
    user = f"/api/v1/admin/users/{ctx.actor.user.id}"
    return [
        ("GET", "/api/v1/admin/categories", None),
        ("POST", "/api/v1/admin/categories", input_category()),
        ("PUT", category, input_category()),
        ("POST", category + "/archive", None),
        ("POST", category + "/restore", None),
        ("GET", "/api/v1/admin/users", None),
        ("PATCH", user + "/role", {"role": "STAFF"}),
        ("POST", user + "/block", None),
        ("POST", user + "/unblock", None),
    ]


@pytest.mark.parametrize("role", [None, UserRole.CUSTOMER, UserRole.STAFF])
def test_every_admin_endpoint_rejects_insufficient_role(
    admin_catalog: CatalogContext, role: UserRole | None
) -> None:
    ctx = admin_catalog
    if role is None:
        ctx.client.cookies.delete("midori_session")
        assert ctx.client.get("/api/v1/auth/csrf").status_code == 204
    else:
        with ctx.database.sessions.begin() as session:
            session.execute(update(User).values(role=role))
    before = state(ctx)
    for method, path, body in admin_requests(ctx):
        response = ctx.client.request(method, path, json=body, headers=ctx.headers)
        assert response.status_code == (401 if role is None else 403), (path, response.text)
        assert response.json()["error"]["code"] == (
            "AUTH_REQUIRED" if role is None else "FORBIDDEN"
        )
        assert response.headers["cache-control"] == "no-store"
        assert "cookie" in response.headers["vary"].lower()
        assert state(ctx) == before


def test_customer_cannot_use_any_staff_or_admin_endpoint(admin_catalog: CatalogContext) -> None:
    ctx = admin_catalog
    schema = ctx.client.get("/openapi.json").json()
    with ctx.database.sessions.begin() as session:
        session.execute(update(User).values(role=UserRole.CUSTOMER))
    before = state(ctx)
    for path, operations in schema["paths"].items():
        if not path.startswith(("/api/v1/staff/", "/api/v1/admin/")):
            continue
        for segment in path.split("/"):
            if segment.startswith("{"):
                path = path.replace(segment, "1")
        for method in operations:
            response = ctx.client.request(
                method, path, json={} if method != "get" else None, headers=ctx.headers
            )
            assert response.status_code == 403, (method, path, response.text)
            assert response.json()["error"]["code"] == "FORBIDDEN"
    assert state(ctx) == before


def test_admin_mutations_require_csrf_and_reject_foreign_origin(
    admin_catalog: CatalogContext,
) -> None:
    ctx = admin_catalog
    before = state(ctx)
    for method, path, body in admin_requests(ctx):
        if method == "GET":
            continue
        for headers in ({}, ctx.headers | {"Origin": "https://foreign.example"}):
            response = ctx.client.request(method, path, json=body, headers=headers)
            assert (
                response.status_code == 403 and response.json()["error"]["code"] == "CSRF_INVALID"
            )
            assert state(ctx) == before


@pytest.mark.parametrize("condition", ["expired", "blocked", "invalid"])
def test_unusable_admin_session_is_rejected(admin_catalog: CatalogContext, condition: str) -> None:
    ctx = admin_catalog
    with ctx.database.sessions.begin() as session:
        if condition == "expired":
            now = datetime.now(UTC)
            session.execute(
                update(UserSession).values(
                    created_at=now - timedelta(days=2), expires_at=now - timedelta(days=1)
                )
            )
        elif condition == "blocked":
            session.execute(update(User).values(is_blocked=True))
    if condition == "invalid":
        ctx.client.cookies.set("midori_session", "x" * 43)
        assert ctx.client.get("/api/v1/auth/csrf").status_code == 204
    before = state(ctx)
    for method, path, body in admin_requests(ctx):
        response = ctx.client.request(method, path, json=body, headers=ctx.headers)
        assert response.status_code == (403 if condition == "blocked" else 401)
        assert response.headers["cache-control"] == "no-store"
    assert state(ctx) == before


def test_admin_server_errors_remain_private_and_do_not_expose_account_data(
    admin_catalog: CatalogContext, monkeypatch: pytest.MonkeyPatch
) -> None:
    ctx = admin_catalog

    def fail(*args: object) -> None:
        raise RuntimeError(ctx.actor.user.email + ctx.actor.user.password_hash)

    monkeypatch.setattr(admin_users, "list_users", fail)
    response = ctx.client.get("/api/v1/admin/users", headers={"Origin": "http://testserver"})
    assert response.status_code == 500
    assert response.headers["cache-control"] == "no-store"
    assert "cookie" in response.headers["vary"].lower()
    assert response.headers["access-control-allow-origin"] == "http://testserver"
    assert (
        ctx.actor.user.email not in response.text
        and ctx.actor.user.password_hash not in response.text
    )
