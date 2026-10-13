"""Account administration without exposing credentials or losing revocation atomicity."""

from datetime import UTC, datetime, timedelta

import pytest
from admin_helpers import state
from catalog_test_helpers import CatalogContext
from order_helpers import create_account, saved_order
from sqlalchemy import event, select, update

from app.core.errors import ApiError
from app.core.session_tokens import hash_session_token
from app.models import Inventory, OrderStatus, Sku, User, UserRole, UserSession
from app.services import admin_users

pytestmark = pytest.mark.postgres
ROOT = "/api/v1/admin/users"
FIELDS = {"id", "name", "email", "role", "is_blocked", "created_at", "updated_at"}


def test_user_list_filters_search_pagination_and_safe_fields(admin_catalog: CatalogContext) -> None:
    ctx = admin_catalog
    accounts = [
        create_account(
            ctx.database, ctx.actor.user.password_hash, email=f"user{i}@example.com", role=role
        )
        for i, role in enumerate((UserRole.CUSTOMER, UserRole.STAFF, UserRole.ADMIN))
    ]
    with ctx.database.sessions.begin() as session:
        session.execute(
            update(User)
            .where(User.id == accounts[0].user.id)
            .values(name="Анна 100%_", is_blocked=True)
        )
    all_users = ctx.client.get(ROOT).json()
    assert all_users["total"] == 4 and all_users["page"] == 1 and all_users["page_size"] == 10
    assert all(set(item) == FIELDS for item in all_users["items"])
    one = ctx.client.get(ROOT, params={"page_size": 2}).json()
    two = ctx.client.get(ROOT, params={"page_size": 2, "page": 2}).json()
    assert len(one["items"]) == len(two["items"]) == 2
    assert {item["id"] for item in one["items"]}.isdisjoint({item["id"] for item in two["items"]})
    empty = ctx.client.get(ROOT, params={"page": 100}).json()
    assert empty == {"items": [], "page": 100, "page_size": 10, "total": 4}
    cases = [
        ({"q": "  АННА  "}, 1),
        ({"q": "USER1@EXAMPLE"}, 1),
        ({"q": "%_"}, 1),
        ({"q": "no-match"}, 0),
        ({"role": "ADMIN"}, 2),
        ({"status": "blocked"}, 1),
        ({"status": "active"}, 3),
        ({"role": "STAFF", "status": "blocked"}, 0),
        ({"role": "CUSTOMER", "status": "blocked", "q": "Анна"}, 1),
    ]
    for params, count in cases:
        response = ctx.client.get(ROOT, params=params)
        assert response.status_code == 200, response.text
        assert response.json()["total"] == len(response.json()["items"]) == count
        assert response.headers["cache-control"] == "no-store"
        assert "cookie" in response.headers["vary"].lower()
        assert ctx.actor.user.password_hash not in response.text
        assert ctx.actor.token not in response.text
    for params in (
        {"page": "0"},
        {"page": "1.1"},
        {"page_size": "101"},
        {"role": "ROOT"},
        {"status": "ACTIVE"},
        {"q": "x" * 201},
        {"password_hash": "x"},
    ):
        assert ctx.client.get(ROOT, params=params).status_code == 422


def test_roles_change_immediately_for_existing_session(admin_catalog: CatalogContext) -> None:
    ctx = admin_catalog
    target = create_account(ctx.database, ctx.actor.user.password_hash, email="target@example.com")
    for role in (UserRole.STAFF, UserRole.ADMIN, UserRole.CUSTOMER):
        response = ctx.client.patch(
            f"{ROOT}/{target.user.id}/role", json={"role": role}, headers=ctx.headers
        )
        assert response.status_code == 200, response.text
        assert set(response.json()) == FIELDS and response.json()["role"] == role
        ctx.client.cookies.set("midori_session", target.token)
        assert ctx.client.get("/api/v1/auth/me").json()["role"] == role
        assert ctx.client.get(ROOT).status_code == (200 if role is UserRole.ADMIN else 403)
        assert ctx.client.get("/api/v1/staff/products").status_code == (
            403 if role is UserRole.CUSTOMER else 200
        )
        ctx.client.cookies.set("midori_session", ctx.actor.token)


@pytest.mark.parametrize("role", list(UserRole))
def test_block_revokes_every_session_and_preserves_orders(
    admin_catalog: CatalogContext, role: UserRole
) -> None:
    ctx = admin_catalog
    target = create_account(
        ctx.database, ctx.actor.user.password_hash, email="target@example.com", role=role
    )
    with ctx.database.sessions.begin() as session:
        session.add(
            UserSession(
                user_id=target.user.id,
                token_hash=hash_session_token("x" * 43),
                expires_at=datetime.now(UTC) + timedelta(days=1),
            )
        )
    product = ctx.create()
    with ctx.database.sessions.begin() as session:
        session.execute(update(Inventory).values(on_hand=2))
    with ctx.database.sessions() as session:
        sku = session.get(Sku, product["sku"]["id"])
        assert sku is not None
    order = saved_order(ctx.database, target.user.id, [sku], status=OrderStatus.COMPLETED)
    before = ctx.state()
    order_snapshots = state(ctx)[-3:]
    response = ctx.client.post(f"{ROOT}/{target.user.id}/block", headers=ctx.headers)
    assert response.status_code == 200 and response.json()["is_blocked"] is True
    assert ctx.state() == before
    assert state(ctx)[-3:] == order_snapshots
    with ctx.database.sessions() as session:
        assert (
            list(
                session.scalars(select(UserSession.id).where(UserSession.user_id == target.user.id))
            )
            == []
        )
        assert session.get(type(order), order.id) is not None
    ctx.client.cookies.set("midori_session", target.token)
    assert ctx.client.get("/api/v1/auth/me").status_code == 401
    assert ctx.client.get("/api/v1/auth/csrf").status_code == 204
    login = ctx.client.post(
        "/api/v1/auth/login",
        json={"email": target.user.email, "password": "test-password-123"},
        headers=ctx.headers,
    )
    assert login.status_code == 403 and login.json()["error"]["code"] == "ACCOUNT_BLOCKED"
    ctx.client.cookies.set("midori_session", ctx.actor.token)
    assert ctx.client.get("/api/v1/auth/csrf").status_code == 204
    assert (
        ctx.client.post(f"{ROOT}/{target.user.id}/unblock", headers=ctx.headers).status_code == 200
    )
    ctx.client.cookies.set("midori_session", target.token)
    assert ctx.client.get("/api/v1/auth/me").status_code == 401
    assert ctx.client.get("/api/v1/auth/csrf").status_code == 204
    assert (
        ctx.client.post(
            "/api/v1/auth/login",
            json={"email": target.user.email, "password": "test-password-123"},
            headers=ctx.headers,
        ).status_code
        == 200
    )


def test_cannot_change_own_access_or_the_last_admin(admin_catalog: CatalogContext) -> None:
    ctx = admin_catalog
    before = state(ctx)
    for method, command, body in (
        ("PATCH", "role", {"role": "CUSTOMER"}),
        ("PATCH", "role", {"role": "ADMIN"}),
        ("POST", "block", None),
        ("POST", "unblock", None),
    ):
        response = ctx.client.request(
            method, f"{ROOT}/{ctx.actor.user.id}/{command}", json=body, headers=ctx.headers
        )
        assert (
            response.status_code == 409 and response.json()["error"]["code"] == "SELF_ADMIN_CHANGE"
        )
        assert state(ctx) == before
    # The final-admin guard is also explicit, independent of the stronger self guard.
    with ctx.database.sessions() as session:
        actor = session.get(User, ctx.actor.user.id)
        assert actor is not None
        with pytest.raises(ApiError) as caught:
            admin_users.protect_last_admin(session, actor)
        assert caught.value.code == "LAST_ADMIN"
    other = create_account(
        ctx.database,
        ctx.actor.user.password_hash,
        email="blocked-admin@example.com",
        role=UserRole.ADMIN,
    )
    with ctx.database.sessions.begin() as session:
        session.execute(update(User).where(User.id == other.user.id).values(is_blocked=True))
    with ctx.database.sessions() as session:
        actor = session.get(User, ctx.actor.user.id)
        assert actor is not None
        with pytest.raises(ApiError, match="LAST_ADMIN"):
            admin_users.protect_last_admin(session, actor)
    response = ctx.client.patch(
        f"{ROOT}/{other.user.id}/role", json={"role": "CUSTOMER"}, headers=ctx.headers
    )
    assert response.status_code == 200 and response.json()["is_blocked"] is True


def test_repeated_user_commands_are_idempotent_and_do_not_revoke_other_tokens(
    admin_catalog: CatalogContext,
) -> None:
    ctx = admin_catalog
    target = create_account(ctx.database, ctx.actor.user.password_hash, email="target@example.com")
    url = f"{ROOT}/{target.user.id}"
    for command in ("block", "unblock"):
        first = ctx.client.post(f"{url}/{command}", headers=ctx.headers)
        assert first.status_code == 200
        before = state(ctx)
        second = ctx.client.post(f"{url}/{command}", headers=ctx.headers)
        assert second.status_code == 200 and second.json() == first.json() and state(ctx) == before
    before = state(ctx)
    assert (
        ctx.client.patch(f"{url}/role", json={"role": "CUSTOMER"}, headers=ctx.headers).status_code
        == 200
    )
    assert state(ctx) == before
    assert ctx.client.get("/api/v1/auth/me").status_code == 200


def test_failed_block_rolls_back_revocation_and_account_change(
    admin_catalog: CatalogContext,
) -> None:
    ctx = admin_catalog
    target = create_account(ctx.database, ctx.actor.user.password_hash, email="target@example.com")
    before = state(ctx)

    def fail(*args: object) -> None:
        if str(args[2]).startswith("UPDATE users"):
            raise RuntimeError("Injected failure after session deletion")

    event.listen(ctx.database.engine, "before_cursor_execute", fail)
    try:
        with ctx.database.sessions() as session, pytest.raises(RuntimeError):
            admin_users.change_blocking(session, ctx.actor.token, target.user.id, blocked=True)
    finally:
        event.remove(ctx.database.engine, "before_cursor_execute", fail)
    assert state(ctx) == before


def test_invalid_user_commands_and_ids_do_not_write(admin_catalog: CatalogContext) -> None:
    ctx = admin_catalog
    target = create_account(ctx.database, ctx.actor.user.password_hash, email="target@example.com")
    before = state(ctx)
    for invalid_body in (
        {"role": "ROOT"},
        {"role": "admin"},
        {"role": True},
        {},
        {"role": "STAFF", "is_blocked": True},
    ):
        assert (
            ctx.client.patch(
                f"{ROOT}/{target.user.id}/role", json=invalid_body, headers=ctx.headers
            ).status_code
            == 422
        )
        assert state(ctx) == before
    for command in ("block", "unblock"):
        assert (
            ctx.client.post(
                f"{ROOT}/{target.user.id}/{command}",
                json={"user_id": ctx.actor.user.id},
                headers=ctx.headers,
            ).status_code
            == 422
        )
    for user_id in ("0", "01", "-1", "abc", "999999", "9999999999999999"):
        for method, command, body in (
            ("PATCH", "role", {"role": "STAFF"}),
            ("POST", "block", None),
            ("POST", "unblock", None),
        ):
            response = ctx.client.request(
                method, f"{ROOT}/{user_id}/{command}", json=body, headers=ctx.headers
            )
            assert (
                response.status_code == 404 and response.json()["error"]["code"] == "USER_NOT_FOUND"
            )
            assert state(ctx) == before
