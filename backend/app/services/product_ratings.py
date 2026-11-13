"""Aggregate eligible reviews without rounding values used for catalog comparisons."""

from decimal import ROUND_HALF_UP, Decimal

from sqlalchemy import Select, func, select

from app.models import ProductReview, User


def product_ratings_query(product_ids: Select[int] | None = None) -> Select[int, Decimal, int]:
    """Return one row per rated product; an outer join preserves unrated products."""
    query = (
        select(
            ProductReview.product_id,
            func.avg(ProductReview.rating).label("rating_average"),
            func.count(ProductReview.id).label("rating_count"),
        )
        .join(User, User.id == ProductReview.user_id)
        .where(ProductReview.is_hidden.is_(False), User.deleted_at.is_(None))
        .group_by(ProductReview.product_id)
    )
    if product_ids is not None:
        query = query.where(ProductReview.product_id.in_(product_ids))
    return query


def round_rating_average(average: Decimal | None) -> Decimal | None:
    """Round only the displayed value, retaining Decimal arithmetic until serialization."""
    return average.quantize(Decimal("0.1"), rounding=ROUND_HALF_UP) if average is not None else None
