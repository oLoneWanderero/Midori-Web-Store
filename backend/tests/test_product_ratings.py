"""Real PostgreSQL aggregates follow review eligibility and committed changes."""

from datetime import UTC, datetime
from decimal import Decimal, localcontext

import pytest
from review_test_helpers import ReviewContext, add_published_product, publish_review
from sqlalchemy import delete, event, func, select

from app.models import Brand, Category, Product, ProductReview, ProductStatus, User, UserRole
from app.services.product_ratings import product_ratings_query, round_rating_average


def ratings(ctx: ReviewContext) -> dict[int, tuple[Decimal, int]]:
    with ctx.database.sessions() as session:
        return {
            product_id: (average, count)
            for product_id, average, count in session.execute(product_ratings_query())
        }


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        (None, None),
        ("1", "1.0"),
        ("2", "2.0"),
        ("3", "3.0"),
        ("4", "4.0"),
        ("5", "5.0"),
        ("4.25", "4.3"),
        ("4.45", "4.5"),
        ("4.4499999999999999", "4.4"),
        ("4.9500000000000000", "5.0"),
    ],
)
def test_display_rounding_uses_decimal_half_up(value: str | None, expected: str | None) -> None:
    original = Decimal(value) if value is not None else None
    # Python's default half-even context must not choose the presentation rule.
    with localcontext():
        result = round_rating_average(original)
    assert result == (Decimal(expected) if expected is not None else None)
    if result is not None:
        assert result.as_tuple().exponent == -1
    assert original == (Decimal(value) if value is not None else None)


@pytest.mark.postgres
@pytest.mark.parametrize(
    ("values", "expected"),
    [
        ([], None),
        ([1], "1.0"),
        ([2], "2.0"),
        ([3], "3.0"),
        ([4], "4.0"),
        ([5], "5.0"),
        ([1, 5], "3.0"),
        ([4, 4, 5], "4.3"),
        ([4, 4, 4, 5], "4.3"),
        ([4] * 11 + [5] * 9, "4.5"),
    ],
)
def test_postgresql_averages_all_scores_including_reviews_without_text(
    review_context: ReviewContext, values: list[int], expected: str | None
) -> None:
    ctx = review_context
    with ctx.database.sessions.begin() as session:
        session.execute(delete(ProductReview))
        authors = [
            User(
                name=f"Автор {index}",
                email=f"rating-{index}@example.com",
                password_hash=ctx.author.user.password_hash,
                role=list(UserRole)[index % len(UserRole)],
            )
            for index in range(len(values))
        ]
        session.add_all(authors)
        session.flush()
        session.add_all(
            ProductReview(product_id=ctx.product_id, user_id=author.id, rating=value)
            for author, value in zip(authors, values, strict=True)
        )
    current = ratings(ctx)
    if expected is None:
        assert ctx.product_id not in current
    else:
        average, count = current[ctx.product_id]
        assert isinstance(average, Decimal) and type(count) is int
        assert count == len(values)
        assert round_rating_average(average) == Decimal(expected)
    public = ctx.public()
    assert public["total"] == len(values)
    assert len(public["items"]) == min(10, len(values))


@pytest.mark.postgres
def test_aggregates_join_multiple_products_and_keep_unrated_products_in_one_query(
    review_context: ReviewContext,
) -> None:
    ctx = review_context
    other = add_published_product(ctx, "other-rating")
    empty = add_published_product(ctx, "no-rating")
    publish_review(ctx, ctx.other, ctx.product_id, rating=5)
    publish_review(ctx, ctx.author, other, rating=1)
    aggregated = product_ratings_query().subquery()
    statement = (
        select(Product.id, aggregated.c.rating_average, func.coalesce(aggregated.c.rating_count, 0))
        .outerjoin(aggregated, aggregated.c.product_id == Product.id)
        .order_by(Product.id)
    )
    statements: list[str] = []

    def record(*args: object) -> None:
        statements.append(str(args[2]))

    event.listen(ctx.database.engine, "before_cursor_execute", record)
    try:
        with ctx.database.sessions() as session:
            rows = session.execute(statement).all()
    finally:
        event.remove(ctx.database.engine, "before_cursor_execute", record)
    assert len(statements) == 1
    assert rows == [
        (ctx.product_id, Decimal("4.5"), 2),
        (other, Decimal("1"), 1),
        (empty, None, 0),
    ]


@pytest.mark.postgres
def test_sql_comparisons_keep_the_original_average_before_presentation_rounding(
    review_context: ReviewContext,
) -> None:
    ctx = review_context
    publish_review(ctx, ctx.other, ctx.product_id, rating=5)
    publish_review(ctx, ctx.admin, ctx.product_id, rating=4)
    average, count = ratings(ctx)[ctx.product_id]
    assert count == 3
    assert Decimal("4.33") < average < Decimal("4.34")
    assert round_rating_average(average) == Decimal("4.3")
    aggregated = product_ratings_query().subquery()
    with ctx.database.sessions() as session:
        selected = session.scalars(
            select(aggregated.c.product_id).where(aggregated.c.rating_average > Decimal("4.3"))
        ).all()
    assert selected == [ctx.product_id]


@pytest.mark.postgres
def test_committed_review_commands_recalculate_without_cached_or_hidden_scores(
    review_context: ReviewContext,
) -> None:
    ctx = review_context
    assert ratings(ctx)[ctx.product_id] == (Decimal("4"), 1)
    other = publish_review(ctx, ctx.other, ctx.product_id, rating=5)
    assert ratings(ctx)[ctx.product_id] == (Decimal("4.5"), 2)
    ctx.sign_in(ctx.author)
    updated = ctx.command("update", rating=1)
    assert updated.status_code == 200, updated.text
    assert ratings(ctx)[ctx.product_id] == (Decimal("3"), 2)
    text_only = ctx.command("update", version=2, rating=1, comment="Только новый текст")
    assert text_only.status_code == 200, text_only.text
    assert ratings(ctx)[ctx.product_id] == (Decimal("3"), 2)
    ctx.sign_in(ctx.admin)
    hidden = ctx.catalog.client.post(
        f"/api/v1/admin/reviews/{other['id']}/hide",
        json={"version": 1, "reason": "Причина"},
        headers=ctx.catalog.headers,
    )
    assert hidden.status_code == 200, hidden.text
    assert ratings(ctx)[ctx.product_id] == (Decimal("1"), 1)
    ctx.sign_in(ctx.other)
    hidden_edit = ctx.catalog.client.put(
        f"/api/v1/reviews/{other['id']}",
        json={"version": 2, "rating": 2},
        headers=ctx.catalog.headers,
    )
    assert hidden_edit.status_code == 200, hidden_edit.text
    assert ratings(ctx)[ctx.product_id] == (Decimal("1"), 1)
    ctx.sign_in(ctx.admin)
    restored = ctx.catalog.client.post(
        f"/api/v1/admin/reviews/{other['id']}/restore",
        json={"version": 3},
        headers=ctx.catalog.headers,
    )
    assert restored.status_code == 200, restored.text
    assert ratings(ctx)[ctx.product_id] == (Decimal("1.5"), 2)
    ctx.sign_in(ctx.other)
    removed = ctx.catalog.client.delete(
        f"/api/v1/reviews/{other['id']}", params={"version": 4}, headers=ctx.catalog.headers
    )
    assert removed.status_code == 204, removed.text
    assert ratings(ctx)[ctx.product_id] == (Decimal("1"), 1)
    ctx.sign_in(ctx.author)
    assert ctx.command("delete", version=3).status_code == 204
    assert ctx.product_id not in ratings(ctx)


@pytest.mark.postgres
def test_hiding_and_restoring_the_last_score_removes_and_recreates_its_aggregate(
    review_context: ReviewContext,
) -> None:
    ctx = review_context
    ctx.sign_in(ctx.admin)
    assert ctx.command("hide", reason="Причина").status_code == 200
    assert ctx.product_id not in ratings(ctx)
    assert ctx.command("restore", version=2).status_code == 200
    assert ratings(ctx)[ctx.product_id] == (Decimal("4"), 1)


@pytest.mark.postgres
def test_blocking_and_role_changes_keep_scores_but_account_deletion_removes_them(
    review_context: ReviewContext,
) -> None:
    ctx = review_context
    publish_review(ctx, ctx.other, ctx.product_id, rating=2)
    ctx.sign_in(ctx.admin)
    path = f"/api/v1/admin/users/{ctx.author.user.id}"
    for action in ("block", "unblock"):
        response = ctx.catalog.client.post(path + f"/{action}", headers=ctx.catalog.headers)
        assert response.status_code == 200, response.text
        assert ratings(ctx)[ctx.product_id] == (Decimal("3"), 2)
    for role in (UserRole.ADMIN, UserRole.STAFF, UserRole.CUSTOMER):
        response = ctx.catalog.client.patch(
            path + "/role", json={"role": role.value}, headers=ctx.catalog.headers
        )
        assert response.status_code == 200, response.text
        assert ratings(ctx)[ctx.product_id] == (Decimal("3"), 2)
    ctx.sign_in(ctx.other)
    removed = ctx.catalog.client.request(
        "DELETE",
        "/api/v1/me",
        json={"password": "test-password-123"},
        headers=ctx.catalog.headers,
    )
    assert removed.status_code == 204, removed.text
    assert ratings(ctx)[ctx.product_id] == (Decimal("4"), 1)


@pytest.mark.postgres
def test_tombstoned_author_is_excluded_even_if_an_old_review_remains(
    review_context: ReviewContext,
) -> None:
    ctx = review_context
    publish_review(ctx, ctx.other, ctx.product_id, rating=2)
    with ctx.database.sessions.begin() as session:
        author = session.get_one(User, ctx.author.user.id)
        author.is_blocked = True
        author.deleted_at = datetime.now(UTC)
    assert ratings(ctx)[ctx.product_id] == (Decimal("2"), 1)
    assert ctx.public()["total"] == 1


@pytest.mark.postgres
def test_product_visibility_does_not_erase_or_change_its_scores(
    review_context: ReviewContext,
) -> None:
    ctx = review_context
    with ctx.database.sessions.begin() as session:
        session.get_one(Product, ctx.product_id).status = ProductStatus.ARCHIVED
        session.get_one(Brand, ctx.catalog.brand.id).is_active = False
        session.get_one(Category, ctx.catalog.category.id).is_active = False
    assert ratings(ctx)[ctx.product_id] == (Decimal("4"), 1)
    assert ctx.catalog.client.get(f"/api/v1/products/{ctx.product_id}/reviews").status_code == 404
    with ctx.database.sessions.begin() as session:
        session.get_one(Product, ctx.product_id).status = ProductStatus.PUBLISHED
        session.get_one(Brand, ctx.catalog.brand.id).is_active = True
        session.get_one(Category, ctx.catalog.category.id).is_active = True
    assert ratings(ctx)[ctx.product_id] == (Decimal("4"), 1)
    assert ctx.public()["total"] == 1


@pytest.mark.postgres
def test_product_scope_limits_aggregates_without_changing_the_shared_eligibility_rules(
    review_context: ReviewContext,
) -> None:
    ctx = review_context
    second = add_published_product(ctx, "scoped-rating")
    publish_review(ctx, ctx.author, second, rating=1)
    publish_review(ctx, ctx.other, ctx.product_id, rating=2)
    ctx.sign_in(ctx.admin)
    assert ctx.command("hide", reason="Скрыть исходную оценку").status_code == 200
    with ctx.database.sessions() as session:
        slug = session.get_one(Product, ctx.product_id).slug
        target = select(Product.id).where(Product.slug == slug)
        assert session.execute(product_ratings_query(target)).all() == [
            (ctx.product_id, Decimal("2"), 1)
        ]
        missing = select(Product.id).where(Product.slug == "unknown-rating-scope")
        assert session.execute(product_ratings_query(missing)).all() == []
    assert ratings(ctx) == {ctx.product_id: (Decimal("2"), 1), second: (Decimal("1"), 1)}
