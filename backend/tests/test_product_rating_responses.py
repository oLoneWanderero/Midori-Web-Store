"""Public product HTTP responses expose consistent aggregates without extra reads."""

from datetime import UTC, datetime
from decimal import Decimal
from typing import cast

import pytest
from fastapi import FastAPI
from review_test_helpers import ReviewContext, add_published_product, publish_review
from sqlalchemy import Select, event, literal, select

from app.models import Inventory, NetUnit, Product, ProductImage, ProductReview, ProductStatus, Sku
from app.services import products

pytestmark = pytest.mark.postgres


def assert_rating(ctx: ReviewContext, average: float | None, count: int) -> None:
    listed = ctx.catalog.client.get("/api/v1/products")
    detailed = ctx.catalog.client.get(f"/api/v1/products/{ctx.product_id}")
    assert listed.status_code == detailed.status_code == 200
    item = next(item for item in listed.json()["items"] if item["id"] == ctx.product_id)
    for body in (item, detailed.json()):
        assert body["rating_average"] == average
        assert body["rating_count"] == count
        assert type(body["rating_count"]) is int
        if average is not None:
            assert type(body["rating_average"]) in (int, float)


def test_summary_and_both_detail_addresses_share_rounding_counts_and_unrated_state(
    review_context: ReviewContext,
) -> None:
    ctx = review_context
    publish_review(ctx, ctx.other, ctx.product_id, rating=4)
    publish_review(ctx, ctx.admin, ctx.product_id, rating=4)
    publish_review(ctx, ctx.catalog.actor, ctx.product_id, rating=5)
    empty = add_published_product(ctx, "unrated-response")
    with ctx.database.sessions.begin() as session:
        product = session.get_one(Product, ctx.product_id)
        slug = product.slug
        session.add_all(
            ProductImage(product_id=product.id, url=f"/rating-{index}.jpg", position=index)
            for index in range(3)
        )
    ctx.sign_in(None)
    assert_rating(ctx, 4.3, 4)
    numeric = ctx.catalog.client.get(f"/api/v1/products/{ctx.product_id}")
    legacy = ctx.catalog.client.get(f"/api/v1/products/{slug}")
    assert numeric.json() == legacy.json()
    assert len(numeric.json()["images"]) == 3
    assert "Set-Cookie" not in numeric.headers
    listing = ctx.catalog.client.get("/api/v1/products").json()
    assert listing["total"] == 2 and len(listing["items"]) == 2
    empty_item = next(item for item in listing["items"] if item["id"] == empty)
    empty_detail = ctx.catalog.client.get(f"/api/v1/products/{empty}").json()
    for body in (empty_item, empty_detail):
        assert body["rating_average"] is None and body["rating_count"] == 0


def test_public_product_ratings_refresh_after_committed_author_and_moderator_commands(
    review_context: ReviewContext,
) -> None:
    ctx = review_context
    other = publish_review(ctx, ctx.other, ctx.product_id, rating=5)
    assert_rating(ctx, 4.5, 2)
    ctx.sign_in(ctx.author)
    updated = ctx.command("update", rating=1)
    assert updated.status_code == 200, updated.text
    assert_rating(ctx, 3, 2)
    ctx.sign_in(ctx.admin)
    assert ctx.command("hide", version=2, reason="Причина").status_code == 200
    assert_rating(ctx, 5, 1)
    assert ctx.command("restore", version=3).status_code == 200
    assert_rating(ctx, 3, 2)
    ctx.sign_in(ctx.author)
    assert ctx.command("delete", version=4).status_code == 204
    assert_rating(ctx, 5, 1)
    ctx.sign_in(ctx.other)
    removed = ctx.catalog.client.delete(
        f"/api/v1/reviews/{other['id']}", params={"version": 1}, headers=ctx.catalog.headers
    )
    assert removed.status_code == 204, removed.text
    assert_rating(ctx, None, 0)


def test_paginated_products_and_detail_each_use_one_query_regardless_of_item_count(
    review_context: ReviewContext,
) -> None:
    ctx = review_context
    with ctx.database.sessions.begin() as session:
        for index in range(13):
            session.add(
                Product(
                    name=f"Другой товар {index:02d}",
                    slug=f"rating-page-{index}",
                    category_id=ctx.catalog.category.id,
                    brand_id=ctx.catalog.brand.id,
                    country_of_origin="JP",
                    status=ProductStatus.PUBLISHED,
                    published_at=datetime.now(UTC),
                    sku=Sku(
                        sku=f"RATING-{index}",
                        price=Decimal("100"),
                        net_quantity=Decimal("1"),
                        net_unit=NetUnit.PCS,
                        inventory=Inventory(on_hand=1),
                    ),
                )
            )
    ctx.sign_in(None)
    engine = cast(FastAPI, ctx.catalog.client.app).state.database.engine
    statements: list[str] = []

    def record(*args: object) -> None:
        statements.append(str(args[2]))

    event.listen(engine, "before_cursor_execute", record)
    try:
        first = ctx.catalog.client.get("/api/v1/products").json()
        assert len(statements) == 1
        second = ctx.catalog.client.get("/api/v1/products", params={"page": 2}).json()
        assert len(statements) == 2
        detailed = ctx.catalog.client.get(f"/api/v1/products/{ctx.product_id}")
        assert detailed.status_code == 200 and len(statements) == 3
    finally:
        event.remove(engine, "before_cursor_execute", record)
    assert first["total"] == second["total"] == 14
    assert len(first["items"]) == 12 and len(second["items"]) == 2
    items = first["items"] + second["items"]
    assert len({item["id"] for item in items}) == 14
    for item in items:
        expected = (4, 1) if item["id"] == ctx.product_id else (None, 0)
        assert (item["rating_average"], item["rating_count"]) == expected


@pytest.mark.parametrize("endpoint", ["list", "id", "slug"])
def test_product_and_rating_fields_share_one_snapshot_during_a_concurrent_publication(
    review_context: ReviewContext, endpoint: str
) -> None:
    ctx = review_context
    with ctx.database.sessions() as session:
        slug = session.get_one(Product, ctx.product_id).slug
    path = {
        "list": "/api/v1/products",
        "id": f"/api/v1/products/{ctx.product_id}",
        "slug": f"/api/v1/products/{slug}",
    }[endpoint]
    ctx.sign_in(None)
    engine = cast(FastAPI, ctx.catalog.client.app).state.database.engine
    statements: list[str] = []

    def publish_after_read(*args: object) -> None:
        statements.append(str(args[2]))
        with ctx.database.sessions.begin() as session:
            session.add(
                ProductReview(product_id=ctx.product_id, user_id=ctx.other.user.id, rating=2)
            )

    event.listen(engine, "after_cursor_execute", publish_after_read)
    try:
        response = ctx.catalog.client.get(path)
    finally:
        event.remove(engine, "after_cursor_execute", publish_after_read)
    assert response.status_code == 200, response.text
    assert len(statements) == 1
    body = response.json()["items"][0] if endpoint == "list" else response.json()
    assert (body["rating_average"], body["rating_count"]) == (4, 1)
    assert_rating(ctx, 3, 2)


@pytest.mark.parametrize("endpoint", ["list", "detail"])
@pytest.mark.parametrize(
    ("average", "count"), [(None, 1), (Decimal("4"), 0), (Decimal("6"), 1), (Decimal("4"), 2**53)]
)
def test_invalid_aggregates_fail_safely_instead_of_returning_partial_products(
    review_context: ReviewContext,
    monkeypatch: pytest.MonkeyPatch,
    endpoint: str,
    average: Decimal | None,
    count: int,
) -> None:
    ctx = review_context

    def invalid_ratings(product_ids: Select[int] | None = None) -> Select[int, Decimal | None, int]:
        query = select(
            Product.id.label("product_id"),
            literal(average).label("rating_average"),
            literal(count).label("rating_count"),
        )
        return query.where(Product.id.in_(product_ids)) if product_ids is not None else query

    monkeypatch.setattr(products, "product_ratings_query", invalid_ratings)
    path = "/api/v1/products" if endpoint == "list" else f"/api/v1/products/{ctx.product_id}"
    response = ctx.catalog.client.get(path)
    assert response.status_code == 500, response.text
    body = response.json()
    assert body["error"]["code"] == "INTERNAL_ERROR"
    assert body["request_id"] == response.headers["X-Request-ID"]
    assert "rating_" not in response.text and "SELECT" not in response.text
    assert "items" not in body and "sku" not in body
