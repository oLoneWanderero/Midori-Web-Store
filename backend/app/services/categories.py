"""Read active category branches without exposing children of hidden parents."""

from collections.abc import Sequence

from sqlalchemy import Select, select
from sqlalchemy.orm import Session
from sqlalchemy.sql.selectable import CTE

from app.models import Category


def public_category_ids() -> CTE:
    """Use the same ancestor visibility rule for categories and product queries."""
    visible = (
        select(Category.id)
        .where(Category.parent_id.is_(None), Category.is_active.is_(True))
        .cte("visible_categories", recursive=True)
    )
    return visible.union_all(
        select(Category.id)
        .join(visible, Category.parent_id == visible.c.id)
        .where(Category.is_active.is_(True))
    )


def categories_query() -> Select[Category]:
    visible = public_category_ids()
    return (
        select(Category)
        .join(visible, Category.id == visible.c.id)
        .order_by(Category.sort_order, Category.id)
    )


def list_public_categories(session: Session) -> Sequence[Category]:
    return session.scalars(categories_query()).all()
