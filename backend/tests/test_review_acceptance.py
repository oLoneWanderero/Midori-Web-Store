"""Final review acceptance uses HTTP, isolated clients and persisted PostgreSQL state."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from threading import Barrier

import pytest
from fastapi.testclient import TestClient
from review_test_helpers import (
    ReviewContext,
    add_published_product,
    assert_error,
    assert_private,
    stored_reviews,
)
from sqlalchemy import event, func, select

from app.main import create_app
from app.models import ProductReview
from app.schemas.product_review import AdminReviewResponse, OwnReviewResponse, PublicReviewResponse

pytestmark = pytest.mark.postgres


def test_complete_http_workflow_preserves_versions_visibility_and_plain_text(
    review_context: ReviewContext,
) -> None:
    ctx = review_context
    product_id = add_published_product(ctx, "acceptance")
    url = f"/api/v1/products/{product_id}/reviews"
    ctx.sign_in(None)
    assert ctx.catalog.client.get(url).json() == {
        "items": [],
        "total": 0,
        "page": 1,
        "page_size": 10,
    }
    ctx.sign_in(ctx.author)
    created = ctx.catalog.client.post(url, json={"rating": 1}, headers=ctx.catalog.headers)
    assert created.status_code == 201, created.text
    assert_private(created)
    own = OwnReviewResponse.model_validate(created.json())
    assert own.comment is None and own.version == 1 and own.rating == 1
    review_id = own.id
    path = f"/api/v1/reviews/{review_id}"
    literal_text = '<script>alert("чай")</script>\n**Обычный текст**'

    updated = ctx.catalog.client.put(
        path, json={"version": 1, "rating": 2, "comment": literal_text}, headers=ctx.catalog.headers
    )
    assert updated.status_code == 200, updated.text
    own = OwnReviewResponse.model_validate(updated.json())
    assert own.rating == 2 and own.comment == literal_text and own.version == 2
    public = ctx.catalog.client.get(url).json()
    assert public["total"] == 1 and set(public["items"][0]) == set(
        PublicReviewResponse.model_fields
    )
    assert PublicReviewResponse.model_validate(public["items"][0]).comment == literal_text

    ctx.sign_in(ctx.catalog.actor)
    forbidden = ctx.catalog.client.post(
        f"/api/v1/admin/reviews/{review_id}/hide",
        json={"version": 2, "reason": "Причина"},
        headers=ctx.catalog.headers,
    )
    assert_error(forbidden, 403, "FORBIDDEN")
    ctx.sign_in(ctx.admin)
    hidden = ctx.catalog.client.post(
        f"/api/v1/admin/reviews/{review_id}/hide",
        json={"version": 2, "reason": "Причина"},
        headers=ctx.catalog.headers,
    )
    assert hidden.status_code == 200, hidden.text
    moderation = AdminReviewResponse.model_validate(hidden.json())
    assert (
        moderation.is_hidden
        and moderation.version == 3
        and moderation.hidden_by == ctx.admin.user.id
    )
    assert ctx.catalog.client.get(url).json()["items"] == []

    ctx.sign_in(ctx.author)
    own_data = ctx.catalog.client.get(url + "/me").json()["review"]
    assert set(own_data) == set(OwnReviewResponse.model_fields)
    assert own_data["hidden_reason"] == "Причина" and own_data["version"] == 3
    stale = ctx.catalog.client.put(
        path, json={"version": 2, "rating": 3}, headers=ctx.catalog.headers
    )
    assert_error(stale, 409, "REVIEW_VERSION_CONFLICT")
    edited = ctx.catalog.client.put(
        path, json={"version": 3, "rating": 3}, headers=ctx.catalog.headers
    )
    assert edited.status_code == 200, edited.text
    assert edited.json()["is_hidden"] and edited.json()["version"] == 4
    assert edited.json()["comment"] is None
    ctx.sign_in(ctx.admin)
    restored = ctx.catalog.client.post(
        f"/api/v1/admin/reviews/{review_id}/restore",
        json={"version": 4},
        headers=ctx.catalog.headers,
    )
    assert restored.status_code == 200, restored.text
    assert set(restored.json()) == set(AdminReviewResponse.model_fields)
    moderation = AdminReviewResponse.model_validate(restored.json())
    assert not moderation.is_hidden and moderation.version == 5 and moderation.hidden_by is None

    ctx.sign_in(ctx.author)
    version = 5
    for rating in (4, 5):
        response = ctx.catalog.client.put(
            path, json={"version": version, "rating": rating}, headers=ctx.catalog.headers
        )
        assert response.status_code == 200, response.text
        own = OwnReviewResponse.model_validate(response.json())
        assert own.rating == rating and own.version == version + 1
        assert own.created_at == moderation.created_at
        assert ctx.catalog.client.get(url).json()["items"][0]["rating"] == rating
        version = own.version
    removed = ctx.catalog.client.delete(
        path, params={"version": version}, headers=ctx.catalog.headers
    )
    assert removed.status_code == 204 and removed.content == b""
    assert_private(removed)
    assert ctx.catalog.client.get(url + "/me").json() == {"review": None}
    assert ctx.catalog.client.get(url).json()["total"] == 0
    repeated = ctx.catalog.client.post(url, json={"rating": 5}, headers=ctx.catalog.headers)
    assert repeated.status_code == 201, repeated.text
    assert repeated.json()["id"] != review_id and repeated.json()["version"] == 1
    assert_error(
        ctx.catalog.client.delete(path, params={"version": version}, headers=ctx.catalog.headers),
        404,
        "REVIEW_NOT_FOUND",
    )
    assert ctx.catalog.client.get(url).json()["items"][0]["id"] == repeated.json()["id"]


def test_normalized_unicode_limits_hold_in_http_commands_and_postgresql(
    review_context: ReviewContext,
) -> None:
    ctx = review_context
    before = ctx.stored()
    too_long = ctx.command("update", rating=5, comment="🍵" * 2001)
    assert_error(too_long, 422, "VALIDATION_ERROR")
    assert ctx.stored() == before
    normalized = "🍵\n" * 999 + "🍵!"
    result = ctx.command("update", rating=5, comment=" \t🍵\r\n" + "🍵\r\n" * 998 + "🍵! \t")
    assert result.status_code == 200, result.text
    assert result.json()["comment"] == normalized and result.json()["version"] == 2
    assert len(normalized) == 2000
    with ctx.database.sessions() as session:
        assert (
            session.scalar(
                select(func.length(ProductReview.comment)).where(ProductReview.id == ctx.review_id)
            )
            == 2000
        )
    ctx.sign_in(ctx.admin)
    before = ctx.stored()
    assert_error(ctx.command("hide", version=2, reason="🍵" * 501), 422, "VALIDATION_ERROR")
    assert ctx.stored() == before
    hidden = ctx.command("hide", version=2, reason="  " + "🍵" * 500 + "\r\n")
    assert hidden.status_code == 200, hidden.text
    assert hidden.json()["hidden_reason"] == "🍵" * 500
    assert hidden.json()["version"] == 3
    with ctx.database.sessions() as session:
        assert (
            session.scalar(
                select(func.length(ProductReview.hidden_reason)).where(
                    ProductReview.id == ctx.review_id
                )
            )
            == 500
        )


def test_parallel_http_publication_and_deletion_cannot_remove_the_replacement(
    review_context: ReviewContext,
) -> None:
    ctx = review_context
    barrier = Barrier(2)
    path = f"/api/v1/reviews/{ctx.review_id}"
    product_path = f"/api/v1/products/{ctx.product_id}/reviews"

    def at_user_lock(*args: object) -> None:
        if "FROM users" in str(args[2]) and "FOR UPDATE" in str(args[2]):
            barrier.wait(timeout=10)

    with ExitStack() as stack:
        apps = [create_app(ctx.catalog.settings) for _ in range(2)]
        clients = [
            stack.enter_context(TestClient(app, raise_server_exceptions=False)) for app in apps
        ]
        headers: list[dict[str, str]] = []
        # Build route schemas and CSRF state serially; race only the actual commands.
        for client in clients:
            client.cookies.set("midori_session", ctx.author.token, domain="testserver.local")
            assert client.get("/api/v1/auth/csrf").status_code == 204
            header = {"Origin": "http://testserver", "X-CSRF-Token": client.cookies["csrf_token"]}
            assert client.delete(path, params={"version": 0}, headers=header).status_code == 422
            assert client.post(product_path, json={"rating": 0}, headers=header).status_code == 422
            headers.append(header)
        engines = [app.state.database.engine for app in apps]
        for engine in engines:
            event.listen(engine, "before_cursor_execute", at_user_lock)
        try:
            with ThreadPoolExecutor(max_workers=2) as pool:
                deleting = pool.submit(
                    clients[0].delete, path, params={"version": 1}, headers=headers[0]
                )
                publishing = pool.submit(
                    clients[1].post, product_path, json={"rating": 3}, headers=headers[1]
                )
                deleted, published = deleting.result(timeout=20), publishing.result(timeout=20)
        finally:
            for engine in engines:
                event.remove(engine, "before_cursor_execute", at_user_lock)
    assert deleted.status_code == 204 and deleted.content == b"", deleted.text
    assert_private(deleted)
    assert_private(published)
    rows = stored_reviews(ctx)
    if published.status_code == 201:
        assert len(rows) == 1 and rows[0]["id"] == published.json()["id"] != ctx.review_id
        assert rows[0]["version"] == 1 and rows[0]["rating"] == 3
    else:
        assert_error(published, 409, "REVIEW_ALREADY_EXISTS")
        assert rows == []
    assert ctx.public()["total"] == len(rows)
    assert_error(ctx.command("delete"), 404, "REVIEW_NOT_FOUND")
    assert stored_reviews(ctx) == rows
