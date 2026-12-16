"""Versioned author changes and administrative moderation, committed atomically."""

from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import ApiError
from app.models import Product, ProductReview, User, UserRole
from app.schemas.product_review import AdminReviewResponse, OwnReviewResponse, ReviewUpdateRequest
from app.services.auth import current_user
from app.services.product_reviews import get_admin_review, own_review_response


@contextmanager
def review_change(session: Session) -> Iterator[None]:
    try:
        yield
        session.commit()
    except Exception:
        session.rollback()
        raise


def missing_review() -> ApiError:
    return ApiError(404, "REVIEW_NOT_FOUND", "Отзыв не найден.")


def version_conflict() -> ApiError:
    return ApiError(409, "REVIEW_VERSION_CONFLICT", "Отзыв изменился. Обновите данные.")


def lock_review(session: Session, review_id: int, *, author_id: int | None = None) -> ProductReview:
    query = (
        select(ProductReview)
        .join(User, User.id == ProductReview.user_id)
        .where(ProductReview.id == review_id, User.deleted_at.is_(None))
    )
    if author_id is not None:
        query = query.where(ProductReview.user_id == author_id)
    product_id = session.scalar(query.with_only_columns(ProductReview.product_id))
    if product_id is None:
        raise missing_review()
    # Product deletion locks the product before cascading to reviews. Personal edits
    # require existence, not public visibility, and need no SKU or inventory locks.
    product = session.scalar(
        select(Product.id).where(Product.id == product_id).with_for_update(read=True)
    )
    if product is None:
        raise missing_review()
    review = session.scalar(
        query.where(ProductReview.product_id == product_id)
        .with_for_update(of=ProductReview)
        .execution_options(populate_existing=True)
    )
    if review is None:
        raise missing_review()
    # Never lock a foreign author after the review: account deletion uses the reverse order.
    if session.scalar(select(User.deleted_at).where(User.id == review.user_id)) is not None:
        raise missing_review()
    return review


def require_version(review: ProductReview, expected: int) -> None:
    if review.version != expected:
        raise version_conflict()


def mark_changed(review: ProductReview) -> datetime:
    if review.version == 2**53 - 1:
        raise version_conflict()
    review.version += 1
    # Transaction-start time may predate a writer we waited for; timestamp after the row lock.
    review.updated_at = datetime.now(UTC)
    return review.updated_at


def update_review(
    session: Session, token: str | None, review_id: int, data: ReviewUpdateRequest
) -> OwnReviewResponse:
    with review_change(session):
        actor = current_user(session, token, lock=True)
        review = lock_review(session, review_id, author_id=actor.id)
        require_version(review, data.version)
        if (review.rating, review.comment) != (data.rating, data.comment):
            mark_changed(review)
            review.rating, review.comment = data.rating, data.comment
            session.flush()
        response = own_review_response(review, actor)
    return response


def delete_review(session: Session, token: str | None, review_id: int, version: int) -> None:
    with review_change(session):
        actor = current_user(session, token, lock=True)
        review = lock_review(session, review_id, author_id=actor.id)
        require_version(review, version)
        session.delete(review)
        session.flush()


def change_visibility(
    session: Session, token: str | None, review_id: int, version: int, *, reason: str | None
) -> AdminReviewResponse:
    with review_change(session):
        actor = current_user(session, token, lock=True)
        if actor.role is not UserRole.ADMIN:
            raise ApiError(403, "FORBIDDEN", "Недостаточно прав для выполнения операции.")
        review = lock_review(session, review_id)
        require_version(review, version)
        hidden = reason is not None
        if review.is_hidden != hidden or review.hidden_reason != reason:
            changed_at = mark_changed(review)
            review.is_hidden, review.hidden_reason = hidden, reason
            review.hidden_at = changed_at if hidden else None
            review.hidden_by = actor.id if hidden else None
            session.flush()
        response = get_admin_review(session, review_id)
    return response
