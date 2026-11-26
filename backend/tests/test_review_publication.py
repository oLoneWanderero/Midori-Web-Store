"""Review publication through HTTP and real PostgreSQL transactions."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from datetime import UTC, datetime, timedelta
from threading import Barrier, Event
from typing import Any

import pytest
from catalog_test_helpers import CatalogContext
from fastapi.testclient import TestClient
from httpx2 import Response
from order_helpers import create_account
from sqlalchemy import delete, event, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.errors import ApiError
from app.core.session_tokens import generate_session_token
from app.main import create_app
from app.models import (
    Brand,
    Cart,
    Category,
    Inventory,
    Order,
    Product,
    ProductReview,
    ProductStatus,
    Sku,
    StockMovement,
    User,
    UserRole,
    UserSession,
)
from app.schemas.product_review import ReviewCreateRequest
from app.services import product_reviews

pytestmark = pytest.mark.postgres


@pytest.fixture
def published_product(staff_catalog: CatalogContext) -> int:
    product_id = staff_catalog.create()["id"]
    assert isinstance(product_id, int)
    response = staff_catalog.client.post(
        f"/api/v1/staff/products/{product_id}/publish", headers=staff_catalog.headers
    )
    assert response.status_code == 200, response.text
    return product_id


def review_url(product_id: int) -> str:
    return f"/api/v1/products/{product_id}/reviews"


def review_count(ctx: CatalogContext) -> int:
    with ctx.database.sessions() as session:
        return session.scalar(select(func.count()).select_from(ProductReview)) or 0


def assert_private(response: Response) -> None:
    assert response.headers["Cache-Control"] == "no-store"
    assert "cookie" in {value.strip().lower() for value in response.headers["Vary"].split(",")}
    assert "Set-Cookie" not in response.headers


def assert_error(response: Response, status: int, code: str) -> None:
    assert response.status_code == status, response.text
    assert response.json()["error"]["code"] == code
    assert response.json()["request_id"] == response.headers["X-Request-ID"]
    assert_private(response)


@pytest.mark.parametrize("role", list(UserRole))
def test_any_role_can_publish_without_stock_or_purchase(
    staff_catalog: CatalogContext, published_product: int, role: UserRole
) -> None:
    ctx = staff_catalog
    with ctx.database.sessions.begin() as session:
        user = session.get_one(User, ctx.actor.user.id)
        user.role, user.name = role, "Автор отзыва"
    before = ctx.state()
    response = ctx.client.post(
        review_url(published_product),
        json={"rating": 4, "comment": "  Хороший\r\nчай\r🍵  "},
        headers=ctx.headers,
    )
    assert response.status_code == 201, response.text
    assert_private(response)
    result = response.json()
    assert set(result) == {
        "id",
        "product_id",
        "rating",
        "comment",
        "author_name",
        "version",
        "is_hidden",
        "hidden_reason",
        "created_at",
        "updated_at",
    }
    assert result["product_id"] == published_product
    assert (result["rating"], result["comment"], result["author_name"]) == (
        4,
        "Хороший\nчай\n🍵",
        "Автор отзыва",
    )
    assert (result["version"], result["is_hidden"], result["hidden_reason"]) == (1, False, None)
    assert datetime.fromisoformat(result["created_at"]).utcoffset() == timedelta(0)
    assert result["updated_at"] == result["created_at"]
    with ctx.database.sessions() as session:
        review = session.get_one(ProductReview, result["id"])
        assert (review.product_id, review.user_id, review.rating, review.comment) == (
            published_product,
            ctx.actor.user.id,
            4,
            "Хороший\nчай\n🍵",
        )
        assert review.hidden_at is None and review.hidden_by is None
        assert session.scalar(select(Inventory.on_hand)) == 0
        assert all(
            session.scalar(select(func.count()).select_from(model)) == 0
            for model in (Cart, Order, StockMovement)
        )
    assert ctx.state() == before
    assert ctx.client.get(review_url(published_product) + "/me").json() == {"review": result}
    public = ctx.client.get(review_url(published_product)).json()
    assert public["total"] == 1
    assert public["items"] == [
        {
            key: result[key]
            for key in ("id", "rating", "comment", "author_name", "created_at", "updated_at")
        }
    ]


@pytest.mark.parametrize("comment", [None, " \t\r\n", "🍵" * 2000], ids=["null", "blank", "emoji"])
def test_optional_comment_is_stored_normalized(
    staff_catalog: CatalogContext, published_product: int, comment: str | None
) -> None:
    ctx = staff_catalog
    response = ctx.client.post(
        review_url(published_product), json={"rating": 5, "comment": comment}, headers=ctx.headers
    )
    assert response.status_code == 201, response.text
    assert response.json()["comment"] == (comment.strip() or None if comment else None)


@pytest.mark.parametrize(
    "field",
    [
        "user_id",
        "author_id",
        "author_name",
        "product_id",
        "id",
        "version",
        "is_hidden",
        "hidden_reason",
        "hidden_at",
        "hidden_by",
        "created_at",
        "updated_at",
        "private-field",
    ],
)
def test_publication_forbids_author_and_server_metadata_in_body(
    staff_catalog: CatalogContext, published_product: int, field: str
) -> None:
    ctx = staff_catalog
    response = ctx.client.post(
        review_url(published_product),
        json={"rating": 5, field: "private-value"},
        headers=ctx.headers,
    )
    assert_error(response, 422, "VALIDATION_ERROR")
    assert "private-" not in response.text
    assert review_count(ctx) == 0


@pytest.mark.parametrize(
    "body",
    [
        "{}",
        '{"rating":"5"}',
        '{"rating":true}',
        '{"rating":4.0}',
        '{"rating":6}',
        '{"rating":5,"comment":123}',
        '{"rating":5,"comment":"a\\u0000b"}',
        '{"rating":5,"comment":"\\ud800"}',
        '{"rating":5,"comment":"' + "x" * 2001 + '"}',
    ],
)
def test_invalid_json_input_is_a_safe_validation_error(
    staff_catalog: CatalogContext, published_product: int, body: str
) -> None:
    ctx = staff_catalog
    response = ctx.client.post(
        review_url(published_product),
        content=body,
        headers={**ctx.headers, "Content-Type": "application/json"},
    )
    assert_error(response, 422, "VALIDATION_ERROR")
    assert review_count(ctx) == 0


def test_publication_rejects_query_parameters(
    staff_catalog: CatalogContext, published_product: int
) -> None:
    ctx = staff_catalog
    response = ctx.client.post(
        review_url(published_product) + "?user_id=999&private-field=private-value",
        json={"rating": 5},
        headers=ctx.headers,
    )
    assert_error(response, 422, "VALIDATION_ERROR")
    assert "private-" not in response.text
    assert review_count(ctx) == 0


@pytest.mark.parametrize("case", ["guest", "invalid", "blocked", "deleted", "expired", "revoked"])
def test_publication_requires_a_current_active_session(
    staff_catalog: CatalogContext, published_product: int, case: str
) -> None:
    ctx = staff_catalog
    if case in {"guest", "invalid"}:
        ctx.client.cookies.delete("midori_session")
        if case == "invalid":
            ctx.client.cookies.set("midori_session", generate_session_token())
        # CSRF is bound to the current session cookie, including its absence for a guest.
        assert ctx.client.get("/api/v1/auth/csrf").status_code == 204
    else:
        with ctx.database.sessions.begin() as session:
            user = session.get_one(User, ctx.actor.user.id)
            record = session.scalar(select(UserSession).where(UserSession.user_id == user.id))
            assert record is not None
            if case == "blocked":
                user.is_blocked = True
            elif case == "deleted":
                user.deleted_at = datetime.now(UTC)
                user.is_blocked, user.role = True, UserRole.CUSTOMER
            elif case == "expired":
                record.created_at = datetime.now(UTC) - timedelta(days=2)
                record.expires_at = datetime.now(UTC) - timedelta(seconds=1)
            else:
                session.delete(record)
    response = ctx.client.post(
        review_url(published_product), json={"rating": 5}, headers=ctx.headers
    )
    status, code = {
        "blocked": (403, "ACCOUNT_BLOCKED"),
        "expired": (401, "SESSION_EXPIRED"),
    }.get(case, (401, "AUTH_REQUIRED"))
    assert_error(response, status, code)
    assert review_count(ctx) == 0


@pytest.mark.parametrize("case", ["missing", "mismatch", "origin", "forged-cookie"])
def test_publication_rejects_invalid_csrf_without_writing(
    staff_catalog: CatalogContext, published_product: int, case: str
) -> None:
    ctx = staff_catalog
    headers = ctx.headers
    if case == "missing":
        del headers["X-CSRF-Token"]
    elif case == "mismatch":
        headers["X-CSRF-Token"] = "wrong"
    elif case == "origin":
        headers["Origin"] = "https://other.example"
    else:
        ctx.client.cookies.delete("csrf_token")
        ctx.client.cookies.set("csrf_token", "forged")
        headers["X-CSRF-Token"] = "forged"
    response = ctx.client.post(review_url(published_product), json={"rating": 5}, headers=headers)
    assert response.status_code == 403, response.text
    assert_private(response)
    assert review_count(ctx) == 0


def hide_product(session: Session, product_id: int, case: str) -> str:
    product = session.get_one(Product, product_id)
    sku = session.scalar(select(Sku).where(Sku.product_id == product_id))
    assert sku is not None
    if case in {"draft", "archived"}:
        product.status = ProductStatus.DRAFT if case == "draft" else ProductStatus.ARCHIVED
        table = "products"
    elif case == "unpublished":
        product.published_at = None
        table = "products"
    elif case == "brand":
        session.get_one(Brand, product.brand_id).is_active = False
        table = "brands"
    elif case in {"category", "ancestor"}:
        category = session.get_one(Category, product.category_id)
        session.get_one(Category, category.parent_id or category.id).is_active = False
        table = "categories"
    elif case == "sku":
        sku.is_active = False
        table = "skus"
    else:
        session.execute(delete(Inventory).where(Inventory.sku_id == sku.id))
        table = "inventory"
    session.flush()
    return table


@pytest.mark.parametrize(
    "case",
    [
        "unknown",
        "draft",
        "archived",
        "unpublished",
        "brand",
        "category",
        "ancestor",
        "sku",
        "inventory",
    ],
)
def test_creation_uses_public_catalog_visibility(
    staff_catalog: CatalogContext, published_product: int, case: str
) -> None:
    ctx = staff_catalog
    product_id = published_product
    with ctx.database.sessions.begin() as session:
        if case == "ancestor":
            parent = Category(name="Родитель", slug="parent")
            session.add(parent)
            session.flush()
            session.get_one(Category, ctx.category.id).parent_id = parent.id
        if case == "unknown":
            product_id += 9999
        else:
            hide_product(session, product_id, case)
    response = ctx.client.post(review_url(product_id), json={"rating": 5}, headers=ctx.headers)
    assert_error(response, 404, "PRODUCT_NOT_FOUND")
    assert review_count(ctx) == 0


@pytest.mark.parametrize("hidden", [False, True])
def test_repeat_conflicts_without_changing_the_existing_review(
    staff_catalog: CatalogContext, published_product: int, hidden: bool
) -> None:
    ctx = staff_catalog
    response = ctx.client.post(
        review_url(published_product), json={"rating": 5, "comment": "Чай"}, headers=ctx.headers
    )
    assert response.status_code == 201, response.text
    if hidden:
        with ctx.database.sessions.begin() as session:
            moderator = create_account(
                ctx.database,
                ctx.actor.user.password_hash,
                email="moderator@example.com",
                role=UserRole.ADMIN,
            )
            review = session.get_one(ProductReview, response.json()["id"])
            review.is_hidden, review.hidden_reason = True, "Причина скрытия"
            review.hidden_at, review.hidden_by = datetime.now(UTC), moderator.user.id
    before = ctx.client.get(review_url(published_product) + "/me").json()
    for body in ({"rating": 5, "comment": "Чай"}, {"rating": 1, "comment": "Другой"}):
        repeated = ctx.client.post(review_url(published_product), json=body, headers=ctx.headers)
        assert_error(repeated, 409, "REVIEW_ALREADY_EXISTS")
        assert ctx.client.get(review_url(published_product) + "/me").json() == before
    assert review_count(ctx) == 1


@pytest.mark.parametrize("same_author", [False, True])
def test_parallel_http_publications_are_atomic(
    staff_catalog: CatalogContext, published_product: int, same_author: bool
) -> None:
    ctx = staff_catalog
    other = (
        ctx.actor
        if same_author
        else create_account(ctx.database, ctx.actor.user.password_hash, email="second@example.com")
    )
    barrier = Barrier(2)

    def at_author_lock(*args: object) -> None:
        if "FROM users" in str(args[2]) and "FOR UPDATE" in str(args[2]):
            barrier.wait(timeout=10)

    with ExitStack() as stack:
        apps = [create_app(ctx.settings) for _ in range(2)]
        clients = [
            stack.enter_context(TestClient(app, raise_server_exceptions=False)) for app in apps
        ]
        headers = []
        # Initialize FastAPI route schemas serially; only actual publications race.
        for client, account in zip(clients, (ctx.actor, other), strict=True):
            client.cookies.set("midori_session", account.token)
            assert client.get("/api/v1/auth/csrf").status_code == 204
            header = {"Origin": "http://testserver", "X-CSRF-Token": client.cookies["csrf_token"]}
            assert (
                client.post(
                    review_url(published_product), json={"rating": 0}, headers=header
                ).status_code
                == 422
            )
            headers.append(header)
        engines = [app.state.database.engine for app in apps]
        for engine in engines:
            event.listen(engine, "before_cursor_execute", at_author_lock)
        try:
            with ThreadPoolExecutor(max_workers=2) as pool:
                futures = [
                    pool.submit(
                        client.post,
                        review_url(published_product),
                        json={"rating": 5},
                        headers=header,
                    )
                    for client, header in zip(clients, headers, strict=True)
                ]
                results = [future.result(timeout=20) for future in futures]
        finally:
            for engine in engines:
                event.remove(engine, "before_cursor_execute", at_author_lock)
    assert sorted(result.status_code for result in results) == (
        [201, 409] if same_author else [201, 201]
    ), [result.text for result in results]
    assert review_count(ctx) == (1 if same_author else 2)
    for result in results:
        assert_private(result)


@pytest.mark.parametrize("case", ["blocked", "revoked", "deleted"])
def test_waiting_publication_rechecks_author_and_session(
    staff_catalog: CatalogContext, published_product: int, case: str
) -> None:
    ctx = staff_catalog
    reached_lock = Event()

    def at_author_lock(*args: object) -> None:
        if "FROM users" in str(args[2]) and "FOR UPDATE" in str(args[2]):
            reached_lock.set()

    def publish() -> object:
        with ctx.database.sessions() as session:
            return product_reviews.create_review(
                session, ctx.actor.token, published_product, ReviewCreateRequest(rating=5)
            )

    with ctx.database.sessions() as changing, ThreadPoolExecutor(max_workers=1) as pool:
        user = changing.scalar(select(User).where(User.id == ctx.actor.user.id).with_for_update())
        assert user is not None
        event.listen(ctx.database.engine, "before_cursor_execute", at_author_lock)
        try:
            future = pool.submit(publish)
            assert reached_lock.wait(timeout=5)
            if case == "blocked":
                user.is_blocked = True
            elif case == "deleted":
                user.deleted_at = datetime.now(UTC)
                user.is_blocked, user.role = True, UserRole.CUSTOMER
            else:
                changing.execute(delete(UserSession).where(UserSession.user_id == user.id))
            changing.commit()
            with pytest.raises(ApiError) as caught:
                future.result(timeout=10)
            assert caught.value.code == (
                "ACCOUNT_BLOCKED" if case == "blocked" else "AUTH_REQUIRED"
            )
        finally:
            changing.rollback()
            event.remove(ctx.database.engine, "before_cursor_execute", at_author_lock)
    assert review_count(ctx) == 0


@pytest.mark.parametrize("case", ["archived", "brand", "category", "sku", "inventory"])
def test_waiting_publication_rechecks_catalog_after_writer_commits(
    staff_catalog: CatalogContext, published_product: int, case: str
) -> None:
    ctx = staff_catalog
    reached_lock = Event()

    def publish() -> object:
        with ctx.database.sessions() as session:
            return product_reviews.create_review(
                session, ctx.actor.token, published_product, ReviewCreateRequest(rating=5)
            )

    with ctx.database.sessions() as changing, ThreadPoolExecutor(max_workers=1) as pool:
        table = hide_product(changing, published_product, case)

        def at_catalog_lock(*args: object) -> None:
            if f"FROM {table}" in str(args[2]) and "FOR SHARE" in str(args[2]):
                reached_lock.set()

        event.listen(ctx.database.engine, "before_cursor_execute", at_catalog_lock)
        try:
            future = pool.submit(publish)
            assert reached_lock.wait(timeout=5)
            changing.commit()
            with pytest.raises(ApiError) as caught:
                future.result(timeout=10)
            assert caught.value.code == "PRODUCT_NOT_FOUND"
        finally:
            changing.rollback()
            event.remove(ctx.database.engine, "before_cursor_execute", at_catalog_lock)
    assert review_count(ctx) == 0


@pytest.mark.parametrize("point", ["flush", "commit", "response"])
def test_publication_failure_rolls_back_without_claiming_success(
    staff_catalog: CatalogContext,
    published_product: int,
    monkeypatch: pytest.MonkeyPatch,
    point: str,
) -> None:
    ctx = staff_catalog
    flush = Session.flush

    def fail(*args: object, **kwargs: object) -> None:
        raise RuntimeError("private-database-detail")

    def fail_review_flush(session: Session, *args: Any, **kwargs: Any) -> None:
        if any(isinstance(item, ProductReview) for item in session.new):
            fail()
        flush(session, *args, **kwargs)

    with monkeypatch.context() as patch:
        if point == "response":
            patch.setattr(product_reviews, "OwnReviewResponse", fail)
        elif point == "flush":
            patch.setattr(Session, "flush", fail_review_flush)
        else:
            patch.setattr(Session, point, fail)
        response = ctx.client.post(
            review_url(published_product), json={"rating": 5}, headers=ctx.headers
        )
    assert_error(response, 500, "INTERNAL_ERROR")
    assert "private-" not in response.text
    assert review_count(ctx) == 0
    assert (
        ctx.client.post(
            review_url(published_product), json={"rating": 5}, headers=ctx.headers
        ).status_code
        == 201
    )


def test_database_unique_violation_maps_to_the_same_safe_conflict(
    staff_catalog: CatalogContext, published_product: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    ctx = staff_catalog
    assert (
        ctx.client.post(
            review_url(published_product), json={"rating": 5}, headers=ctx.headers
        ).status_code
        == 201
    )
    with ctx.database.sessions() as session:
        scalar = session.scalar

        def hide_precheck(statement: Any, *args: Any, **kwargs: Any) -> Any:
            if "FROM product_reviews" in str(statement):
                return None
            return scalar(statement, *args, **kwargs)

        monkeypatch.setattr(session, "scalar", hide_precheck)
        with pytest.raises(ApiError) as caught:
            product_reviews.create_review(
                session, ctx.actor.token, published_product, ReviewCreateRequest(rating=1)
            )
        assert caught.value.code == "REVIEW_ALREADY_EXISTS"
        assert session.in_transaction() is False
    assert review_count(ctx) == 1


def test_other_integrity_failure_is_not_misreported_as_a_duplicate(
    staff_catalog: CatalogContext, published_product: int
) -> None:
    ctx = staff_catalog
    with ctx.database.sessions() as session:
        with pytest.raises(IntegrityError):
            product_reviews.create_review(
                session,
                ctx.actor.token,
                published_product,
                ReviewCreateRequest.model_construct(rating=6),
            )
        assert session.in_transaction() is False
    assert review_count(ctx) == 0


def test_lost_response_is_recovered_by_own_read_without_republishing(
    staff_catalog: CatalogContext, published_product: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    ctx = staff_catalog
    create = product_reviews.create_review

    def lose_response(*args: Any, **kwargs: Any) -> object:
        create(*args, **kwargs)
        raise RuntimeError("Connection lost after commit")

    with monkeypatch.context() as patch:
        patch.setattr(product_reviews, "create_review", lose_response)
        response = ctx.client.post(
            review_url(published_product), json={"rating": 5}, headers=ctx.headers
        )
    assert_error(response, 500, "INTERNAL_ERROR")
    own = ctx.client.get(review_url(published_product) + "/me").json()["review"]
    assert own["rating"] == 5 and own["version"] == 1
    retry = ctx.client.post(review_url(published_product), json={"rating": 5}, headers=ctx.headers)
    assert_error(retry, 409, "REVIEW_ALREADY_EXISTS")
    assert ctx.client.get(review_url(published_product) + "/me").json()["review"] == own
    assert review_count(ctx) == 1
