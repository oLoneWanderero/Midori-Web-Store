"""Publish reviews transactionally and read explicit fields in consistent SQL snapshots."""

from typing import Any

from sqlalchemy import ColumnElement, Select, func, select, true
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from sqlalchemy.sql.selectable import CTE

from app.core.errors import ApiError
from app.models import Product, ProductReview, Sku, User
from app.schemas.product_review import (
    AdminReviewQuery,
    AdminReviewResponse,
    OwnReviewEnvelope,
    OwnReviewResponse,
    PublicReviewResponse,
    ReviewCreateRequest,
    ReviewPage,
    ReviewPageQuery,
)
from app.services.auth import current_user
from app.services.cart_availability import lock_catalog_item
from app.services.products import public_product_query


def already_exists() -> ApiError:
    return ApiError(409, "REVIEW_ALREADY_EXISTS", "Вы уже оставили отзыв об этом товаре.")


def own_review_response(review: ProductReview, author: User) -> OwnReviewResponse:
    return OwnReviewResponse(
        id=review.id,
        product_id=review.product_id,
        rating=review.rating,
        comment=review.comment,
        author_name=author.name,
        version=review.version,
        is_hidden=review.is_hidden,
        hidden_reason=review.hidden_reason,
        created_at=review.created_at,
        updated_at=review.updated_at,
    )


def lock_visible_product(session: Session, product_id: int) -> None:
    # Stabilize the product before choosing its SKU, preserving catalog lock order.
    product = session.scalar(
        select(Product.id).where(Product.id == product_id).with_for_update(read=True)
    )
    sku_id = session.scalar(select(Sku.id).where(Sku.product_id == product_id))
    if product is None or sku_id is None:
        raise ApiError(404, "PRODUCT_NOT_FOUND", "Товар не найден.")
    try:
        lock_catalog_item(session, sku_id)
    except ApiError as error:
        if error.code == "SKU_UNAVAILABLE":
            raise ApiError(404, "PRODUCT_NOT_FOUND", "Товар не найден.") from None
        raise
    # Recheck after waiting for writers. Stock may be zero; visibility must remain stable.
    visible = session.scalar(
        public_product_query()
        .with_only_columns(Product.id)
        .where(Product.id == product_id, Sku.id == sku_id)
    )
    if visible is None:
        raise ApiError(404, "PRODUCT_NOT_FOUND", "Товар не найден.")


def create_review(
    session: Session, token: str | None, product_id: int, data: ReviewCreateRequest
) -> OwnReviewResponse:
    try:
        author = current_user(session, token, lock=True)
        lock_visible_product(session, product_id)
        existing = session.scalar(
            select(ProductReview.id).where(
                ProductReview.product_id == product_id, ProductReview.user_id == author.id
            )
        )
        if existing is not None:
            raise already_exists()
        review = ProductReview(
            product_id=product_id, user_id=author.id, rating=data.rating, comment=data.comment
        )
        session.add(review)
        session.flush()
        response = own_review_response(review, author)
        session.commit()
        return response
    except IntegrityError as error:
        session.rollback()
        constraint = getattr(getattr(error.orig, "diag", None), "constraint_name", None)
        if constraint == "uq_product_reviews_product_user":
            raise already_exists() from None
        raise
    except Exception:
        session.rollback()
        raise


def public_columns() -> tuple[ColumnElement[Any], ...]:
    return (
        ProductReview.id.label("id"),
        ProductReview.rating.label("rating"),
        ProductReview.comment.label("comment"),
        User.name.label("author_name"),
        ProductReview.created_at.label("created_at"),
        ProductReview.updated_at.label("updated_at"),
    )


def own_columns() -> tuple[ColumnElement[Any], ...]:
    return (
        *public_columns(),
        ProductReview.product_id.label("product_id"),
        ProductReview.version.label("version"),
        ProductReview.is_hidden.label("is_hidden"),
        ProductReview.hidden_reason.label("hidden_reason"),
    )


def admin_review_query() -> Select[Any]:
    return (
        select(
            *own_columns(),
            ProductReview.user_id.label("author_id"),
            Product.name.label("product_name"),
            Product.slug.label("product_slug"),
            ProductReview.hidden_at.label("hidden_at"),
            ProductReview.hidden_by.label("hidden_by"),
        )
        .select_from(ProductReview)
        .join(User, User.id == ProductReview.user_id)
        .join(Product, Product.id == ProductReview.product_id)
        .where(User.deleted_at.is_(None))
    )


def visible_product(product_id: int) -> CTE:
    return (
        public_product_query()
        .with_only_columns(Product.id)
        .where(Product.id == product_id)
        .cte("review_visible_product")
    )


def review_page_query(
    source: Select[Any], filters: ReviewPageQuery, *, product: CTE | None = None
) -> Select[Any]:
    matching = source.cte("matching_reviews")
    page = (
        select(matching)
        .order_by(matching.c.created_at.desc(), matching.c.id.desc())
        .limit(filters.page_size)
        .offset((filters.page - 1) * filters.page_size)
        .cte("review_page")
    )
    count = select(func.count().label("total")).select_from(matching).cte("review_count")
    root = count if product is None else product.join(count, true())
    # A missing public product yields no rows; an empty review page retains its total.
    return (
        select(page, count.c.total)
        .select_from(root.outerjoin(page, true()))
        .order_by(page.c.created_at.desc(), page.c.id.desc())
    )


def list_public_reviews(
    session: Session, product_id: int, filters: ReviewPageQuery
) -> ReviewPage[PublicReviewResponse]:
    product = visible_product(product_id)
    matching = (
        select(*public_columns())
        .select_from(ProductReview)
        .join(User, User.id == ProductReview.user_id)
        .join(product, product.c.id == ProductReview.product_id)
        .where(ProductReview.is_hidden.is_(False), User.deleted_at.is_(None))
    )
    rows = session.execute(review_page_query(matching, filters, product=product)).mappings().all()
    if not rows:
        raise ApiError(404, "PRODUCT_NOT_FOUND", "Товар не найден.")
    return ReviewPage[PublicReviewResponse](
        items=[PublicReviewResponse.model_validate(row) for row in rows if row["id"] is not None],
        total=rows[0]["total"],
        page=filters.page,
        page_size=filters.page_size,
    )


def get_own_review(session: Session, product_id: int, user_id: int) -> OwnReviewEnvelope:
    own = (
        select(*own_columns())
        .select_from(ProductReview)
        .join(User, User.id == ProductReview.user_id)
        .where(
            ProductReview.product_id == product_id,
            ProductReview.user_id == user_id,
            User.deleted_at.is_(None),
        )
        .cte("own_review")
    )
    visible = select(select(visible_product(product_id)).exists().label("product_visible")).cte(
        "review_visibility"
    )
    row = (
        session.execute(
            select(own, visible.c.product_visible).select_from(visible.outerjoin(own, true()))
        )
        .mappings()
        .one()
    )
    if row["id"] is not None:
        return OwnReviewEnvelope(review=OwnReviewResponse.model_validate(row))
    if not row["product_visible"]:
        raise ApiError(404, "PRODUCT_NOT_FOUND", "Товар не найден.")
    return OwnReviewEnvelope(review=None)


def list_admin_reviews(
    session: Session, filters: AdminReviewQuery
) -> ReviewPage[AdminReviewResponse]:
    matching = admin_review_query()
    if filters.product_id is not None:
        matching = matching.where(ProductReview.product_id == filters.product_id)
    if filters.is_hidden is not None:
        matching = matching.where(ProductReview.is_hidden == filters.is_hidden)
    rows = session.execute(review_page_query(matching, filters)).mappings().all()
    return ReviewPage[AdminReviewResponse](
        items=[AdminReviewResponse.model_validate(row) for row in rows if row["id"] is not None],
        total=rows[0]["total"],
        page=filters.page,
        page_size=filters.page_size,
    )


def get_admin_review(session: Session, review_id: int) -> AdminReviewResponse:
    row = (
        session.execute(admin_review_query().where(ProductReview.id == review_id))
        .mappings()
        .one_or_none()
    )
    if row is None:
        raise ApiError(404, "REVIEW_NOT_FOUND", "Отзыв не найден.")
    return AdminReviewResponse.model_validate(row)
