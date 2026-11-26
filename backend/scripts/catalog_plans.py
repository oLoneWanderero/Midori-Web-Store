"""Explain real API statements on a dedicated empty PostgreSQL test database."""

import json
import os
import sys
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from alembic import command
from alembic.config import Config
from sqlalchemy import Select, create_engine, func, insert, inspect, select, text
from sqlalchemy.orm import Session

from app.core.passwords import hash_password
from app.models import Product, ProductReview, User, UserRole
from app.schemas.product import ProductQuery
from app.services.catalog_seed import seed_catalog
from app.services.categories import categories_query
from app.services.product_ratings import product_ratings_query
from app.services.products import (
    product_detail_query,
    product_filters_query,
    product_page_query,
    public_product_query,
)

PRODUCT_COUNT = 10_000
AUTHOR_COUNT = 512


def seed_ratings(session: Session) -> None:
    """Only called after the empty-test-database guard; never creates login sessions."""
    password_hash = hash_password("temporary-rating-plans-only")
    timestamp = datetime(2026, 11, 1, tzinfo=UTC)
    authors = [
        User(
            name=f"Автор планов {index:03d}",
            email=f"plan-author-{index:03d}@example.com",
            password_hash=password_hash,
            is_blocked=index % 10 == 0 or index % 25 == 0,
            deleted_at=timestamp if index % 25 == 0 else None,
        )
        for index in range(AUTHOR_COUNT)
    ]
    moderator = User(
        name="Модератор планов",
        email="plan-moderator@example.com",
        password_hash=password_hash,
        role=UserRole.ADMIN,
    )
    session.add_all([*authors, moderator])
    session.flush()
    reviews: list[dict[str, Any]] = []
    for product_id in session.scalars(select(Product.id).order_by(Product.id)):
        if product_id % 10 in (7, 8):
            continue
        if product_id % 100 == 0:
            count = 200
        elif product_id % 10 == 9:
            count = 3
        else:
            count = 2 * (product_id % 5 + 1)
        for position in range(count):
            hidden = product_id % 10 == 9 or (product_id + position) % 5 == 0
            reviews.append(
                {
                    "product_id": product_id,
                    "user_id": authors[(product_id * 37 + position) % AUTHOR_COUNT].id,
                    "rating": 1 + (product_id // 10 + position // 3) % 5,
                    "comment": "Комментарий для проверки плана запроса. " * 4
                    if position % 2
                    else None,
                    "is_hidden": hidden,
                    "hidden_reason": "Тестовое скрытие" if hidden else None,
                    "hidden_at": timestamp if hidden else None,
                    "hidden_by": moderator.id if hidden else None,
                }
            )
    for start in range(0, len(reviews), 5000):
        session.execute(insert(ProductReview), reviews[start : start + 5000])
    session.commit()


def dataset_summary(session: Session) -> dict[str, int]:
    public = public_product_query().with_only_columns(Product.id).subquery()
    aggregates = product_ratings_query().subquery()
    reviewed = select(ProductReview.product_id).distinct().subquery()
    hidden_only = (
        select(ProductReview.product_id)
        .group_by(ProductReview.product_id)
        .having(func.bool_and(ProductReview.is_hidden))
        .subquery()
    )
    per_product = (
        select(func.count().label("reviews"))
        .select_from(ProductReview)
        .group_by(ProductReview.product_id)
        .subquery()
    )
    eligible = (
        select(ProductReview.id)
        .join(User, User.id == ProductReview.user_id)
        .where(ProductReview.is_hidden.is_(False), User.deleted_at.is_(None))
        .subquery()
    )
    statements = {
        "public_products": select(func.count()).select_from(public),
        "users": select(func.count()).select_from(User),
        "deleted_authors": select(func.count())
        .select_from(User)
        .where(User.deleted_at.is_not(None)),
        "blocked_active_authors": select(func.count())
        .select_from(User)
        .where(User.is_blocked.is_(True), User.deleted_at.is_(None)),
        "reviews": select(func.count()).select_from(ProductReview),
        "hidden_reviews": select(func.count())
        .select_from(ProductReview)
        .where(ProductReview.is_hidden.is_(True)),
        "textless_reviews": select(func.count())
        .select_from(ProductReview)
        .where(ProductReview.comment.is_(None)),
        "eligible_reviews": select(func.count()).select_from(eligible),
        "rated_products": select(func.count()).select_from(aggregates),
        "products_without_reviews": select(func.count())
        .select_from(Product)
        .where(Product.id.not_in(select(reviewed.c.product_id))),
        "only_hidden_products": select(func.count()).select_from(hidden_only),
        "public_rated_products": select(func.count()).select_from(
            public.join(aggregates, public.c.id == aggregates.c.product_id)
        ),
        "max_reviews_per_product": select(func.max(per_product.c.reviews)),
    }
    return {name: session.execute(statement).scalar_one() for name, statement in statements.items()}


def scan_summary(plan: dict[str, Any]) -> list[str]:
    scans = set()
    if "Relation Name" in plan or "Index Name" in plan:
        description = str(plan["Node Type"])
        if "Relation Name" in plan:
            description += f" {plan['Relation Name']}"
        if "Index Name" in plan:
            description += f" ({plan['Index Name']})"
        scans.add(description)
    for child in plan.get("Plans", []):
        scans.update(scan_summary(child))
    return sorted(scans)


def statements() -> dict[str, Select[Any]]:
    return {
        "categories": categories_query(),
        "catalog_first_page": product_page_query(ProductQuery()),
        "category_descendants": product_page_query(ProductQuery(category="demo-care")),
        "combined_filters": product_page_query(
            ProductQuery(
                category="demo-care",
                brand="demo-aki",
                country="JP",
                price_min="300",
                price_max="2000",
                in_stock=True,
                sort="price_asc",
            )
        ),
        "cyrillic_search": product_page_query(ProductQuery(q="ПЕНКА")),
        "price_desc": product_page_query(ProductQuery(sort="price_desc")),
        "newest": product_page_query(ProductQuery(sort="newest")),
        "deep_page": product_page_query(ProductQuery(page=500)),
        "filters": product_filters_query(),
        "detail": product_detail_query("demo-product-000002"),
        "missing_detail": product_detail_query("demo-missing-product"),
        "numeric_detail": product_detail_query("2"),
        "rating_desc": product_page_query(ProductQuery(sort="rating_desc")),
        "rating_asc": product_page_query(ProductQuery(sort="rating_asc")),
        "rating_minimum": product_page_query(ProductQuery(rating_min="4.5", sort="rating_desc")),
        "rated_only": product_page_query(ProductQuery(rating_min="1", sort="rating_asc")),
        "rating_deep_page": product_page_query(ProductQuery(sort="rating_desc", page=500)),
        "rating_combined": product_page_query(
            ProductQuery(
                category="demo-care",
                brand="demo-aki",
                country="JP",
                price_min="300",
                price_max="2000",
                in_stock=True,
                rating_min="3.5",
                sort="rating_desc",
            )
        ),
    }


def main() -> int:
    url = os.environ.get("TEST_DATABASE_URL")
    if not url:
        print("Use check_postgres.py --postgres-bin PATH --catalog-plans.", file=sys.stderr)
        return 1
    engine = create_engine(url, hide_parameters=True)
    try:
        # Never apply migrations, seed or ANALYZE an already populated database.
        with engine.begin() as connection:
            if inspect(connection).get_table_names():
                print("Query plan checks require an empty test database.", file=sys.stderr)
                return 1
            config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
            config.attributes["connection"] = connection
            command.upgrade(config, "head")
        with Session(engine) as session:
            result = seed_catalog(session, product_count=PRODUCT_COUNT)
            assert result.created == PRODUCT_COUNT
            seed_ratings(session)
            data = dataset_summary(session)
        with engine.begin() as connection:
            for table in (
                "categories",
                "brands",
                "products",
                "skus",
                "inventory",
                "product_images",
                "users",
                "product_reviews",
            ):
                connection.execute(text(f"ANALYZE {table}"))

        report: dict[str, Any] = {"products": PRODUCT_COUNT, "ratings_data": data, "queries": {}}
        with engine.connect() as connection:
            connection.execute(text("SET TRANSACTION READ ONLY"))
            report["postgres_version"] = connection.scalar(text("SHOW server_version"))
            report["review_indexes"] = [
                {"name": index["name"], "columns": index["column_names"], "unique": index["unique"]}
                for index in inspect(connection).get_indexes("product_reviews")
            ]
            for name, statement in statements().items():
                # Only SQLAlchemy-built SELECT statements with fixed fixture values reach EXPLAIN.
                compiled = statement.compile(engine, compile_kwargs={"literal_binds": True})
                plan = connection.exec_driver_sql(
                    f"EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) {compiled}"
                ).scalar_one()[0]
                report["queries"][name] = {
                    "execution_ms": plan["Execution Time"],
                    "planning_ms": plan["Planning Time"],
                    "rows": plan["Plan"]["Actual Rows"],
                    "shared_hit_blocks": plan["Plan"].get("Shared Hit Blocks", 0),
                    "shared_read_blocks": plan["Plan"].get("Shared Read Blocks", 0),
                    "temp_written_blocks": plan["Plan"].get("Temp Written Blocks", 0),
                    "scans": scan_summary(plan["Plan"]),
                    "plan": plan,
                }
        # No timing threshold: machine load and PostgreSQL planner choices vary.
        print(json.dumps(report, indent=2))
        return 0
    finally:
        engine.dispose()


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as error:
        print(f"Catalog plan checks failed ({type(error).__name__}).", file=sys.stderr)
        raise SystemExit(1) from None
