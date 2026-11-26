"""Account cleanup and catalog deletion serialize with live review operations."""

from collections.abc import Callable, Mapping
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier, Event

import pytest
from review_test_helpers import ReviewContext, add_published_product, publish_review, stored_reviews
from sqlalchemy import event, select, text

from app.core.errors import ApiError
from app.models import Product, ProductReview, User, UserSession
from app.schemas.product_review import (
    AdminReviewResponse,
    OwnReviewResponse,
    ReviewCreateRequest,
    ReviewUpdateRequest,
)
from app.services import (
    account_deletion,
    admin_users,
    product_reviews,
    review_changes,
    staff_product_deletion,
)

pytestmark = pytest.mark.postgres
PASSWORD = "test-password-123"


def remove_account(ctx: ReviewContext) -> None:
    with ctx.database.sessions() as session:
        session.execute(text("SET LOCAL lock_timeout = '5s'"))
        account_deletion.delete_account(session, ctx.author.token, password=PASSWORD)


def race(
    ctx: ReviewContext,
    first: Callable[[], object],
    second: Callable[[], object],
    *,
    table: str,
    target_user: int | None = None,
) -> list[object]:
    barrier = Barrier(2)

    def synchronize(*args: object) -> None:
        statement = str(args[2])
        if target_user is not None:
            parameters = args[3]
            if not isinstance(parameters, Mapping) or target_user not in parameters.values():
                return
        if f"FROM {table}" in statement and "FOR UPDATE" in statement:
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


@pytest.mark.parametrize("operation", ["publish", "edit", "delete"])
def test_account_deletion_cannot_leave_a_concurrently_created_or_edited_review(
    review_context: ReviewContext, operation: str
) -> None:
    ctx = review_context
    product_id = add_published_product(ctx, "new-review")

    def mutate() -> object:
        with ctx.database.sessions() as session:
            session.execute(text("SET LOCAL lock_timeout = '5s'"))
            if operation == "publish":
                return product_reviews.create_review(
                    session, ctx.author.token, product_id, ReviewCreateRequest(rating=5)
                )
            if operation == "edit":
                return review_changes.update_review(
                    session,
                    ctx.author.token,
                    ctx.review_id,
                    ReviewUpdateRequest(version=1, rating=1),
                )
            review_changes.delete_review(session, ctx.author.token, ctx.review_id, 1)
            return None

    results = race(ctx, lambda: remove_account(ctx), mutate, table="users")
    assert results[0] is None
    if isinstance(results[1], ApiError):
        assert results[1].code == "AUTH_REQUIRED"
    elif operation != "delete":
        assert isinstance(results[1], OwnReviewResponse)
    assert stored_reviews(ctx) == []
    with ctx.database.sessions() as session:
        assert session.get_one(User, ctx.author.user.id).deleted_at is not None


@pytest.mark.parametrize("restore", [False, True])
def test_moderation_and_account_deletion_do_not_deadlock_or_resurrect_reviews(
    review_context: ReviewContext, restore: bool
) -> None:
    ctx = review_context
    version = 1
    if restore:
        ctx.sign_in(ctx.admin)
        assert ctx.command("hide", reason="Причина скрытия").status_code == 200
        version = 2

    def moderate() -> object:
        with ctx.database.sessions() as session:
            session.execute(text("SET LOCAL lock_timeout = '5s'"))
            return review_changes.change_visibility(
                session,
                ctx.admin.token,
                ctx.review_id,
                version,
                reason=None if restore else "Причина скрытия",
            )

    results = race(ctx, lambda: remove_account(ctx), moderate, table="product_reviews")
    assert results[0] is None
    if isinstance(results[1], ApiError):
        assert results[1].code == "REVIEW_NOT_FOUND"
    else:
        assert isinstance(results[1], AdminReviewResponse)
    assert stored_reviews(ctx) == []
    ctx.sign_in(ctx.admin)
    assert ctx.catalog.client.get(f"/api/v1/admin/reviews/{ctx.review_id}").status_code == 404


def test_actual_account_blocking_and_publication_keep_committed_reviews(
    review_context: ReviewContext,
) -> None:
    ctx = review_context
    product_id = add_published_product(ctx, "blocking")

    def block() -> object:
        with ctx.database.sessions() as session:
            session.execute(text("SET LOCAL lock_timeout = '5s'"))
            return admin_users.change_blocking(
                session, ctx.admin.token, ctx.author.user.id, blocked=True
            )

    def publish() -> object:
        with ctx.database.sessions() as session:
            session.execute(text("SET LOCAL lock_timeout = '5s'"))
            return product_reviews.create_review(
                session, ctx.author.token, product_id, ReviewCreateRequest(rating=5)
            )

    results = race(ctx, block, publish, table="users", target_user=ctx.author.user.id)
    assert not isinstance(results[0], ApiError)
    if isinstance(results[1], ApiError):
        assert results[1].code == "AUTH_REQUIRED"
        assert len(stored_reviews(ctx)) == 1
    else:
        assert isinstance(results[1], OwnReviewResponse)
        assert len(stored_reviews(ctx)) == 2
    assert ctx.public()["items"][0]["id"] == ctx.review_id
    with ctx.database.sessions() as session:
        assert session.get_one(User, ctx.author.user.id).is_blocked
        assert (
            session.scalar(select(UserSession.id).where(UserSession.user_id == ctx.author.user.id))
            is None
        )


def test_account_and_product_deletion_preserve_unrelated_reviews(
    review_context: ReviewContext,
) -> None:
    ctx = review_context
    other_product = add_published_product(ctx, "survives")
    publish_review(ctx, ctx.author, other_product)
    publish_review(ctx, ctx.other, ctx.product_id)
    retained = publish_review(ctx, ctx.other, other_product, comment="Сохраняется")
    before = next(row for row in stored_reviews(ctx) if row["id"] == retained["id"])

    def remove_product() -> None:
        with ctx.database.sessions() as session:
            session.execute(text("SET LOCAL lock_timeout = '5s'"))
            staff_product_deletion.delete_product(
                session, ctx.catalog.actor.token, ctx.product_id, ctx.catalog.settings
            )

    results = race(ctx, lambda: remove_account(ctx), remove_product, table="product_reviews")
    assert results == [None, None]
    assert stored_reviews(ctx) == [before]
    with ctx.database.sessions() as session:
        assert session.get_one(User, ctx.author.user.id).deleted_at is not None
        assert session.get(Product, ctx.product_id) is None
        assert session.get(Product, other_product) is not None


@pytest.mark.parametrize("writer", ["edit", "delete"])
def test_cleanup_waits_for_a_review_writer_then_removes_all_remaining_authored_reviews(
    review_context: ReviewContext, writer: str
) -> None:
    ctx = review_context
    second = add_published_product(ctx, "second")
    publish_review(ctx, ctx.author, second)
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
            future = pool.submit(remove_account, ctx)
            assert reached_lock.wait(timeout=5)
            if writer == "edit":
                review.version, review.comment = 2, "Последняя правка"
            else:
                changing.delete(review)
            changing.commit()
            assert future.result(timeout=15) is None
        finally:
            changing.rollback()
            event.remove(ctx.database.engine, "before_cursor_execute", at_review_lock)
    assert stored_reviews(ctx) == []
