"""Administration fixtures sharing the existing catalog and authenticated client."""

from typing import Any

import pytest
from catalog_test_helpers import CatalogContext
from sqlalchemy import select, update

from app.models import Category, Order, OrderItem, OrderStatusHistory, User, UserRole, UserSession


@pytest.fixture
def admin_catalog(staff_catalog: CatalogContext) -> CatalogContext:
    with staff_catalog.database.sessions.begin() as session:
        session.execute(
            update(User).where(User.id == staff_catalog.actor.user.id).values(role=UserRole.ADMIN)
        )
    return staff_catalog


def input_category(slug: str = "new-category", parent_id: int | None = None) -> dict[str, Any]:
    return {"name": "Новая категория", "slug": slug, "description": None, "parent_id": parent_id}


def state(ctx: CatalogContext) -> list[Any]:
    with ctx.database.engine.connect() as connection:
        return ctx.state() + [
            connection.execute(select(model.__table__).order_by(*model.__table__.primary_key)).all()
            for model in (Category, User, UserSession, Order, OrderItem, OrderStatusHistory)
        ]
