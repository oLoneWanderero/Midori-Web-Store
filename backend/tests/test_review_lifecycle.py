"""Reviews follow actual account and catalog operations without erasing store history."""

import pytest
from order_helpers import saved_order
from review_test_helpers import (
    ReviewContext,
    add_published_product,
    assert_error,
    publish_review,
    stored_reviews,
)
from sqlalchemy import event, select
from sqlalchemy.exc import SQLAlchemyError

from app.core.errors import ApiError
from app.models import (
    Cart,
    Category,
    Inventory,
    OrderStatus,
    Product,
    ProductStatus,
    Sku,
    StockMovement,
    StockMovementType,
    User,
    UserRole,
    UserSession,
)
from app.services import account_deletion, auth, email_actions

pytestmark = pytest.mark.postgres
PASSWORD = "test-password-123"


@pytest.mark.parametrize("role", list(UserRole))
def test_account_deletion_removes_all_authored_reviews_atomically(
    review_context: ReviewContext, role: UserRole
) -> None:
    ctx = review_context
    second = add_published_product(ctx, "rating-only")
    third = add_published_product(ctx, "hidden-archived")
    publish_review(ctx, ctx.author, second)
    hidden = publish_review(ctx, ctx.author, third, comment="Скрытый отзыв")
    other = publish_review(ctx, ctx.other, ctx.product_id, comment="Чужой отзыв")
    ctx.sign_in(ctx.admin)
    response = ctx.catalog.client.post(
        f"/api/v1/admin/reviews/{hidden['id']}/hide",
        json={"version": 1, "reason": "Причина скрытия"},
        headers=ctx.catalog.headers,
    )
    assert response.status_code == 200, response.text
    ctx.sign_in(ctx.catalog.actor)
    assert (
        ctx.catalog.client.post(
            f"/api/v1/staff/products/{third}/archive", headers=ctx.catalog.headers
        ).status_code
        == 200
    )
    with ctx.database.sessions.begin() as session:
        session.get_one(User, ctx.author.user.id).role = role
        session.add(Cart(user_id=ctx.author.user.id))
    with ctx.database.sessions() as session:
        message = email_actions.request_password_reset(
            session, ctx.catalog.settings, email=ctx.author.user.email
        )
        assert message is not None
    before = next(row for row in stored_reviews(ctx) if row["id"] == other["id"])
    commerce = ctx.catalog.state()
    ctx.sign_in(ctx.author)
    result = ctx.catalog.client.request(
        "DELETE", "/api/v1/me", json={"password": PASSWORD}, headers=ctx.catalog.headers
    )
    assert result.status_code == 204 and result.content == b"", result.text
    assert result.headers["Cache-Control"] == "no-store"
    assert "midori_session" not in ctx.catalog.client.cookies
    assert stored_reviews(ctx) == [before]
    with ctx.database.sessions() as session:
        user = session.get_one(User, ctx.author.user.id)
        assert user.deleted_at is not None and user.is_blocked
        assert user.name == "Удалённый пользователь" and user.email != ctx.author.user.email
        assert session.scalar(select(UserSession.id).where(UserSession.user_id == user.id)) is None
        assert session.scalar(select(Cart.id).where(Cart.user_id == user.id)) is None
        with pytest.raises(ApiError, match="AUTH_REQUIRED"):
            auth.current_user(session, ctx.author.token)
    assert ctx.catalog.state() == commerce
    assert ctx.public()["items"][0]["id"] == other["id"]
    ctx.sign_in(ctx.admin)
    assert ctx.catalog.client.get(f"/api/v1/admin/reviews/{ctx.review_id}").status_code == 404
    assert ctx.catalog.client.get("/api/v1/admin/reviews").json()["total"] == 1


def test_deleting_moderator_keeps_foreign_hiding_decisions(review_context: ReviewContext) -> None:
    ctx = review_context
    foreign = publish_review(ctx, ctx.other, ctx.product_id, comment="Чужой текст")
    with ctx.database.sessions.begin() as session:
        session.get_one(User, ctx.author.user.id).role = UserRole.ADMIN
    ctx.sign_in(ctx.author)
    hidden = ctx.catalog.client.post(
        f"/api/v1/admin/reviews/{foreign['id']}/hide",
        json={"version": 1, "reason": "Сохранить решение"},
        headers=ctx.catalog.headers,
    )
    assert hidden.status_code == 200, hidden.text
    before = next(row for row in stored_reviews(ctx) if row["id"] == foreign["id"])
    removed = ctx.catalog.client.request(
        "DELETE", "/api/v1/me", json={"password": PASSWORD}, headers=ctx.catalog.headers
    )
    assert removed.status_code == 204, removed.text
    assert stored_reviews(ctx) == [before]
    assert ctx.public()["total"] == 0
    ctx.sign_in(ctx.admin)
    detail = ctx.catalog.client.get(f"/api/v1/admin/reviews/{foreign['id']}").json()
    assert detail["hidden_by"] == ctx.author.user.id
    assert detail["hidden_at"] == hidden.json()["hidden_at"]
    result = ctx.catalog.client.post(
        f"/api/v1/admin/reviews/{foreign['id']}/restore",
        json={"version": 2},
        headers=ctx.catalog.headers,
    )
    assert result.status_code == 200 and result.json()["version"] == 3
    assert ctx.public()["items"][0]["author_name"] == ctx.other.user.name


@pytest.mark.parametrize("case", ["password", "last-admin"])
def test_rejected_account_deletion_keeps_reviews(review_context: ReviewContext, case: str) -> None:
    ctx = review_context
    if case == "last-admin":
        with ctx.database.sessions.begin() as session:
            session.get_one(User, ctx.author.user.id).role = UserRole.ADMIN
            session.get_one(User, ctx.admin.user.id).role = UserRole.CUSTOMER
    before = stored_reviews(ctx)
    response = ctx.catalog.client.request(
        "DELETE",
        "/api/v1/me",
        json={"password": "wrong-password" if case == "password" else PASSWORD},
        headers=ctx.catalog.headers,
    )
    assert_error(
        response,
        400 if case == "password" else 409,
        "INVALID_PASSWORD" if case == "password" else "LAST_ADMIN",
    )
    assert stored_reviews(ctx) == before
    assert ctx.catalog.client.get("/api/v1/me").status_code == 200


@pytest.mark.parametrize("point", ["reviews", "anonymization", "commit"])
@pytest.mark.parametrize("error_type", [RuntimeError, SQLAlchemyError])
def test_any_failure_rolls_back_review_cleanup_even_for_direct_service_callers(
    review_context: ReviewContext,
    monkeypatch: pytest.MonkeyPatch,
    point: str,
    error_type: type[Exception],
) -> None:
    ctx = review_context
    before = stored_reviews(ctx)
    with ctx.database.sessions.begin() as session:
        session.add(Cart(user_id=ctx.author.user.id))

    def fail(*args: object, **kwargs: object) -> None:
        raise error_type("private-cleanup-failure")

    def after_delete(*args: object) -> None:
        if str(args[2]).startswith("DELETE FROM product_reviews"):
            fail()

    with ctx.database.sessions() as session, monkeypatch.context() as patch:
        if point == "reviews":
            event.listen(ctx.database.engine, "after_cursor_execute", after_delete)
        elif point == "anonymization":
            patch.setattr(account_deletion, "hash_password", fail)
        else:
            patch.setattr(session, "commit", fail)
        try:
            with pytest.raises(error_type, match="private-cleanup-failure"):
                account_deletion.delete_account(session, ctx.author.token, password=PASSWORD)
            assert session.in_transaction() is False
        finally:
            if point == "reviews":
                event.remove(ctx.database.engine, "after_cursor_execute", after_delete)
    assert stored_reviews(ctx) == before
    with ctx.database.sessions() as session:
        user = auth.current_user(session, ctx.author.token)
        assert user.deleted_at is None and user.email == ctx.author.user.email
        assert session.scalar(select(Cart.id).where(Cart.user_id == user.id)) is not None
    assert ctx.catalog.client.get("/api/v1/me").status_code == 200


def test_block_and_unblock_keep_reviews_and_require_a_new_login(
    review_context: ReviewContext,
) -> None:
    ctx = review_context
    second = add_published_product(ctx, "hidden")
    hidden = publish_review(ctx, ctx.author, second)
    ctx.sign_in(ctx.admin)
    assert (
        ctx.catalog.client.post(
            f"/api/v1/admin/reviews/{hidden['id']}/hide",
            json={"version": 1, "reason": "Причина скрытия"},
            headers=ctx.catalog.headers,
        ).status_code
        == 200
    )
    before = stored_reviews(ctx)
    blocked = ctx.catalog.client.post(
        f"/api/v1/admin/users/{ctx.author.user.id}/block", headers=ctx.catalog.headers
    )
    assert blocked.status_code == 200, blocked.text
    assert stored_reviews(ctx) == before and ctx.public()["total"] == 1
    ctx.sign_in(ctx.author)
    assert (
        ctx.catalog.client.get(f"/api/v1/products/{ctx.product_id}/reviews/me").status_code == 401
    )
    for action, fields in (("update", {"rating": 1}), ("delete", {})):
        assert_error(ctx.command(action, version=1, **fields), 401, "AUTH_REQUIRED")
    ctx.sign_in(ctx.admin)
    assert (
        ctx.catalog.client.post(
            f"/api/v1/admin/users/{ctx.author.user.id}/unblock", headers=ctx.catalog.headers
        ).status_code
        == 200
    )
    ctx.sign_in(ctx.author)
    assert ctx.catalog.client.get("/api/v1/me").status_code == 401
    login = ctx.catalog.client.post(
        "/api/v1/auth/login",
        json={"email": ctx.author.user.email, "password": PASSWORD},
        headers=ctx.catalog.headers,
    )
    assert login.status_code == 200, login.text
    own = ctx.catalog.client.get(f"/api/v1/products/{second}/reviews/me").json()["review"]
    assert own["is_hidden"] and own["hidden_reason"] == "Причина скрытия"
    assert stored_reviews(ctx) == before


def test_current_role_controls_moderation_without_changing_existing_reviews(
    review_context: ReviewContext,
) -> None:
    ctx = review_context
    before = stored_reviews(ctx)
    for role in (UserRole.STAFF, UserRole.ADMIN, UserRole.CUSTOMER):
        ctx.sign_in(ctx.admin)
        changed = ctx.catalog.client.patch(
            f"/api/v1/admin/users/{ctx.author.user.id}/role",
            json={"role": role.value},
            headers=ctx.catalog.headers,
        )
        assert changed.status_code == 200, changed.text
        ctx.sign_in(ctx.author)
        own = ctx.catalog.client.get(f"/api/v1/products/{ctx.product_id}/reviews/me")
        assert own.status_code == 200 and own.json()["review"]["version"] == 1
        response = ctx.command("restore")
        assert response.status_code == (200 if role is UserRole.ADMIN else 403), response.text
        assert stored_reviews(ctx) == before


def test_archive_restore_and_republication_preserve_moderation(
    review_context: ReviewContext,
) -> None:
    ctx = review_context
    foreign = publish_review(ctx, ctx.other, ctx.product_id)
    ctx.sign_in(ctx.admin)
    assert (
        ctx.catalog.client.post(
            f"/api/v1/admin/reviews/{foreign['id']}/hide",
            json={"version": 1, "reason": "Причина скрытия"},
            headers=ctx.catalog.headers,
        ).status_code
        == 200
    )
    before = stored_reviews(ctx)
    ctx.sign_in(ctx.catalog.actor)
    for command, status in (("archive", ProductStatus.ARCHIVED), ("restore", ProductStatus.DRAFT)):
        result = ctx.catalog.client.post(
            f"/api/v1/staff/products/{ctx.product_id}/{command}", headers=ctx.catalog.headers
        )
        assert result.status_code == 200, result.text
        with ctx.database.sessions() as session:
            assert session.get_one(Product, ctx.product_id).status is status
        assert (
            ctx.catalog.client.get(f"/api/v1/products/{ctx.product_id}/reviews").status_code == 404
        )
        ctx.sign_in(ctx.author)
        assert (
            ctx.catalog.client.get(f"/api/v1/products/{ctx.product_id}/reviews/me").status_code
            == 200
        )
        unavailable = ctx.catalog.client.post(
            f"/api/v1/products/{ctx.product_id}/reviews",
            json={"rating": 5},
            headers=ctx.catalog.headers,
        )
        assert_error(unavailable, 404, "PRODUCT_NOT_FOUND")
        ctx.sign_in(ctx.catalog.actor)
        assert stored_reviews(ctx) == before
    assert (
        ctx.catalog.client.post(
            f"/api/v1/staff/products/{ctx.product_id}/publish", headers=ctx.catalog.headers
        ).status_code
        == 200
    )
    assert ctx.public()["total"] == 1 and ctx.public()["items"][0]["id"] == ctx.review_id
    assert stored_reviews(ctx) == before


@pytest.mark.parametrize("reference", ["brand", "category-branch"])
def test_archived_references_keep_reviews_until_the_product_is_public_again(
    review_context: ReviewContext, reference: str
) -> None:
    ctx = review_context
    parent_id: int | None = None
    if reference == "category-branch":
        with ctx.database.sessions.begin() as session:
            parent = Category(name="Родитель", slug="parent")
            session.add(parent)
            session.flush()
            parent_id = parent.id
            session.get_one(Category, ctx.catalog.category.id).parent_id = parent_id
    before = stored_reviews(ctx)
    ctx.sign_in(ctx.catalog.actor)
    assert (
        ctx.catalog.client.post(
            f"/api/v1/staff/products/{ctx.product_id}/archive", headers=ctx.catalog.headers
        ).status_code
        == 200
    )
    paths = (
        [f"/api/v1/staff/brands/{ctx.catalog.brand.id}"]
        if reference == "brand"
        else [
            f"/api/v1/admin/categories/{ctx.catalog.category.id}",
            f"/api/v1/admin/categories/{parent_id}",
        ]
    )
    ctx.sign_in(ctx.admin)
    for path in paths:
        response = ctx.catalog.client.post(path + "/archive", headers=ctx.catalog.headers)
        assert response.status_code == 200, response.text
    denied = ctx.catalog.client.post(
        f"/api/v1/staff/products/{ctx.product_id}/restore", headers=ctx.catalog.headers
    )
    assert_error(denied, 409, "PRODUCT_RESTORE_REFERENCE_CONFLICT")
    assert stored_reviews(ctx) == before
    for path in reversed(paths):
        assert (
            ctx.catalog.client.post(path + "/restore", headers=ctx.catalog.headers).status_code
            == 200
        )
    for command in ("restore", "publish"):
        response = ctx.catalog.client.post(
            f"/api/v1/staff/products/{ctx.product_id}/{command}", headers=ctx.catalog.headers
        )
        assert response.status_code == 200, response.text
    assert ctx.public()["items"][0]["id"] == ctx.review_id
    assert stored_reviews(ctx) == before


def test_permitted_product_deletion_cascades_all_reviews_and_preserves_accounts(
    review_context: ReviewContext,
) -> None:
    ctx = review_context
    foreign = publish_review(ctx, ctx.other, ctx.product_id)
    ctx.sign_in(ctx.admin)
    assert (
        ctx.catalog.client.post(
            f"/api/v1/admin/reviews/{foreign['id']}/hide",
            json={"version": 1, "reason": "Причина скрытия"},
            headers=ctx.catalog.headers,
        ).status_code
        == 200
    )
    ctx.sign_in(ctx.catalog.actor)
    response = ctx.catalog.client.delete(
        f"/api/v1/staff/products/{ctx.product_id}", headers=ctx.catalog.headers
    )
    assert response.status_code == 204, response.text
    assert stored_reviews(ctx) == []
    assert ctx.catalog.client.get(f"/api/v1/products/{ctx.product_id}/reviews").status_code == 404
    ctx.sign_in(ctx.author)
    assert (
        ctx.catalog.client.get(f"/api/v1/products/{ctx.product_id}/reviews/me").status_code == 404
    )
    assert_error(ctx.command("update", rating=5), 404, "REVIEW_NOT_FOUND")
    ctx.sign_in(ctx.admin)
    assert ctx.catalog.client.get(f"/api/v1/admin/reviews/{foreign['id']}").status_code == 404
    assert (
        ctx.catalog.client.get(
            "/api/v1/admin/reviews", params={"product_id": ctx.product_id}
        ).json()["total"]
        == 0
    )
    with ctx.database.sessions() as session:
        for actor in (ctx.author, ctx.other, ctx.admin):
            assert auth.current_user(session, actor.token).id == actor.user.id


@pytest.mark.parametrize("reason", ["stock", "reserved", "order", "movement"])
def test_reviews_do_not_bypass_product_deletion_guards(
    review_context: ReviewContext, reason: str
) -> None:
    ctx = review_context
    with ctx.database.sessions.begin() as session:
        sku = session.scalar(select(Sku).where(Sku.product_id == ctx.product_id))
        assert sku is not None
        inventory = session.get_one(Inventory, sku.id)
        if reason in {"stock", "reserved"}:
            inventory.on_hand = 2
            inventory.reserved = 1 if reason == "reserved" else 0
        elif reason == "movement":
            session.add(
                StockMovement(
                    sku_id=sku.id,
                    movement_type=StockMovementType.RECEIPT,
                    quantity=1,
                    actor_user_id=ctx.catalog.actor.user.id,
                    actor_name="Сотрудник",
                    reason="Поставка",
                )
            )
    if reason == "order":
        saved_order(ctx.database, ctx.author.user.id, [sku], status=OrderStatus.CANCELLED)
    before = stored_reviews(ctx)
    commerce = ctx.catalog.state()
    ctx.sign_in(ctx.catalog.actor)
    result = ctx.catalog.client.delete(
        f"/api/v1/staff/products/{ctx.product_id}", headers=ctx.catalog.headers
    )
    assert_error(
        result,
        409,
        "PRODUCT_STOCK_CONFLICT" if reason in {"stock", "reserved"} else "PRODUCT_HISTORY_CONFLICT",
    )
    assert stored_reviews(ctx) == before and ctx.catalog.state() == commerce
