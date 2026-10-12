"""Explain real API statements on a dedicated empty PostgreSQL test database."""

import json
import os
import sys
from pathlib import Path
from typing import Any

from alembic import command
from alembic.config import Config
from sqlalchemy import Select, create_engine, inspect, text
from sqlalchemy.orm import Session

from app.schemas.product import ProductQuery
from app.services.catalog_seed import seed_catalog
from app.services.categories import categories_query
from app.services.products import (
    product_detail_query,
    product_filters_query,
    product_page_query,
)

PRODUCT_COUNT = 10_000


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
        with engine.begin() as connection:
            for table in (
                "categories",
                "brands",
                "products",
                "skus",
                "inventory",
                "product_images",
            ):
                connection.execute(text(f"ANALYZE {table}"))

        report: dict[str, Any] = {"products": PRODUCT_COUNT, "queries": {}}
        with engine.connect() as connection:
            connection.execute(text("SET TRANSACTION READ ONLY"))
            report["postgres_version"] = connection.scalar(text("SHOW server_version"))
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
