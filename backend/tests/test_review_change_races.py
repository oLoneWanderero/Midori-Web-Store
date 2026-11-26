"""Independent PostgreSQL transactions cannot silently overwrite review versions."""

from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from threading import Barrier, Event

import pytest
from review_test_helpers import ReviewContext
from sqlalchemy import delete, event, select, text

from app.core.errors import ApiError
from app.models import ProductReview, User, UserRole, UserSession
from app.schemas.product_review import AdminReviewResponse, OwnReviewResponse, ReviewUpdateRequest
from app.services import review_changes, staff_product_deletion

pytestmark = pytest.mark.postgres


def command(
    ctx: ReviewContext,
    action: str,
    token: str,
    *,
    version: int = 1,
    review_id: int | None = None,
    rating: int = 2,
    reason: str = "Причина скрытия",
) -> object:
    review_id = review_id or ctx.review_id
    with ctx.database.sessions() as session:
        session.execute(text("SET LOCAL lock_timeout = '5s'"))
        if action == "update":
            return review_changes.update_review(
                session, token, review_id, ReviewUpdateRequest(version=version, rating=rating)
            )
        if action == "delete":
            review_changes.delete_review(session, token, review_id, version)
            return None
        return review_changes.change_visibility(
            session, token, review_id, version, reason=reason if action == "hide" else None
        )


def compete(
    ctx: ReviewContext, first: Callable[[], object], second: Callable[[], object], *, table: str
) -> list[object]:
    barrier = Barrier(2)

    def synchronize(*args: object) -> None:
        statement = str(args[2])
        if f"FROM {table}" in statement and ("FOR UPDATE" in statement or "FOR SHARE" in statement):
            barrier.wait(timeout=10)

    def run(operation: Callable[[], object]) -> object:
        try:
            return operation()
        except ApiError as error:
            return error

    event.listen(ctx.database.engine, "before_cursor_execute", synchronize)
    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(run, operation) for operation in (first, second)]
            return [future.result(timeout=20) for future in futures]
    finally:
        event.remove(ctx.database.engine, "before_cursor_execute", synchronize)


def test_parallel_author_updates_have_one_winner(review_context: ReviewContext) -> None:
    ctx = review_context
    results = compete(
        ctx,
        lambda: command(ctx, "update", ctx.author.token, rating=2),
        lambda: command(ctx, "update", ctx.author.token, rating=3),
        table="users",
    )
    errors = [result for result in results if isinstance(result, ApiError)]
    assert len(errors) == 1 and errors[0].code == "REVIEW_VERSION_CONFLICT"
    winner = next(result for result in results if isinstance(result, OwnReviewResponse))
    stored = ctx.stored()
    assert stored is not None and (stored["version"], stored["rating"]) == (2, winner.rating)


@pytest.mark.parametrize("action", ["update", "delete"])
def test_author_and_moderator_cannot_overwrite_each_other(
    review_context: ReviewContext, action: str
) -> None:
    ctx = review_context
    results = compete(
        ctx,
        lambda: command(ctx, action, ctx.author.token),
        lambda: command(ctx, "hide", ctx.admin.token),
        table="product_reviews",
    )
    errors = [result for result in results if isinstance(result, ApiError)]
    assert len(errors) == 1 and errors[0].code in {"REVIEW_VERSION_CONFLICT", "REVIEW_NOT_FOUND"}
    stored = ctx.stored()
    if stored is not None:
        assert stored["version"] == 2
        assert (stored["rating"], stored["is_hidden"]) in {(2, False), (4, True)}
        if action == "delete":
            assert stored["is_hidden"] is True
    else:
        assert action == "delete"


def test_author_update_and_delete_are_serialized(review_context: ReviewContext) -> None:
    ctx = review_context
    results = compete(
        ctx,
        lambda: command(ctx, "update", ctx.author.token),
        lambda: command(ctx, "delete", ctx.author.token),
        table="users",
    )
    errors = [result for result in results if isinstance(result, ApiError)]
    assert len(errors) == 1 and errors[0].code in {"REVIEW_VERSION_CONFLICT", "REVIEW_NOT_FOUND"}
    stored = ctx.stored()
    assert stored is None or (stored["version"], stored["rating"]) == (2, 2)


def test_two_administrators_cannot_replace_moderation_silently(
    review_context: ReviewContext,
) -> None:
    ctx = review_context
    with ctx.database.sessions.begin() as session:
        session.get_one(User, ctx.other.user.id).role = UserRole.ADMIN
    ctx.sign_in(ctx.admin)
    assert ctx.command("hide", reason="Первая причина").status_code == 200
    results = compete(
        ctx,
        lambda: command(ctx, "restore", ctx.admin.token, version=2),
        lambda: command(ctx, "hide", ctx.other.token, version=2, reason="Другая причина"),
        table="product_reviews",
    )
    errors = [result for result in results if isinstance(result, ApiError)]
    assert len(errors) == 1 and errors[0].code == "REVIEW_VERSION_CONFLICT"
    stored = ctx.stored()
    assert stored is not None and stored["version"] == 3
    if stored["is_hidden"]:
        assert (
            stored["hidden_by"] == ctx.other.user.id and stored["hidden_reason"] == "Другая причина"
        )
    else:
        assert all(stored[key] is None for key in ("hidden_by", "hidden_at", "hidden_reason"))


@pytest.mark.parametrize("mode", ["author", "admin"])
@pytest.mark.parametrize("change", ["blocked", "revoked", "deleted", "expired", "demoted"])
def test_waiting_commands_recheck_current_session_and_role(
    review_context: ReviewContext, mode: str, change: str
) -> None:
    ctx = review_context
    actor = ctx.author if mode == "author" else ctx.admin
    action = "update" if mode == "author" else "hide"
    reached_lock = Event()

    def at_user_lock(*args: object) -> None:
        if "FROM users" in str(args[2]) and "FOR UPDATE" in str(args[2]):
            reached_lock.set()

    with ctx.database.sessions() as changing, ThreadPoolExecutor(max_workers=1) as pool:
        user = changing.scalar(select(User).where(User.id == actor.user.id).with_for_update())
        assert user is not None
        event.listen(ctx.database.engine, "before_cursor_execute", at_user_lock)
        try:
            future = pool.submit(command, ctx, action, actor.token)
            assert reached_lock.wait(timeout=5)
            if change == "blocked":
                user.is_blocked = True
            elif change == "revoked":
                changing.execute(delete(UserSession).where(UserSession.user_id == user.id))
            elif change == "deleted":
                user.role, user.is_blocked, user.deleted_at = (
                    UserRole.CUSTOMER,
                    True,
                    datetime.now(UTC),
                )
            elif change == "expired":
                record = changing.scalar(select(UserSession).where(UserSession.user_id == user.id))
                assert record is not None
                record.created_at = datetime.now(UTC) - timedelta(days=2)
                record.expires_at = datetime.now(UTC) - timedelta(seconds=1)
            else:
                user.role = UserRole.STAFF
            changing.commit()
            if change == "demoted" and mode == "author":
                assert isinstance(future.result(timeout=10), OwnReviewResponse)
            else:
                with pytest.raises(ApiError) as caught:
                    future.result(timeout=10)
                expected = {
                    "blocked": "ACCOUNT_BLOCKED",
                    "expired": "SESSION_EXPIRED",
                    "demoted": "FORBIDDEN",
                }.get(change, "AUTH_REQUIRED")
                assert caught.value.code == expected
        finally:
            changing.rollback()
            event.remove(ctx.database.engine, "before_cursor_execute", at_user_lock)
    stored = ctx.stored()
    assert stored is not None
    assert stored["version"] == (2 if change == "demoted" and mode == "author" else 1)


@pytest.mark.parametrize("expected", [1, 2])
def test_review_lock_reads_fresh_version_and_timestamps_after_waiting(
    review_context: ReviewContext, expected: int
) -> None:
    ctx = review_context
    reached_lock = Event()

    def at_review_lock(*args: object) -> None:
        if "FROM product_reviews" in str(args[2]) and "FOR UPDATE" in str(args[2]):
            reached_lock.set()

    with ctx.database.sessions() as changing, ThreadPoolExecutor(max_workers=1) as pool:
        review = changing.scalar(
            select(ProductReview).where(ProductReview.id == ctx.review_id).with_for_update()
        )
        assert review is not None
        event.listen(ctx.database.engine, "before_cursor_execute", at_review_lock)
        try:
            future = pool.submit(command, ctx, "update", ctx.author.token, version=expected)
            assert reached_lock.wait(timeout=5)
            timestamp = datetime.now(UTC)
            review.version, review.updated_at = 2, timestamp
            review.comment = "Параллельная правка"
            changing.commit()
            if expected == 1:
                with pytest.raises(ApiError) as caught:
                    future.result(timeout=10)
                assert caught.value.code == "REVIEW_VERSION_CONFLICT"
            else:
                result = future.result(timeout=10)
                assert isinstance(result, OwnReviewResponse)
                assert result.version == 3 and result.updated_at > timestamp
        finally:
            changing.rollback()
            event.remove(ctx.database.engine, "before_cursor_execute", at_review_lock)


def test_administrators_moderating_each_others_reviews_do_not_deadlock(
    review_context: ReviewContext,
) -> None:
    ctx = review_context
    with ctx.database.sessions.begin() as session:
        session.get_one(User, ctx.author.user.id).role = UserRole.ADMIN
    ctx.sign_in(ctx.admin)
    created = ctx.catalog.client.post(
        f"/api/v1/products/{ctx.product_id}/reviews",
        json={"rating": 5},
        headers=ctx.catalog.headers,
    )
    assert created.status_code == 201, created.text
    second_id = created.json()["id"]
    results = compete(
        ctx,
        lambda: command(ctx, "hide", ctx.author.token, review_id=second_id),
        lambda: command(ctx, "hide", ctx.admin.token),
        table="product_reviews",
    )
    assert all(
        isinstance(result, AdminReviewResponse) and result.version == 2 for result in results
    )


def test_moderation_never_locks_the_foreign_author_after_the_review(
    review_context: ReviewContext,
) -> None:
    ctx = review_context
    with ctx.database.sessions() as changing, ThreadPoolExecutor(max_workers=1) as pool:
        changing.scalar(select(User).where(User.id == ctx.author.user.id).with_for_update())
        try:
            result = pool.submit(command, ctx, "hide", ctx.admin.token).result(timeout=8)
            assert isinstance(result, AdminReviewResponse) and result.is_hidden
        finally:
            changing.rollback()


def test_product_deletion_and_review_change_follow_the_same_lock_order(
    review_context: ReviewContext,
) -> None:
    ctx = review_context

    def remove_product() -> None:
        with ctx.database.sessions() as session:
            session.execute(text("SET LOCAL lock_timeout = '5s'"))
            staff_product_deletion.delete_product(
                session, ctx.catalog.actor.token, ctx.product_id, ctx.catalog.settings
            )

    results = compete(
        ctx, lambda: command(ctx, "update", ctx.author.token), remove_product, table="products"
    )
    assert results[1] is None
    if isinstance(results[0], ApiError):
        assert results[0].code == "REVIEW_NOT_FOUND"
    else:
        assert isinstance(results[0], OwnReviewResponse)
    assert ctx.stored() is None
