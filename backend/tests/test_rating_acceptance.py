"""Final rating acceptance follows real HTTP commands through catalog reads."""

from collections.abc import Mapping
from typing import Any

import pytest
from review_test_helpers import ReviewContext, add_published_product, assert_error, publish_review
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import Product, ProductReview, User, UserRole
from app.schemas.product import ProductDetailResponse, ProductSummaryResponse
from app.schemas.product_review import OwnReviewResponse, ReviewUpdateRequest
from app.services import review_changes

pytestmark = pytest.mark.postgres
PASSWORD = "test-password-123"


def assert_state(
    ctx: ReviewContext,
    scores: Mapping[int, tuple[float | None, int]],
    descending: list[int],
    qualified: list[int],
) -> None:
    client = ctx.catalog.client
    response = client.get("/api/v1/products", params={"sort": "rating_desc"})
    assert response.status_code == 200, response.text
    catalog = response.json()
    assert catalog["total"] == len(scores)
    assert [item["id"] for item in catalog["items"]] == descending
    assert "Set-Cookie" not in response.headers
    for item in catalog["items"]:
        product_id = item["id"]
        assert set(item) == set(ProductSummaryResponse.model_fields)
        assert (item["rating_average"], item["rating_count"]) == scores[product_id]
        numeric = client.get(f"/api/v1/products/{product_id}")
        legacy = client.get(f"/api/v1/products/{item['slug']}")
        assert numeric.status_code == legacy.status_code == 200
        assert numeric.json() == legacy.json()
        detail = numeric.json()
        assert set(detail) == set(ProductDetailResponse.model_fields)
        assert (detail["rating_average"], detail["rating_count"]) == scores[product_id]
        reviews = client.get(f"/api/v1/products/{product_id}/reviews", params={"page": 999})
        assert reviews.status_code == 200, reviews.text
        assert reviews.json()["total"] == scores[product_id][1]
        assert reviews.json()["items"] == []
    filtered = client.get("/api/v1/products", params={"rating_min": "4.5", "sort": "rating_desc"})
    assert filtered.status_code == 200, filtered.text
    body = filtered.json()
    assert body["total"] == len(qualified)
    assert [item["id"] for item in body["items"]] == qualified


def test_author_and_moderator_commands_move_products_between_rating_results(
    review_context: ReviewContext,
) -> None:
    ctx = review_context
    first = ctx.product_id
    with ctx.database.sessions.begin() as session:
        session.get_one(Product, first).slug = "legacy-rating-acceptance"
    second = add_published_product(ctx, "rating-anchor")
    anchor = publish_review(ctx, ctx.other, second, rating=5)
    assert_state(ctx, {first: (4, 1), second: (5, 1)}, [second, first], [second])
    other = publish_review(ctx, ctx.other, first, rating=5)
    assert other["comment"] is None
    assert_state(ctx, {first: (4.5, 2), second: (5, 1)}, [second, first], [second, first])

    ctx.sign_in(ctx.author)
    assert ctx.command("update", rating=5, comment="Оценка после проверки").status_code == 200
    assert_state(ctx, {first: (5, 2), second: (5, 1)}, [first, second], [first, second])
    assert (
        ctx.command("update", version=2, rating=5, comment="Только правка текста").status_code
        == 200
    )
    assert_error(ctx.command("update", version=2, rating=1), 409, "REVIEW_VERSION_CONFLICT")
    assert_error(ctx.command("update", version=3, rating=6), 422, "VALIDATION_ERROR")
    assert_state(ctx, {first: (5, 2), second: (5, 1)}, [first, second], [first, second])

    ctx.sign_in(ctx.admin)
    assert ctx.command("hide", version=3, reason="Проверка приёмки").status_code == 200
    assert_state(ctx, {first: (5, 1), second: (5, 1)}, [first, second], [first, second])
    ctx.sign_in(ctx.author)
    hidden_edit = ctx.command("update", version=4, rating=1)
    assert hidden_edit.status_code == 200 and hidden_edit.json()["is_hidden"]
    assert_state(ctx, {first: (5, 1), second: (5, 1)}, [first, second], [first, second])
    ctx.sign_in(ctx.admin)
    assert ctx.command("restore", version=5).status_code == 200
    assert_state(ctx, {first: (3, 2), second: (5, 1)}, [second, first], [second])

    ctx.sign_in(ctx.author)
    assert ctx.command("delete", version=6).status_code == 204
    assert_state(ctx, {first: (5, 1), second: (5, 1)}, [first, second], [first, second])
    ctx.sign_in(ctx.other)
    for review, expected, order, qualified in (
        (other, {first: (None, 0), second: (5, 1)}, [second, first], [second]),
        (anchor, {first: (None, 0), second: (None, 0)}, [first, second], []),
    ):
        removed = ctx.catalog.client.delete(
            f"/api/v1/reviews/{review['id']}", params={"version": 1}, headers=ctx.catalog.headers
        )
        assert removed.status_code == 204, removed.text
        assert_state(ctx, expected, order, qualified)


def test_account_actions_update_all_product_ratings_and_remove_hidden_authored_scores(
    review_context: ReviewContext,
) -> None:
    ctx = review_context
    first = ctx.product_id
    second = add_published_product(ctx, "account-hidden-score")
    third = add_published_product(ctx, "account-shared-score")
    hidden = publish_review(ctx, ctx.author, second, rating=5)
    publish_review(ctx, ctx.author, third, rating=1)
    publish_review(ctx, ctx.other, first, rating=5)
    publish_review(ctx, ctx.other, third, rating=5)
    ctx.sign_in(ctx.admin)
    result = ctx.catalog.client.post(
        f"/api/v1/admin/reviews/{hidden['id']}/hide",
        json={"version": 1, "reason": "Скрытая оценка"},
        headers=ctx.catalog.headers,
    )
    assert result.status_code == 200, result.text
    expected = {first: (4.5, 2), second: (None, 0), third: (3, 2)}
    assert_state(ctx, expected, [first, third, second], [first])
    for action in ("block", "unblock"):
        response = ctx.catalog.client.post(
            f"/api/v1/admin/users/{ctx.author.user.id}/{action}", headers=ctx.catalog.headers
        )
        assert response.status_code == 200, response.text
        assert_state(ctx, expected, [first, third, second], [first])
    role = ctx.catalog.client.patch(
        f"/api/v1/admin/users/{ctx.author.user.id}/role",
        json={"role": UserRole.STAFF.value},
        headers=ctx.catalog.headers,
    )
    assert role.status_code == 200, role.text
    assert_state(ctx, expected, [first, third, second], [first])

    ctx.sign_in(None)
    login = ctx.catalog.client.post(
        "/api/v1/auth/login",
        json={"email": ctx.author.user.email, "password": PASSWORD},
        headers=ctx.catalog.headers,
    )
    assert login.status_code == 200, login.text
    rejected = ctx.catalog.client.request(
        "DELETE", "/api/v1/me", json={"password": "wrong-password"}, headers=ctx.catalog.headers
    )
    assert rejected.status_code == 400, rejected.text
    assert_state(ctx, expected, [first, third, second], [first])
    removed = ctx.catalog.client.request(
        "DELETE", "/api/v1/me", json={"password": PASSWORD}, headers=ctx.catalog.headers
    )
    assert removed.status_code == 204, removed.text
    assert_state(
        ctx,
        {first: (5, 1), second: (None, 0), third: (5, 1)},
        [first, third, second],
        [first, third],
    )
    with ctx.database.sessions() as session:
        assert session.get_one(User, ctx.author.user.id).deleted_at is not None
        assert (
            session.scalar(
                select(func.count())
                .select_from(ProductReview)
                .where(ProductReview.user_id == ctx.author.user.id)
            )
            == 0
        )


def test_archived_product_returns_with_its_current_rating_after_republication(
    review_context: ReviewContext,
) -> None:
    ctx = review_context
    first = ctx.product_id
    second = add_published_product(ctx, "visibility-anchor")
    publish_review(ctx, ctx.other, second, rating=5)
    hidden = publish_review(ctx, ctx.other, first, rating=5)
    ctx.sign_in(ctx.admin)
    result = ctx.catalog.client.post(
        f"/api/v1/admin/reviews/{hidden['id']}/hide",
        json={"version": 1, "reason": "Причина"},
        headers=ctx.catalog.headers,
    )
    assert result.status_code == 200, result.text
    assert_state(ctx, {first: (4, 1), second: (5, 1)}, [second, first], [second])
    for command in ("archive", "restore"):
        ctx.sign_in(ctx.catalog.actor)
        response = ctx.catalog.client.post(
            f"/api/v1/staff/products/{first}/{command}", headers=ctx.catalog.headers
        )
        assert response.status_code == 200, response.text
        assert ctx.catalog.client.get(f"/api/v1/products/{first}").status_code == 404
        assert_state(ctx, {second: (5, 1)}, [second], [second])
        if command == "archive":
            ctx.sign_in(ctx.author)
            assert ctx.command("update", rating=5).status_code == 200
    ctx.sign_in(ctx.catalog.actor)
    published = ctx.catalog.client.post(
        f"/api/v1/staff/products/{first}/publish", headers=ctx.catalog.headers
    )
    assert published.status_code == 200, published.text
    assert_state(ctx, {first: (5, 1), second: (5, 1)}, [first, second], [first, second])
    ctx.sign_in(ctx.admin)
    restored = ctx.catalog.client.post(
        f"/api/v1/admin/reviews/{hidden['id']}/restore",
        json={"version": 2},
        headers=ctx.catalog.headers,
    )
    assert restored.status_code == 200, restored.text
    assert_state(ctx, {first: (5, 2), second: (5, 1)}, [first, second], [first, second])


@pytest.mark.parametrize("point", ["commit", "response"])
def test_failed_review_transaction_preserves_rating_and_filter_results(
    review_context: ReviewContext, monkeypatch: pytest.MonkeyPatch, point: str
) -> None:
    ctx = review_context
    assert_state(ctx, {ctx.product_id: (4, 1)}, [ctx.product_id], [])

    def fail(*args: Any, **kwargs: Any) -> None:
        raise RuntimeError("private-rating-transaction-detail")

    with monkeypatch.context() as patch:
        if point == "commit":
            patch.setattr(Session, "commit", fail)
        else:
            patch.setattr(review_changes, "own_review_response", fail)
        response = ctx.command("update", rating=5)
    assert_error(response, 500, "INTERNAL_ERROR")
    assert "private-" not in response.text
    assert_state(ctx, {ctx.product_id: (4, 1)}, [ctx.product_id], [])
    retry = ctx.command("update", rating=5)
    assert retry.status_code == 200, retry.text
    assert_state(ctx, {ctx.product_id: (5, 1)}, [ctx.product_id], [ctx.product_id])


def test_committed_rating_is_readable_after_a_lost_reply_without_repeating_the_write(
    review_context: ReviewContext, monkeypatch: pytest.MonkeyPatch
) -> None:
    ctx = review_context
    original = review_changes.update_review

    def lose_reply(
        session: Session, token: str | None, review_id: int, data: ReviewUpdateRequest
    ) -> OwnReviewResponse:
        original(session, token, review_id, data)
        raise RuntimeError("private-rating-reply-lost-after-commit")

    with monkeypatch.context() as patch:
        patch.setattr(review_changes, "update_review", lose_reply)
        response = ctx.command("update", rating=5)
    assert_error(response, 500, "INTERNAL_ERROR")
    assert "private-" not in response.text
    assert_state(ctx, {ctx.product_id: (5, 1)}, [ctx.product_id], [ctx.product_id])
    own = ctx.catalog.client.get(f"/api/v1/products/{ctx.product_id}/reviews/me").json()["review"]
    assert own["version"] == 2 and own["rating"] == 5
    assert_error(ctx.command("update", rating=1), 409, "REVIEW_VERSION_CONFLICT")
    assert_state(ctx, {ctx.product_id: (5, 1)}, [ctx.product_id], [ctx.product_id])
