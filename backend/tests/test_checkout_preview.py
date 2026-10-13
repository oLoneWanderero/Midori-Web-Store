"""Current checkout calculations stay private, consistent and free of business writes."""

from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from threading import Event

import pytest
from fastapi.testclient import TestClient
from httpx2 import Response
from sqlalchemy import delete, event, select, update
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.http import Application
from app.core.passwords import hash_password
from app.core.session_tokens import generate_session_token, hash_session_token
from app.db.session import Database
from app.main import create_app
from app.models import (
    Brand,
    Cart,
    CartItem,
    Category,
    Inventory,
    Product,
    ProductImage,
    ProductStatus,
    Sku,
    User,
    UserRole,
    UserSession,
)
from app.services import cart
from app.services.catalog_seed import seed_catalog

pytestmark = pytest.mark.postgres
PATH = "/api/v1/checkout/preview"
CART = "/api/v1/cart"
EMPTY = {"items": [], "total_quantity": 0, "total": "0.00", "currency": "RUB"}


@pytest.fixture(scope="module")
def password_hash() -> str:
    return hash_password("test-password-123")


@pytest.fixture
def skus(migrated_database: Database) -> list[Sku]:
    with migrated_database.sessions() as session:
        seed_catalog(session, product_count=3)
        skus = list(session.scalars(select(Sku).order_by(Sku.id)))
        category_id = session.scalar(select(Category.id).where(Category.slug == "demo-cleansing"))
        assert category_id is not None
        session.execute(
            update(Product).where(Product.id == skus[1].product_id).values(category_id=category_id)
        )
        session.commit()
        return skus


@pytest.fixture
def client(migrated_database: Database, skus: list[Sku]) -> Iterator[TestClient]:
    settings = Settings(
        database_url=migrated_database.engine.url.render_as_string(hide_password=False)
    )
    with TestClient(create_app(settings), raise_server_exceptions=False) as browser:
        assert browser.get("/api/v1/auth/csrf").status_code == 204
        yield browser


def headers(client: TestClient) -> dict[str, str]:
    return {"Origin": "http://testserver", "X-CSRF-Token": client.cookies["csrf_token"]}


def preview(client: TestClient) -> Response:
    return client.post(PATH, headers=headers(client))


def add(client: TestClient, sku: Sku, quantity: int) -> None:
    response = client.post(
        CART + "/items", headers=headers(client), json={"sku_id": sku.id, "quantity": quantity}
    )
    assert response.status_code == 200, response.text


def sign_in(client: TestClient, database: Database, password_hash: str, role: UserRole) -> User:
    token = generate_session_token()
    with database.sessions.begin() as session:
        user = User(
            name="Покупатель", email="anna@example.com", password_hash=password_hash, role=role
        )
        session.add(user)
        session.flush()
        session.add(
            UserSession(
                user_id=user.id,
                token_hash=hash_session_token(token),
                expires_at=datetime.now(UTC) + timedelta(hours=1),
            )
        )
    client.cookies.set("midori_session", token)
    assert client.get("/api/v1/auth/csrf").status_code == 204
    return user


def state(database: Database) -> dict[str, list[tuple[object, ...]]]:
    with database.sessions() as session:
        return {
            model.__tablename__: [
                tuple(row)
                for row in session.execute(
                    select(model.__table__).order_by(*model.__table__.primary_key)
                )
            ]
            for model in (
                Cart,
                CartItem,
                Inventory,
                Product,
                Sku,
                ProductImage,
                Brand,
                Category,
                User,
                UserSession,
            )
        }


def assert_error(response: Response, status: int, code: str) -> None:
    assert response.status_code == status, response.text
    assert response.json()["error"]["code"] == code
    assert response.json()["request_id"] == response.headers["X-Request-ID"]
    assert response.headers["Cache-Control"] == "no-store"
    assert "Set-Cookie" not in response.headers


@pytest.mark.parametrize("body", [None, "{}", "null"])
def test_guest_preview_returns_the_complete_cart_without_changing_data_or_cookies(
    client: TestClient,
    migrated_database: Database,
    skus: list[Sku],
    body: str | None,
) -> None:
    add(client, skus[1], 2)
    add(client, skus[2], 3)
    expected = client.get(CART).json()
    before, cookies = state(migrated_database), dict(client.cookies)
    response = client.post(
        PATH,
        headers={**headers(client), "Content-Type": "application/json"},
        content=body,
    )
    assert response.status_code == 200 and response.json() == expected
    assert expected["total"] == "1879.03" and expected["total_quantity"] == 5
    assert expected["items"][1]["image_url"] is None
    assert "Cookie" in response.headers["Vary"]
    assert response.headers["Cache-Control"] == "no-store"
    assert "Set-Cookie" not in response.headers and dict(client.cookies) == cookies
    assert state(migrated_database) == before
    assert not {"public_id", "reserved_until", "client_request_id"} & response.json().keys()
    assert "guest_token_hash" not in response.text and "on_hand" not in response.text
    assert all(cookie not in response.text for cookie in cookies.values())


@pytest.mark.parametrize("as_account", [False, True])
def test_empty_preview_returns_200_without_creating_a_cart(
    client: TestClient,
    migrated_database: Database,
    password_hash: str,
    as_account: bool,
) -> None:
    if as_account:
        sign_in(client, migrated_database, password_hash, UserRole.CUSTOMER)
    before = state(migrated_database)
    assert preview(client).json() == EMPTY
    assert preview(client).json() == EMPTY
    assert before["carts"] == [] and state(migrated_database) == before


@pytest.mark.parametrize("role", list(UserRole))
def test_account_preview_uses_its_own_cart_and_never_merges_the_guest_cart(
    client: TestClient,
    migrated_database: Database,
    password_hash: str,
    skus: list[Sku],
    role: UserRole,
) -> None:
    add(client, skus[1], 2)
    guest_cookies = dict(client.cookies)
    user = sign_in(client, migrated_database, password_hash, role)
    add(client, skus[2], 3)
    before = state(migrated_database)
    response = preview(client)
    assert response.status_code == 200 and response.json()["total_quantity"] == 3
    assert response.json()["items"][0]["sku_id"] == skus[2].id
    assert state(migrated_database) == before
    client.cookies.clear()
    client.cookies.update(guest_cookies)
    assert preview(client).json()["items"][0]["sku_id"] == skus[1].id
    # A different guest cannot select either saved owner using query parameters.
    client.cookies.clear()
    assert client.get("/api/v1/auth/csrf").status_code == 204
    response = client.post(PATH + f"?user_id={user.id}&cart_id=1", headers=headers(client))
    assert response.status_code == 200 and response.json() == EMPTY
    assert state(migrated_database) == before


def test_each_preview_rereads_saved_positions_and_current_catalog_data(
    client: TestClient,
    migrated_database: Database,
    skus: list[Sku],
) -> None:
    sku = skus[1]
    add(client, sku, 2)
    assert preview(client).json()["total"] == "661.24"
    with migrated_database.sessions.begin() as session:
        session.execute(update(Sku).where(Sku.id == sku.id).values(price=Decimal("0.10")))
        session.execute(
            update(Product)
            .where(Product.id == sku.product_id)
            .values(name="Новое название", slug="updated-product")
        )
        session.execute(
            update(ProductImage)
            .where(ProductImage.product_id == sku.product_id)
            .values(url="/images/updated-product.svg")
        )
        session.execute(update(Inventory).where(Inventory.sku_id == sku.id).values(reserved=21))
        record = session.scalar(select(Cart))
        assert record is not None
        session.execute(update(CartItem).where(CartItem.cart_id == record.id).values(quantity=3))
        session.add(CartItem(cart_id=record.id, sku_id=skus[2].id, quantity=2))
    before = state(migrated_database)
    response = preview(client)
    assert response.status_code == 200
    data = response.json()
    item = data["items"][0]
    assert item["name"] == "Новое название" and item["product_slug"] == "updated-product"
    assert item["image_url"] == "/images/updated-product.svg"
    assert item["quantity"] == 3 and not item["available"]
    assert item["unit_price"] == "0.10" and item["line_total"] == "0.30"
    assert data["total_quantity"] == 5 and data["total"] == "812.16"
    assert state(migrated_database) == before
    assert client.delete(CART + f"/items/{skus[2].id}", headers=headers(client)).status_code == 200
    assert len(preview(client).json()["items"]) == 1
    assert client.delete(CART, headers=headers(client)).status_code == 200
    assert preview(client).json() == EMPTY


@pytest.mark.parametrize(
    "change",
    [
        "draft",
        "archived",
        "unpublished",
        "sku",
        "brand",
        "category",
        "ancestor",
        "stock",
        "zero",
        "reserved",
        "missing_inventory",
    ],
)
def test_preview_keeps_unavailable_positions_and_does_not_correct_quantities(
    client: TestClient,
    migrated_database: Database,
    skus: list[Sku],
    change: str,
) -> None:
    sku = skus[1]
    add(client, sku, 3)
    with migrated_database.sessions.begin() as session:
        product = session.get(Product, sku.product_id)
        assert product is not None
        if change in {"draft", "archived", "unpublished"}:
            product.status = ProductStatus.DRAFT if change == "draft" else ProductStatus.ARCHIVED
            if change == "unpublished":
                product.status, product.published_at = ProductStatus.PUBLISHED, None
        elif change == "sku":
            session.execute(update(Sku).where(Sku.id == sku.id).values(is_active=False))
        elif change == "brand":
            session.execute(
                update(Brand).where(Brand.id == product.brand_id).values(is_active=False)
            )
        elif change in {"category", "ancestor"}:
            category = session.get(Category, product.category_id)
            assert category is not None
            category_id = category.id if change == "category" else category.parent_id
            assert category_id is not None
            session.execute(
                update(Category).where(Category.id == category_id).values(is_active=False)
            )
        elif change == "missing_inventory":
            session.execute(delete(Inventory).where(Inventory.sku_id == sku.id))
        else:
            stock = {
                "stock": {"on_hand": 3, "reserved": 2},
                "zero": {"on_hand": 0, "reserved": 0},
                "reserved": {"on_hand": 22, "reserved": 22},
            }[change]
            session.execute(update(Inventory).where(Inventory.sku_id == sku.id).values(**stock))
    before = state(migrated_database)
    response = preview(client)
    assert response.status_code == 200, response.text
    assert response.json()["items"][0]["quantity"] == 3
    assert response.json()["items"][0]["available"] is False
    assert response.json()["total_quantity"] == 3 and response.json()["total"] == "991.86"
    assert state(migrated_database) == before


@pytest.mark.parametrize("price", ["0.00", "0.10", "9999999999.99"])
def test_preview_preserves_exact_decimal_totals_at_price_and_quantity_boundaries(
    client: TestClient,
    migrated_database: Database,
    skus: list[Sku],
    price: str,
) -> None:
    with migrated_database.sessions.begin() as session:
        session.execute(update(Sku).values(price=Decimal(price)))
        session.execute(update(Inventory).values(on_hand=200, reserved=0))
    for sku in skus[1:]:
        add(client, sku, 99)
    before = state(migrated_database)
    response = preview(client)
    assert response.status_code == 200
    data = response.json()
    assert data["total_quantity"] == 198
    assert data["total"] == f"{Decimal(price) * 198:.2f}"
    assert all(item["line_total"] == f"{Decimal(price) * 99:.2f}" for item in data["items"])
    assert all(item["available"] for item in data["items"])
    assert state(migrated_database) == before


@pytest.mark.parametrize(
    "body",
    [
        '{"items": []}',
        '{"total": "0.00"}',
        '{"unit_price": "0.00"}',
        '{"user_id": 1}',
        '{"cart_id": 1}',
        '{"guest_token_hash": "private-value"}',
        '{"customer_name": "private-value"}',
        "[]",
        "1",
        "false",
        '"private-value"',
        "{",
    ],
)
def test_preview_rejects_cart_prices_owners_contacts_and_malformed_bodies(
    client: TestClient,
    migrated_database: Database,
    skus: list[Sku],
    body: str,
) -> None:
    add(client, skus[1], 2)
    before = state(migrated_database)
    response = client.post(
        PATH, content=body, headers={**headers(client), "Content-Type": "application/json"}
    )
    assert_error(response, 422, "VALIDATION_ERROR")
    assert "private-value" not in response.text and state(migrated_database) == before


@pytest.mark.parametrize(
    "protection", ["missing", "origin", "token", "guest", "duplicate", "no_cookies"]
)
def test_preview_requires_valid_guest_csrf_and_browser_source(
    client: TestClient,
    migrated_database: Database,
    skus: list[Sku],
    protection: str,
) -> None:
    add(client, skus[1], 2)
    before = state(migrated_database)
    request_headers = headers(client)
    if protection == "missing":
        request_headers = {}
    elif protection == "origin":
        request_headers["Origin"] = "https://untrusted.example"
    elif protection == "token":
        request_headers["X-CSRF-Token"] = "invalid"
    elif protection == "guest":
        client.cookies.clear()
        client.cookies.set("midori_guest_session", "invalid")
    elif protection == "duplicate":
        guest = client.cookies["midori_guest_session"]
        csrf = client.cookies["csrf_token"]
        request_headers["Cookie"] = (
            f"midori_guest_session={guest}; midori_guest_session={guest}; csrf_token={csrf}"
        )
    else:
        client.cookies.clear()
    cookies = dict(client.cookies)
    assert_error(client.post(PATH, headers=request_headers), 403, "CSRF_INVALID")
    assert dict(client.cookies) == cookies and state(migrated_database) == before


@pytest.mark.parametrize("session_state", ["malformed", "revoked", "expired", "blocked"])
def test_invalid_account_sessions_cannot_preview_the_guest_cart(
    client: TestClient,
    migrated_database: Database,
    password_hash: str,
    skus: list[Sku],
    session_state: str,
) -> None:
    add(client, skus[1], 2)
    user = sign_in(client, migrated_database, password_hash, UserRole.CUSTOMER)
    with migrated_database.sessions.begin() as session:
        if session_state == "malformed":
            client.cookies.set("midori_session", "invalid")
        elif session_state == "revoked":
            session.execute(delete(UserSession))
        elif session_state == "expired":
            session.execute(
                update(UserSession).values(
                    created_at=datetime.now(UTC) - timedelta(hours=2),
                    expires_at=datetime.now(UTC) - timedelta(seconds=1),
                )
            )
        else:
            session.execute(update(User).where(User.id == user.id).values(is_blocked=True))
    before = state(migrated_database)
    expected = {
        "malformed": (403, "CSRF_INVALID"),
        "revoked": (401, "AUTH_REQUIRED"),
        "expired": (401, "SESSION_EXPIRED"),
        "blocked": (403, "ACCOUNT_BLOCKED"),
    }[session_state]
    assert_error(preview(client), *expected)
    assert state(migrated_database) == before


@pytest.mark.parametrize("as_account", [False, True])
def test_preview_executes_no_business_writes_or_commit(
    client: TestClient,
    migrated_database: Database,
    password_hash: str,
    skus: list[Sku],
    as_account: bool,
) -> None:
    if as_account:
        sign_in(client, migrated_database, password_hash, UserRole.CUSTOMER)
    add(client, skus[1], 2)
    statements: list[str] = []
    commits: list[Session] = []

    def record(
        connection: object,
        cursor: object,
        statement: str,
        parameters: object,
        context: object,
        executemany: bool,
    ) -> None:
        statements.append(statement)

    def before_commit(session: Session) -> None:
        commits.append(session)

    assert isinstance(client.app, Application)
    engine = client.app.state.database.engine
    event.listen(engine, "before_cursor_execute", record)
    event.listen(Session, "before_commit", before_commit)
    try:
        response = preview(client)
    finally:
        event.remove(engine, "before_cursor_execute", record)
        event.remove(Session, "before_commit", before_commit)
    assert response.status_code == 200
    assert not commits
    assert not any(
        statement.lstrip().split()[0] in {"INSERT", "UPDATE", "DELETE"} for statement in statements
    )
    assert not any(
        "FOR SHARE" in statement or ("FROM carts" in statement and "FOR UPDATE" in statement)
        for statement in statements
    )
    assert sum("cart_visible_skus" in statement for statement in statements) == 1


def test_preview_uses_one_snapshot_when_cart_prices_and_stock_change_during_the_read(
    client: TestClient,
    migrated_database: Database,
    skus: list[Sku],
) -> None:
    sku = skus[1]
    add(client, sku, 2)
    original = client.get(CART).json()
    changed = Event()
    reads: list[str] = []

    def after_read(
        connection: object,
        cursor: object,
        statement: str,
        parameters: object,
        context: object,
        executemany: bool,
    ) -> None:
        if "cart_visible_skus" not in statement:
            return
        reads.append(statement)
        if changed.is_set():
            return
        changed.set()
        with migrated_database.sessions.begin() as session:
            session.execute(update(Sku).where(Sku.id == sku.id).values(price=Decimal("0.10")))
            session.execute(
                update(Product).where(Product.id == sku.product_id).values(name="Новое название")
            )
            session.execute(update(Inventory).where(Inventory.sku_id == sku.id).values(reserved=22))
            session.execute(update(CartItem).values(quantity=3))

    assert isinstance(client.app, Application)
    engine = client.app.state.database.engine
    event.listen(engine, "after_cursor_execute", after_read)
    try:
        assert preview(client).json() == original
        assert len(reads) == 1
        current = preview(client).json()
        assert len(reads) == 2
    finally:
        event.remove(engine, "after_cursor_execute", after_read)
    assert current["items"][0]["name"] == "Новое название"
    assert current["items"][0]["quantity"] == 3 and not current["items"][0]["available"]
    assert current["items"][0]["unit_price"] == "0.10" and current["total"] == "0.30"


def test_preview_does_not_wait_for_catalog_or_inventory_writers(
    client: TestClient,
    migrated_database: Database,
    skus: list[Sku],
) -> None:
    sku = skus[1]
    add(client, sku, 2)
    expected = client.get(CART).json()
    with ThreadPoolExecutor(max_workers=1) as pool, migrated_database.sessions() as changing:
        changing.execute(update(Sku).where(Sku.id == sku.id).values(price=Decimal("0.10")))
        changing.execute(update(Inventory).where(Inventory.sku_id == sku.id).values(reserved=22))
        try:
            response = pool.submit(preview, client).result(timeout=5)
            assert response.status_code == 200 and response.json() == expected
        finally:
            changing.rollback()


def test_preview_failure_returns_a_safe_error_without_changing_cart_stock_or_session(
    client: TestClient,
    migrated_database: Database,
    skus: list[Sku],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    add(client, skus[1], 2)
    before, cookies = state(migrated_database), dict(client.cookies)

    def fail_read(session: Session, owner: cart.CartOwner | None) -> object:
        raise ValueError("private-calculation-error")

    monkeypatch.setattr(cart, "read_cart", fail_read)
    response = preview(client)
    assert_error(response, 500, "INTERNAL_ERROR")
    assert "private-" not in response.text
    assert state(migrated_database) == before and dict(client.cookies) == cookies
