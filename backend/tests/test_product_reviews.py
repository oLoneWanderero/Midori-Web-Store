"""Review reads preserve visibility, ownership, privacy and a consistent SQL snapshot."""

from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, datetime
from decimal import Decimal
from typing import Any

import pytest
from fastapi.testclient import TestClient
from httpx2 import Response
from order_helpers import Account, create_account
from sqlalchemy import Connection, ExecutionContext, delete, event, func, select, update
from sqlalchemy.exc import SQLAlchemyError

from app.core.config import Settings
from app.core.passwords import hash_password
from app.db.session import Database
from app.main import create_app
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
    UserRole,
    UserSession,
)

pytestmark = pytest.mark.postgres
ADMIN = "/api/v1/admin/reviews"
PUBLIC_FIELDS = {"id", "rating", "comment", "author_name", "created_at", "updated_at"}
OWN_FIELDS = PUBLIC_FIELDS | {"product_id", "version", "is_hidden", "hidden_reason"}
ADMIN_FIELDS = OWN_FIELDS | {"author_id", "product_name", "product_slug", "hidden_at", "hidden_by"}
NOW = datetime(2026, 11, 12, 4, tzinfo=UTC)


@dataclass
class ReviewContext:
    database: Database
    api_database: Database
    client: TestClient
    owner: Account
    admin: Account
    staff: Account
    product_id: int
    archived_id: int
    empty_id: int
    root_id: int
    visible_ids: list[int]
    hidden_id: int
    deleted_id: int
    archived_review_id: int

    @property
    def path(self) -> str:
        return f"/api/v1/products/{self.product_id}/reviews"

    def sign_in(self, account: Account) -> None:
        self.client.cookies.clear()
        self.client.cookies.set("midori_session", account.token)


@pytest.fixture(scope="module")
def password_hash() -> str:
    return hash_password("review-read-test-password")


@pytest.fixture
def reviews(migrated_database: Database, password_hash: str) -> Iterator[ReviewContext]:
    owner = create_account(migrated_database, password_hash, email="owner-private@example.test")
    admin = create_account(
        migrated_database, password_hash, email="admin-private@example.test", role=UserRole.ADMIN
    )
    staff = create_account(
        migrated_database, password_hash, email="staff-private@example.test", role=UserRole.STAFF
    )
    with migrated_database.sessions.begin() as session:
        root = Category(name="Напитки", slug="drinks")
        leaf = Category(name="Чай", slug="tea", parent=root)
        brand = Brand(name="Мидори", slug="midori")
        products = []
        for n in range(3):
            product = Product(
                name=f"Чай {n}",
                slug=f"tea-{n}",
                category=leaf,
                brand=brand,
                country_of_origin="JP",
                status=ProductStatus.PUBLISHED,
                published_at=NOW,
                sku=Sku(
                    sku=f"REVIEW-{n}",
                    price=Decimal("100"),
                    net_quantity=Decimal("1"),
                    net_unit=NetUnit.PCS,
                ),
            )
            session.add(product)
            session.flush()
            session.add(Inventory(sku_id=product.sku.id, on_hand=0, reserved=0))
            products.append(product)
        products[1].status = ProductStatus.ARCHIVED
        deleted = User(
            name="Удалённый пользователь",
            email="deleted-private@account.invalid",
            password_hash=password_hash,
            is_blocked=True,
            deleted_at=NOW,
        )
        session.add(deleted)
        session.flush()
        values = [
            ProductReview(
                product_id=products[0].id,
                user_id=owner.user.id,
                rating=5,
                comment="Чай <script>как обычный текст</script>",
                created_at=NOW,
                updated_at=NOW,
            ),
            ProductReview(
                product_id=products[0].id,
                user_id=admin.user.id,
                rating=2,
                comment="Скрытый отзыв",
                is_hidden=True,
                hidden_reason="Причина скрытия",
                hidden_at=NOW,
                hidden_by=admin.user.id,
                version=2,
                created_at=NOW,
                updated_at=NOW,
            ),
            ProductReview(
                product_id=products[0].id,
                user_id=deleted.id,
                rating=1,
                created_at=NOW,
                updated_at=NOW,
            ),
            ProductReview(
                product_id=products[0].id,
                user_id=staff.user.id,
                rating=4,
                created_at=NOW,
                updated_at=NOW,
            ),
            ProductReview(
                product_id=products[1].id,
                user_id=owner.user.id,
                rating=3,
                created_at=NOW,
                updated_at=NOW,
            ),
        ]
        session.add_all(values)
        session.flush()
        ids = [value.id for value in values]
    app = create_app(
        Settings(database_url=migrated_database.engine.url.render_as_string(hide_password=False))
    )
    with TestClient(app, raise_server_exceptions=False) as client:
        yield ReviewContext(
            database=migrated_database,
            api_database=app.state.database,
            client=client,
            owner=owner,
            admin=admin,
            staff=staff,
            product_id=products[0].id,
            archived_id=products[1].id,
            empty_id=products[2].id,
            root_id=root.id,
            visible_ids=[ids[3], ids[0]],
            hidden_id=ids[1],
            deleted_id=ids[2],
            archived_review_id=ids[4],
        )


def assert_private(response: Response) -> None:
    assert response.headers["Cache-Control"] == "no-store"
    assert "cookie" in {part.strip().lower() for part in response.headers["Vary"].split(",")}
    assert "set-cookie" not in response.headers


def test_public_read_is_anonymous_safe_ordered_and_includes_out_of_stock(
    reviews: ReviewContext,
) -> None:
    ctx = reviews
    for cookie in (None, "invalid-session"):
        if cookie:
            ctx.client.cookies.set("midori_session", cookie)
        response = ctx.client.get(ctx.path)
        assert response.status_code == 200, response.text
        data = response.json()
        assert data["total"] == 2 and data["page"] == 1 and data["page_size"] == 10
        assert [item["id"] for item in data["items"]] == ctx.visible_ids
        assert all(set(item) == PUBLIC_FIELDS for item in data["items"])
        assert data["items"][0]["comment"] is None
        assert data["items"][1]["comment"] == "Чай <script>как обычный текст</script>"
        assert data["items"][1]["created_at"].endswith("Z")
        assert response.headers["Cache-Control"] == "no-store"
        assert "set-cookie" not in response.headers
        assert "private@" not in response.text and ctx.owner.token not in response.text
        assert ctx.owner.user.password_hash not in response.text


def test_public_pagination_empty_products_and_far_pages_keep_total(reviews: ReviewContext) -> None:
    ctx = reviews
    for page, expected in (
        (1, ctx.visible_ids[:1]),
        (2, ctx.visible_ids[1:]),
        (3, []),
        (2**53 - 1, []),
    ):
        response = ctx.client.get(ctx.path, params={"page": page, "page_size": 1})
        assert response.status_code == 200, response.text
        data = response.json()
        assert [item["id"] for item in data["items"]] == expected
        assert (data["total"], data["page"], data["page_size"]) == (2, page, 1)
    assert ctx.client.get(f"/api/v1/products/{ctx.empty_id}/reviews").json() == {
        "items": [],
        "total": 0,
        "page": 1,
        "page_size": 10,
    }


@pytest.mark.parametrize(
    "change", ["draft", "archived", "unpublished", "brand", "root", "leaf", "sku", "inventory"]
)
def test_public_visibility_matches_catalog_while_own_review_remains_available(
    reviews: ReviewContext, change: str
) -> None:
    ctx = reviews
    with ctx.database.sessions.begin() as session:
        product = session.get(Product, ctx.product_id)
        assert product is not None
        if change in {"draft", "archived"}:
            product.status = ProductStatus(change.upper())
        elif change == "unpublished":
            product.published_at = None
        elif change == "brand":
            product.brand.is_active = False
        elif change == "root":
            session.execute(
                update(Category).where(Category.id == ctx.root_id).values(is_active=False)
            )
        elif change == "leaf":
            product.category.is_active = False
        elif change == "sku":
            product.sku.is_active = False
        else:
            session.execute(delete(Inventory).where(Inventory.sku_id == product.sku.id))
    missing = ctx.client.get(ctx.path)
    assert missing.status_code == 404
    assert missing.json()["error"]["code"] == "PRODUCT_NOT_FOUND"
    ctx.sign_in(ctx.owner)
    own = ctx.client.get(ctx.path + "/me")
    assert own.status_code == 200, own.text
    assert own.json()["review"]["id"] == ctx.visible_ids[1]


@pytest.mark.parametrize("role", list(UserRole))
def test_any_logged_in_role_reads_only_its_own_review_independent_of_public_page(
    reviews: ReviewContext, role: UserRole
) -> None:
    ctx = reviews
    with ctx.database.sessions.begin() as session:
        session.execute(update(User).where(User.id == ctx.owner.user.id).values(role=role))
    ctx.sign_in(ctx.owner)
    assert (
        ctx.client.get(ctx.path, params={"page_size": 1}).json()["items"][0]["id"]
        != ctx.visible_ids[1]
    )
    response = ctx.client.get(ctx.path + "/me")
    assert response.status_code == 200, response.text
    assert_private(response)
    assert set(response.json()) == {"review"}
    own = response.json()["review"]
    assert set(own) == OWN_FIELDS
    assert own["id"] == ctx.visible_ids[1] and own["version"] == 1 and not own["is_hidden"]
    assert own["hidden_reason"] is None


def test_author_reads_hidden_review_reason_and_archived_review(reviews: ReviewContext) -> None:
    ctx = reviews
    ctx.sign_in(ctx.admin)
    response = ctx.client.get(ctx.path + "/me")
    own = response.json()["review"]
    assert response.status_code == 200 and set(own) == OWN_FIELDS
    assert own["id"] == ctx.hidden_id and own["is_hidden"] and own["version"] == 2
    assert own["hidden_reason"] == "Причина скрытия"
    ctx.sign_in(ctx.owner)
    archived = ctx.client.get(f"/api/v1/products/{ctx.archived_id}/reviews/me")
    assert archived.status_code == 200 and archived.json()["review"]["id"] == ctx.archived_review_id
    assert ctx.client.get(f"/api/v1/products/{ctx.empty_id}/reviews/me").json() == {"review": None}
    ctx.sign_in(ctx.staff)
    assert ctx.client.get(f"/api/v1/products/{ctx.archived_id}/reviews/me").status_code == 404
    assert ctx.client.get("/api/v1/products/9007199254740991/reviews/me").status_code == 404


def test_public_name_is_current_and_account_block_does_not_hide_previous_reviews(
    reviews: ReviewContext,
) -> None:
    ctx = reviews
    with ctx.database.sessions.begin() as session:
        session.execute(
            update(User)
            .where(User.id == ctx.owner.user.id)
            .values(name="Новое имя", is_blocked=True)
        )
    public = ctx.client.get(ctx.path).json()["items"]
    assert [item["id"] for item in public] == ctx.visible_ids
    assert public[1]["author_name"] == "Новое имя"
    ctx.sign_in(ctx.owner)
    response = ctx.client.get(ctx.path + "/me")
    assert response.status_code == 403 and response.json()["error"]["code"] == "ACCOUNT_BLOCKED"
    assert_private(response)


@pytest.mark.parametrize("identity", ["guest", "invalid", "expired", "deleted"])
def test_private_reads_deny_missing_invalid_expired_or_deleted_sessions(
    reviews: ReviewContext, identity: str
) -> None:
    ctx = reviews
    if identity == "invalid":
        ctx.client.cookies.set("midori_session", "invalid-session")
    elif identity in {"expired", "deleted"}:
        ctx.sign_in(ctx.owner)
        with ctx.database.sessions.begin() as session:
            if identity == "expired":
                session.execute(
                    update(UserSession)
                    .where(UserSession.user_id == ctx.owner.user.id)
                    .values(
                        created_at=datetime(2020, 1, 1, tzinfo=UTC),
                        expires_at=datetime(2020, 1, 2, tzinfo=UTC),
                    )
                )
            else:
                session.execute(
                    update(User)
                    .where(User.id == ctx.owner.user.id)
                    .values(is_blocked=True, deleted_at=NOW)
                )
    for path in (ctx.path + "/me", ADMIN, f"{ADMIN}/{ctx.hidden_id}"):
        response = ctx.client.get(path)
        assert response.status_code == 401, response.text
        assert_private(response)


@pytest.mark.parametrize("account", ["owner", "staff"])
def test_only_current_admin_role_reads_moderation_data(
    reviews: ReviewContext, account: str
) -> None:
    ctx = reviews
    ctx.sign_in(getattr(ctx, account))
    for path in (ADMIN, f"{ADMIN}/{ctx.hidden_id}"):
        response = ctx.client.get(path)
        assert response.status_code == 403 and response.json()["error"]["code"] == "FORBIDDEN"
        assert_private(response)
    ctx.sign_in(ctx.admin)
    assert ctx.client.get(ADMIN).status_code == 200
    with ctx.database.sessions.begin() as session:
        session.execute(
            update(User).where(User.id == ctx.admin.user.id).values(role=UserRole.STAFF)
        )
    assert ctx.client.get(ADMIN).status_code == 403


def test_admin_filters_paginates_and_reads_hidden_and_archived_details(
    reviews: ReviewContext,
) -> None:
    ctx = reviews
    ctx.sign_in(ctx.admin)
    cases: list[tuple[dict[str, str | int], int]] = [
        ({}, 4),
        ({"product_id": ctx.product_id}, 3),
        ({"is_hidden": "true"}, 1),
        ({"is_hidden": "false"}, 3),
        ({"product_id": ctx.product_id, "is_hidden": "false"}, 2),
        ({"product_id": 9007199254740991}, 0),
    ]
    for filters, count in cases:
        response = ctx.client.get(ADMIN, params=filters)
        assert response.status_code == 200, response.text
        assert_private(response)
        assert response.json()["total"] == len(response.json()["items"]) == count
        assert all(set(item) == ADMIN_FIELDS for item in response.json()["items"])
        assert "private@" not in response.text and ctx.admin.token not in response.text
    first = ctx.client.get(ADMIN, params={"page_size": 1}).json()
    second = ctx.client.get(ADMIN, params={"page_size": 1, "page": 2}).json()
    assert first["items"][0]["id"] == ctx.archived_review_id
    assert first["items"][0]["id"] != second["items"][0]["id"]
    assert ctx.client.get(ADMIN, params={"page": 100}).json() == {
        "items": [],
        "total": 4,
        "page": 100,
        "page_size": 10,
    }
    hidden = ctx.client.get(f"{ADMIN}/{ctx.hidden_id}")
    assert hidden.status_code == 200 and set(hidden.json()) == ADMIN_FIELDS
    assert hidden.json()["hidden_by"] == ctx.admin.user.id
    assert hidden.json()["hidden_at"].endswith("Z") and hidden.json()["is_hidden"]
    for review_id in (ctx.deleted_id, 9007199254740991):
        response = ctx.client.get(f"{ADMIN}/{review_id}")
        assert (
            response.status_code == 404 and response.json()["error"]["code"] == "REVIEW_NOT_FOUND"
        )
        assert_private(response)


def test_private_queries_and_ids_reject_unknown_fields_and_invalid_values(
    reviews: ReviewContext,
) -> None:
    ctx = reviews
    ctx.sign_in(ctx.admin)
    cases: list[tuple[str, dict[str, str]]] = [
        (ctx.path + "/me", {"page": "1"}),
        (ctx.path + "/me", {"user_id": str(ctx.owner.user.id)}),
        (f"{ADMIN}/{ctx.hidden_id}", {"page": "1"}),
        (ADMIN, {"private-field": "private-value"}),
        (ADMIN, {"product_id": "0"}),
        (ADMIN, {"product_id": "1.0"}),
        (ADMIN, {"product_id": str(2**53)}),
        (ADMIN, {"page": "1.0"}),
        (ADMIN, {"page_size": "101"}),
        *[(ADMIN, {"is_hidden": value}) for value in ("1", "0", "yes", "on", "True", "FALSE", "")],
    ]
    for path, params in cases:
        response = ctx.client.get(path, params=params)
        assert response.status_code == 422, response.text
        assert response.json()["error"]["code"] == "VALIDATION_ERROR"
        assert_private(response)
        assert "private-" not in response.text
    for invalid in ("0", "-1", "1.0", "private-value", str(2**53)):
        for path in (f"/api/v1/products/{invalid}/reviews/me", f"{ADMIN}/{invalid}"):
            response = ctx.client.get(path)
            assert response.status_code == 422, response.text
            assert_private(response)
            assert "private-" not in response.text


def test_response_validation_does_not_return_partial_unsafe_identifiers(
    reviews: ReviewContext,
) -> None:
    ctx = reviews
    with ctx.database.sessions.begin() as session:
        session.execute(
            update(ProductReview).where(ProductReview.id == ctx.visible_ids[0]).values(id=2**53)
        )
    response = ctx.client.get(ctx.path)
    assert response.status_code == 500
    assert response.json()["error"]["code"] == "INTERNAL_ERROR"
    assert "items" not in response.json() and "9007199254740992" not in response.text


def test_each_read_uses_one_data_query_without_n_plus_one_or_commits(
    reviews: ReviewContext,
) -> None:
    ctx = reviews
    statements: list[str] = []

    def record(
        connection: Connection,
        cursor: Any,
        statement: str,
        parameters: Any,
        context: ExecutionContext,
        executemany: bool,
    ) -> None:
        statements.append(statement)

    for path, account, expected_queries in (
        (ctx.path, None, 1),
        (ctx.path + "/me", ctx.owner, 3),
        (ADMIN, ctx.admin, 3),
        (f"{ADMIN}/{ctx.hidden_id}", ctx.admin, 3),
    ):
        ctx.client.cookies.clear()
        if account:
            ctx.sign_in(account)
        statements.clear()
        event.listen(ctx.api_database.engine, "before_cursor_execute", record)
        try:
            response = ctx.client.get(path)
        finally:
            event.remove(ctx.api_database.engine, "before_cursor_execute", record)
        assert response.status_code == 200, response.text
        assert len(statements) == expected_queries  # Session and account queries for private reads.
        assert all(
            statement.lstrip().upper().startswith(("SELECT", "WITH")) for statement in statements
        )
    with ctx.database.sessions() as session:
        assert session.scalar(select(func.count()).select_from(ProductReview)) == 5


def test_public_visibility_items_and_total_share_one_snapshot(reviews: ReviewContext) -> None:
    ctx = reviews
    statements: list[str] = []

    def archive(
        connection: Connection,
        cursor: Any,
        statement: str,
        parameters: Any,
        context: ExecutionContext,
        executemany: bool,
    ) -> None:
        statements.append(statement)
        with ctx.database.sessions.begin() as other:
            other.execute(
                update(Product)
                .where(Product.id == ctx.product_id)
                .values(status=ProductStatus.ARCHIVED)
            )

    event.listen(ctx.api_database.engine, "after_cursor_execute", archive)
    try:
        response = ctx.client.get(ctx.path)
    finally:
        event.remove(ctx.api_database.engine, "after_cursor_execute", archive)
    assert response.status_code == 200 and response.json()["total"] == 2
    assert [item["id"] for item in response.json()["items"]] == ctx.visible_ids
    assert len(statements) == 1
    assert ctx.client.get(ctx.path).status_code == 404


def test_admin_count_and_items_share_one_snapshot_during_hiding(reviews: ReviewContext) -> None:
    ctx = reviews
    ctx.sign_in(ctx.admin)

    def hide(
        connection: Connection,
        cursor: Any,
        statement: str,
        parameters: Any,
        context: ExecutionContext,
        executemany: bool,
    ) -> None:
        if "matching_reviews" in statement:
            with ctx.database.sessions.begin() as other:
                other.execute(
                    update(ProductReview)
                    .where(ProductReview.id == ctx.visible_ids[1])
                    .values(
                        is_hidden=True,
                        hidden_reason="Причина скрытия",
                        hidden_at=NOW,
                        hidden_by=ctx.admin.user.id,
                        version=2,
                    )
                )

    event.listen(ctx.api_database.engine, "after_cursor_execute", hide)
    try:
        response = ctx.client.get(
            ADMIN, params={"product_id": ctx.product_id, "is_hidden": "false"}
        )
    finally:
        event.remove(ctx.api_database.engine, "after_cursor_execute", hide)
    assert response.status_code == 200 and response.json()["total"] == 2
    assert len(response.json()["items"]) == 2
    assert (
        ctx.client.get(ADMIN, params={"product_id": ctx.product_id, "is_hidden": "false"}).json()[
            "total"
        ]
        == 1
    )


def test_database_failures_have_safe_errors_and_private_headers(reviews: ReviewContext) -> None:
    ctx = reviews

    def fail(
        connection: Connection,
        cursor: Any,
        statement: str,
        parameters: Any,
        context: ExecutionContext,
        executemany: bool,
    ) -> None:
        if "product_reviews" in statement:
            raise SQLAlchemyError("private-query-and-credentials")

    ctx.sign_in(ctx.admin)
    event.listen(ctx.api_database.engine, "before_cursor_execute", fail)
    try:
        for path in (ctx.path, ctx.path + "/me", ADMIN, f"{ADMIN}/{ctx.hidden_id}"):
            response = ctx.client.get(path)
            assert response.status_code == 500
            assert response.json()["error"]["code"] == "INTERNAL_ERROR"
            assert response.json()["request_id"] == response.headers["X-Request-ID"]
            assert "private-" not in response.text
            assert response.headers["Cache-Control"] == "no-store"
            if path != ctx.path:
                assert_private(response)
    finally:
        event.remove(ctx.api_database.engine, "before_cursor_execute", fail)
