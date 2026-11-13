"""Rating conditions and ordering operate on the whole matching PostgreSQL catalog."""

from datetime import UTC, datetime
from decimal import Decimal
from typing import Any, cast

import pytest
from catalog_test_helpers import CatalogContext
from fastapi import FastAPI
from review_test_helpers import ReviewContext, add_published_product, publish_review
from sqlalchemy import event

from app.models import (
    Brand,
    Category,
    Inventory,
    NetUnit,
    Product,
    ProductReview,
    ProductStatus,
    Sku,
    User,
)

pytestmark = pytest.mark.postgres


def seed_products(ctx: CatalogContext, scores: list[list[int]]) -> list[int]:
    ids: list[int] = []
    with ctx.database.sessions.begin() as session:
        authors = [
            User(
                name=f"Автор {index}",
                email=f"rating-filter-{index}@example.com",
                password_hash=ctx.actor.user.password_hash,
            )
            for index in range(max(map(len, scores), default=0))
        ]
        session.add_all(authors)
        session.flush()
        for index, values in enumerate(scores):
            product = Product(
                name=f"Товар {index:02d}",
                slug=f"rating-filter-{index}",
                category_id=ctx.category.id,
                brand_id=ctx.brand.id,
                country_of_origin="JP",
                status=ProductStatus.PUBLISHED,
                published_at=datetime.now(UTC),
                sku=Sku(
                    sku=f"FILTER-{index}",
                    price=Decimal("100"),
                    net_quantity=Decimal("1"),
                    net_unit=NetUnit.PCS,
                    inventory=Inventory(on_hand=5),
                ),
            )
            session.add(product)
            session.flush()
            ids.append(product.id)
            session.add_all(
                ProductReview(product_id=product.id, user_id=authors[position].id, rating=value)
                for position, value in enumerate(values)
            )
    return ids


def page(ctx: CatalogContext, **params: str) -> dict[str, Any]:
    response = ctx.client.get("/api/v1/products", params=params)
    assert response.status_code == 200, response.text
    result: dict[str, Any] = response.json()
    return result


def test_threshold_and_both_sorts_use_raw_averages_even_when_display_values_are_equal(
    staff_catalog: CatalogContext,
) -> None:
    ctx = staff_catalog
    ids = seed_products(ctx, [[4, 4, 4, 5], [4, 4, 5], [4, 5], [5], [], [1], [4] * 11 + [5] * 9])
    quarter, third, half, perfect, unrated, low, rounded_half = ids
    initial = page(ctx)
    assert [item["id"] for item in initial["items"]] == ids
    displayed = {item["id"]: item["rating_average"] for item in initial["items"]}
    assert displayed[quarter] == displayed[third] == 4.3
    assert displayed[half] == displayed[rounded_half] == 4.5
    for minimum, expected in (
        ("1", [quarter, third, half, perfect, low, rounded_half]),
        ("4.3", [third, half, perfect, rounded_half]),
        ("4.5", [half, perfect]),
        ("5.0", [perfect]),
    ):
        result = page(ctx, rating_min=minimum)
        assert result["total"] == len(expected)
        assert [item["id"] for item in result["items"]] == expected
    for sort, expected in (
        ("rating_asc", [low, quarter, third, rounded_half, half, perfect, unrated]),
        ("rating_desc", [perfect, half, rounded_half, third, quarter, low, unrated]),
    ):
        result = page(ctx, sort=sort)
        assert result["total"] == len(ids)
        assert [item["id"] for item in result["items"]] == expected


@pytest.mark.parametrize("sort", ["rating_asc", "rating_desc"])
def test_rating_filter_runs_before_total_and_pagination_and_preserves_empty_pages(
    staff_catalog: CatalogContext, sort: str
) -> None:
    ctx = staff_catalog
    ids = seed_products(ctx, [[1]] * 13 + [[5]] * 13 + [[]])
    qualifying = ids[13:26]
    collected: list[int] = []
    for number, expected in ((1, qualifying[:12]), (2, qualifying[12:])):
        result = page(ctx, rating_min="4.5", sort=sort, page=str(number))
        assert result["total"] == 13 and result["page_size"] == 12
        assert result["page"] == number
        received = [item["id"] for item in result["items"]]
        assert received == expected
        collected.extend(received)
    assert collected == qualifying and len(set(collected)) == 13
    for number in (3, 2**53 - 1):
        assert page(ctx, rating_min="4.5", sort=sort, page=str(number)) == {
            "items": [],
            "total": 13,
            "page": number,
            "page_size": 12,
        }
    assert page(ctx, sort=sort)["total"] == 27


def test_rating_combines_with_search_category_branch_brand_country_price_stock_and_visibility(
    staff_catalog: CatalogContext,
) -> None:
    ctx = staff_catalog
    ids = seed_products(ctx, [[5]] * 9 + [[4]])
    with ctx.database.sessions.begin() as session:
        child = Category(parent_id=ctx.category.id, name="Чай", slug="tea")
        other_category = Category(name="Другое", slug="other")
        other_brand = Brand(name="Другой бренд", slug="other-brand")
        session.add_all([child, other_category, other_brand])
        session.flush()
        products = [session.get_one(Product, product_id) for product_id in ids]
        for product in products:
            product.name = "Чай"
            product.category_id = child.id
            product.country_of_origin = "KR"
        products[1].sku.price = Decimal("99.99")
        products[2].sku.price = Decimal("100.01")
        products[3].country_of_origin = "JP"
        products[4].brand_id = other_brand.id
        products[5].category_id = other_category.id
        products[6].name = "Кофе"
        products[7].sku.inventory.reserved = 5
        products[8].status = ProductStatus.ARCHIVED
    result = page(
        ctx,
        rating_min="4.5",
        sort="rating_desc",
        category=ctx.category.slug,
        q="чай",
        brand=ctx.brand.slug,
        country="KR",
        price_min="100",
        price_max="100",
        in_stock="true",
    )
    assert result["total"] == 1
    assert [item["id"] for item in result["items"]] == [ids[0]]
    assert result["items"][0]["rating_average"] == 5


def test_filtered_total_page_and_ratings_share_a_snapshot_during_a_concurrent_score_change(
    review_context: ReviewContext,
) -> None:
    ctx = review_context
    second = add_published_product(ctx, "qualifying")
    publish_review(ctx, ctx.other, second, rating=5)
    ctx.sign_in(None)
    engine = cast(FastAPI, ctx.catalog.client.app).state.database.engine
    statements: list[str] = []

    def qualify_after_read(*args: object) -> None:
        statements.append(str(args[2]))
        with ctx.database.sessions.begin() as session:
            session.get_one(ProductReview, ctx.review_id).rating = 5

    event.listen(engine, "after_cursor_execute", qualify_after_read)
    try:
        response = ctx.catalog.client.get(
            "/api/v1/products", params={"rating_min": "4.5", "sort": "rating_desc"}
        )
    finally:
        event.remove(engine, "after_cursor_execute", qualify_after_read)
    assert response.status_code == 200, response.text
    assert len(statements) == 1
    result = response.json()
    assert result["total"] == 1 and [item["id"] for item in result["items"]] == [second]
    current = page(ctx.catalog, rating_min="4.5", sort="rating_desc")
    assert current["total"] == 2
    assert [item["id"] for item in current["items"]] == [ctx.product_id, second]


@pytest.mark.parametrize("sort", ["rating_asc", "rating_desc"])
@pytest.mark.parametrize("minimum", [None, "4"])
def test_equal_raw_ratings_and_unrated_tail_keep_id_order_across_page_boundaries(
    staff_catalog: CatalogContext, sort: str, minimum: str | None
) -> None:
    ctx = staff_catalog
    patterns: tuple[list[int], ...] = ([], [4], [3, 5])
    scores = [patterns[index % 3] for index in range(39)]
    ids = seed_products(ctx, scores)
    with ctx.database.sessions.begin() as session:
        for index, product_id in enumerate(ids):
            # Name, review count and publication time must not become rating tie-breakers.
            product = session.get_one(Product, product_id)
            product.name = f"Название {(index * 17) % 39:02d}"
            product.published_at = datetime(2026, 1, 1, 0, 0, (index * 11) % 39, tzinfo=UTC)
    rated = [product_id for product_id, values in zip(ids, scores, strict=True) if values]
    unrated = [product_id for product_id, values in zip(ids, scores, strict=True) if not values]
    expected = rated if minimum is not None else rated + unrated
    params = {"sort": sort}
    if minimum is not None:
        params["rating_min"] = minimum
    for _ in range(2):
        received: list[int] = []
        for number in range(1, (len(expected) + 11) // 12 + 1):
            result = page(ctx, **params, page=str(number))
            assert result["total"] == len(expected)
            assert result["page"] == number
            batch = [item["id"] for item in result["items"]]
            assert batch == expected[(number - 1) * 12 : number * 12]
            received.extend(batch)
        assert received == expected and len(set(received)) == len(expected)
