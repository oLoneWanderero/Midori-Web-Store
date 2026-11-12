"""Cart CRUD, cookie ownership and rollback on real PostgreSQL."""

import hashlib
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from threading import Barrier

import pytest
from fastapi.testclient import TestClient
from httpx2 import Response
from sqlalchemy import delete, event, func, select, update
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.core.config import Settings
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
from app.services.catalog_seed import seed_catalog

pytestmark = pytest.mark.postgres
PATH = "/api/v1/cart"
EMPTY = {"items": [], "total_quantity": 0, "total": "0.00", "currency": "RUB"}


@pytest.fixture
def catalog(migrated_database: Database) -> list[Sku]:
    with migrated_database.sessions() as session:
        seed_catalog(session, product_count=3)
        return list(session.scalars(select(Sku).order_by(Sku.id)))


@pytest.fixture
def client(migrated_database: Database, catalog: list[Sku]) -> Iterator[TestClient]:
    settings = Settings(
        database_url=migrated_database.engine.url.render_as_string(hide_password=False)
    )
    with TestClient(create_app(settings), raise_server_exceptions=False) as browser:
        assert browser.get("/api/v1/auth/csrf").status_code == 204
        yield browser


def headers(client: TestClient) -> dict[str, str]:
    return {"Origin": "http://testserver", "X-CSRF-Token": client.cookies["csrf_token"]}


def add(client: TestClient, sku: Sku, quantity: int = 1) -> Response:
    return client.post(
        f"{PATH}/items", json={"sku_id": sku.id, "quantity": quantity}, headers=headers(client)
    )


def assert_error(response: Response, status: int, code: str) -> None:
    assert response.status_code == status, response.text
    assert response.json()["error"]["code"] == code
    assert response.json()["request_id"] == response.headers["X-Request-ID"]
    assert response.headers["Cache-Control"] == "no-store"
    assert "Set-Cookie" not in response.headers


def sign_in(client: TestClient, database: Database, *, role: UserRole = UserRole.CUSTOMER) -> User:
    token = generate_session_token()
    with database.sessions.begin() as session:
        user = User(
            name="Покупатель",
            email=f"{hash_session_token(token)}@example.com",
            password_hash=hash_password("test-password-123"),
            role=role,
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


def test_read_is_empty_without_creating_cookies_or_a_cart(
    client: TestClient, migrated_database: Database
) -> None:
    for with_guest in (True, False):
        if not with_guest:
            client.cookies.clear()
        before = dict(client.cookies)
        response = client.get(PATH)
        assert response.status_code == 200 and response.json() == EMPTY
        assert response.headers["Cache-Control"] == "no-store"
        assert "Cookie" in response.headers["Vary"]
        assert "Set-Cookie" not in response.headers and dict(client.cookies) == before
    with migrated_database.sessions() as session:
        assert session.scalar(select(func.count()).select_from(Cart)) == 0


def test_guest_crud_returns_the_complete_persisted_cart(
    client: TestClient, migrated_database: Database, catalog: list[Sku]
) -> None:
    sku, other = catalog[1:]
    response = add(client, sku, 2)
    assert response.status_code == 200
    expected_item = {
        "sku_id": sku.id,
        "product_slug": "demo-product-000002",
        "name": response.json()["items"][0]["name"],
        "image_url": "/images/product-placeholder.svg",
        "quantity": 2,
        "unit_price": "330.62",
        "line_total": "661.24",
        "available": True,
    }
    expected = {"items": [expected_item], "total_quantity": 2, "total": "661.24", "currency": "RUB"}
    assert response.json() == expected
    assert response.headers["Cache-Control"] == "no-store" and "Cookie" in response.headers["Vary"]
    assert "Set-Cookie" not in response.headers
    assert client.get(PATH).json() == expected

    assert add(client, sku, 3).json()["items"][0]["quantity"] == 5
    response = add(client, other)
    assert response.status_code == 200 and response.json()["total_quantity"] == 6
    assert [item["sku_id"] for item in response.json()["items"]] == [sku.id, other.id]
    assert response.json()["items"][1]["image_url"] is None
    response = client.patch(f"{PATH}/items/{sku.id}", json={"quantity": 1}, headers=headers(client))
    assert response.status_code == 200 and response.json()["total_quantity"] == 2
    assert len(response.json()["items"]) == 2

    # A separate browser with the same guest cookie reads server-side persistence.
    settings = Settings(
        database_url=migrated_database.engine.url.render_as_string(hide_password=False)
    )
    with TestClient(create_app(settings)) as reloaded:
        reloaded.cookies.update(dict(client.cookies))
        assert reloaded.get(PATH).json() == response.json()
    guest = client.cookies["midori_guest_session"]
    with migrated_database.sessions() as session:
        cart = session.scalar(select(Cart))
        assert cart is not None and cart.user_id is None
        assert cart.guest_token_hash == hashlib.sha256(guest.encode("ascii")).hexdigest()
        assert guest not in repr(cart.__dict__)
        assert session.scalar(select(func.count()).select_from(CartItem)) == 2
        assert cart.updated_at >= cart.created_at

    response = client.delete(f"{PATH}/items/{sku.id}", headers=headers(client))
    assert response.status_code == 200
    assert [item["sku_id"] for item in response.json()["items"]] == [other.id]
    assert client.delete(PATH, headers=headers(client)).json() == EMPTY
    assert client.get(PATH).json() == EMPTY
    with migrated_database.sessions() as session:
        assert session.scalar(select(func.count()).select_from(CartItem)) == 0
        assert session.scalar(select(func.count()).select_from(Cart)) == 1


@pytest.mark.parametrize("role", list(UserRole))
def test_account_owner_takes_precedence_and_all_roles_keep_their_own_cart(
    client: TestClient, migrated_database: Database, catalog: list[Sku], role: UserRole
) -> None:
    assert add(client, catalog[1], 2).status_code == 200
    guest_cookies = dict(client.cookies)
    user = sign_in(client, migrated_database, role=role)
    assert client.get(PATH).json() == EMPTY
    assert add(client, catalog[2], 3).status_code == 200
    assert client.get(PATH).json()["items"][0]["sku_id"] == catalog[2].id
    with migrated_database.sessions() as session:
        cart = session.scalar(select(Cart).where(Cart.user_id == user.id))
        assert cart is not None and cart.guest_token_hash is None
        assert session.scalar(select(func.count()).select_from(Cart)) == 2
    client.cookies.clear()
    client.cookies.update(guest_cookies)
    response = client.get(PATH)
    assert response.json()["items"][0]["sku_id"] == catalog[1].id
    assert response.json()["total_quantity"] == 2


def test_another_guest_or_account_cannot_read_edit_or_clear_the_original_cart(
    client: TestClient, migrated_database: Database, catalog: list[Sku]
) -> None:
    assert add(client, catalog[1], 2).status_code == 200
    guest_cookies = dict(client.cookies)
    user = sign_in(client, migrated_database)
    assert add(client, catalog[2], 3).status_code == 200
    account_cookies = dict(client.cookies)
    for as_account in (False, True):
        client.cookies.clear()
        assert client.get("/api/v1/auth/csrf").status_code == 204
        if as_account:
            sign_in(client, migrated_database)
        # Neither a guessed SKU path nor an owner query parameter gives access.
        assert client.get(f"{PATH}?user_id={user.id}").json() == EMPTY
        assert_error(
            client.patch(
                f"{PATH}/items/{catalog[2].id}", json={"quantity": 4}, headers=headers(client)
            ),
            404,
            "NOT_FOUND",
        )
        assert (
            client.delete(f"{PATH}/items/{catalog[1].id}", headers=headers(client)).json() == EMPTY
        )
        assert client.delete(PATH, headers=headers(client)).json() == EMPTY
    for cookies, sku, quantity in (
        (guest_cookies, catalog[1], 2),
        (account_cookies, catalog[2], 3),
    ):
        client.cookies.clear()
        client.cookies.update(cookies)
        response = client.get(PATH)
        assert response.json()["items"][0]["sku_id"] == sku.id
        assert response.json()["total_quantity"] == quantity


@pytest.mark.parametrize("operation", ["patch", "remove", "clear"])
def test_missing_positions_do_not_create_a_cart(
    client: TestClient, migrated_database: Database, catalog: list[Sku], operation: str
) -> None:
    path = f"{PATH}/items/{catalog[1].id}"
    if operation == "patch":
        response = client.patch(path, json={"quantity": 1}, headers=headers(client))
        assert_error(response, 404, "NOT_FOUND")
    else:
        response = client.delete(PATH if operation == "clear" else path, headers=headers(client))
        assert response.status_code == 200 and response.json() == EMPTY
    with migrated_database.sessions() as session:
        assert session.scalar(select(func.count()).select_from(Cart)) == 0


@pytest.mark.parametrize("method", ["POST", "PATCH", "DELETE_ITEM", "DELETE_CART"])
def test_each_mutation_requires_csrf_and_the_allowed_origin(
    client: TestClient, migrated_database: Database, catalog: list[Sku], method: str
) -> None:
    path = PATH if method == "DELETE_CART" else f"{PATH}/items"
    if method in ("PATCH", "DELETE_ITEM"):
        path += f"/{catalog[1].id}"
    body = {"sku_id": catalog[1].id, "quantity": 1} if method == "POST" else {"quantity": 1}
    for protection in ({}, {**headers(client), "Origin": "https://untrusted.example"}):
        response = client.request(method.split("_")[0], path, json=body, headers=protection)
        assert_error(response, 403, "CSRF_INVALID")
    with migrated_database.sessions() as session:
        assert session.scalar(select(func.count()).select_from(Cart)) == 0


@pytest.mark.parametrize("state", ["malformed", "revoked", "expired", "blocked"])
def test_invalid_account_sessions_never_fall_back_to_the_guest_cart(
    client: TestClient, migrated_database: Database, catalog: list[Sku], state: str
) -> None:
    assert add(client, catalog[1]).status_code == 200
    user = sign_in(client, migrated_database)
    with migrated_database.sessions.begin() as session:
        if state == "malformed":
            client.cookies.set("midori_session", "invalid")
        elif state == "revoked":
            session.execute(delete(UserSession))
        elif state == "expired":
            session.execute(
                update(UserSession).values(
                    created_at=datetime.now(UTC) - timedelta(hours=2),
                    expires_at=datetime.now(UTC) - timedelta(seconds=1),
                )
            )
        else:
            session.execute(update(User).where(User.id == user.id).values(is_blocked=True))
    status = 403 if state == "blocked" else 401
    code = {"blocked": "ACCOUNT_BLOCKED", "expired": "SESSION_EXPIRED"}.get(state, "AUTH_REQUIRED")
    assert_error(client.get(PATH), status, code)
    if state != "malformed":
        assert_error(add(client, catalog[2]), status, code)
    client.cookies.delete("midori_session")
    assert client.get(PATH).json()["items"][0]["sku_id"] == catalog[1].id


def test_tampered_and_duplicate_guest_cookies_are_rejected(client: TestClient) -> None:
    guest = client.cookies["midori_guest_session"]
    assert_error(
        client.get(PATH, headers={"Cookie": f"midori_guest_session={guest[:-1]}x"}),
        403,
        "CSRF_INVALID",
    )
    assert_error(
        client.get(
            PATH, headers={"Cookie": f"midori_guest_session={guest}; midori_guest_session={guest}"}
        ),
        403,
        "CSRF_INVALID",
    )


def test_failed_add_does_not_leave_a_cart_or_partial_change(
    client: TestClient, migrated_database: Database, catalog: list[Sku]
) -> None:
    for sku_id in (catalog[0].id, 2**53 - 1):
        response = client.post(
            f"{PATH}/items", json={"sku_id": sku_id, "quantity": 1}, headers=headers(client)
        )
        assert_error(response, 409, "SKU_UNAVAILABLE")
        with migrated_database.sessions() as session:
            assert session.scalar(select(func.count()).select_from(Cart)) == 0
    assert add(client, catalog[1], 2).status_code == 200
    before = client.get(PATH).json()
    assert_error(add(client, catalog[1], 19), 409, "QUANTITY_CONFLICT")
    assert_error(
        client.patch(
            f"{PATH}/items/{catalog[1].id}", json={"quantity": 21}, headers=headers(client)
        ),
        409,
        "QUANTITY_CONFLICT",
    )
    assert client.get(PATH).json() == before


@pytest.mark.parametrize("hidden", ["product", "sku", "brand", "ancestor", "stock", "inventory"])
def test_hidden_or_unavailable_items_remain_visible_and_can_be_removed(
    client: TestClient, migrated_database: Database, catalog: list[Sku], hidden: str
) -> None:
    sku = catalog[1]
    assert add(client, sku, 2).status_code == 200
    with migrated_database.sessions.begin() as session:
        product = session.get(Product, sku.product_id)
        assert product is not None
        if hidden == "product":
            product.status = ProductStatus.ARCHIVED
        elif hidden == "sku":
            session.execute(update(Sku).where(Sku.id == sku.id).values(is_active=False))
        elif hidden == "brand":
            session.execute(
                update(Brand).where(Brand.id == product.brand_id).values(is_active=False)
            )
        elif hidden == "ancestor":
            session.execute(update(Category).values(is_active=False))
        elif hidden == "stock":
            session.execute(
                update(Inventory).where(Inventory.sku_id == sku.id).values(on_hand=3, reserved=2)
            )
        else:
            session.execute(delete(Inventory).where(Inventory.sku_id == sku.id))
    response = client.get(PATH)
    assert response.status_code == 200
    assert response.json()["items"][0]["quantity"] == 2
    assert response.json()["items"][0]["available"] is False
    assert_error(
        add(client, sku), 409, "QUANTITY_CONFLICT" if hidden == "stock" else "SKU_UNAVAILABLE"
    )
    assert client.delete(f"{PATH}/items/{sku.id}", headers=headers(client)).json() == EMPTY


def test_prices_images_totals_are_live_and_inventory_is_never_reserved(
    client: TestClient, migrated_database: Database, catalog: list[Sku]
) -> None:
    sku = catalog[1]
    with migrated_database.sessions() as session:
        stock = session.get(Inventory, sku.id)
        assert stock is not None
        before_stock = (stock.on_hand, stock.reserved, stock.updated_at)
    assert add(client, sku, 2).status_code == 200
    with migrated_database.sessions.begin() as session:
        session.execute(update(Sku).where(Sku.id == sku.id).values(price=Decimal("9999999999.99")))
        session.add(
            ProductImage(product_id=sku.product_id, url="/images/secondary.svg", position=0)
        )
    response = client.get(PATH)
    assert response.json()["total"] == response.json()["items"][0]["line_total"] == "19999999999.98"
    assert response.json()["items"][0]["unit_price"] == "9999999999.99"
    assert response.json()["items"][0]["image_url"] == "/images/product-placeholder.svg"
    with migrated_database.sessions.begin() as session:
        session.execute(
            update(ProductImage)
            .where(ProductImage.product_id == sku.product_id)
            .values(is_primary=False)
        )
        session.execute(
            update(ProductImage)
            .where(ProductImage.url == "/images/secondary.svg")
            .values(is_primary=True)
        )
    assert client.get(PATH).json()["items"][0]["image_url"] == "/images/secondary.svg"
    assert (
        client.patch(
            f"{PATH}/items/{sku.id}", json={"quantity": 3}, headers=headers(client)
        ).status_code
        == 200
    )
    assert client.delete(PATH, headers=headers(client)).json() == EMPTY
    with migrated_database.sessions() as session:
        stock = session.get(Inventory, sku.id)
        assert (
            stock is not None and (stock.on_hand, stock.reserved, stock.updated_at) == before_stock
        )


def test_commit_failure_rolls_back_cart_creation_and_returns_no_success(
    client: TestClient, migrated_database: Database, catalog: list[Sku]
) -> None:
    def fail_commit(session: Session) -> None:
        raise SQLAlchemyError("private-database-detail")

    event.listen(Session, "before_commit", fail_commit)
    try:
        response = add(client, catalog[1])
    finally:
        event.remove(Session, "before_commit", fail_commit)
    assert_error(response, 500, "INTERNAL_ERROR")
    assert "private-database-detail" not in response.text
    with migrated_database.sessions() as session:
        assert session.scalar(select(func.count()).select_from(Cart)) == 0
        assert session.scalar(select(func.count()).select_from(CartItem)) == 0


def test_response_validation_failure_rolls_back_a_new_position(
    client: TestClient, migrated_database: Database, catalog: list[Sku]
) -> None:
    with migrated_database.sessions.begin() as session:
        session.execute(update(ProductImage).values(url="http://unsafe.example/private"))
    assert_error(add(client, catalog[1]), 500, "INTERNAL_ERROR")
    with migrated_database.sessions() as session:
        assert session.scalar(select(func.count()).select_from(Cart)) == 0


def test_invalid_http_inputs_leave_the_cart_unchanged(
    client: TestClient, migrated_database: Database, catalog: list[Sku]
) -> None:
    sku = catalog[1]
    for payload in (
        {},
        {"sku_id": sku.id},
        {"sku_id": sku.id, "quantity": True},
        {"sku_id": sku.id, "quantity": "1"},
        {"sku_id": sku.id, "quantity": 0},
        {"sku_id": sku.id, "quantity": 100},
        {"sku_id": sku.id, "quantity": 1, "user_id": 7},
        {"sku_id": sku.id, "quantity": 1, "unit_price": "0.00"},
        {"sku_id": 2**53, "quantity": 1},
    ):
        assert_error(
            client.post(f"{PATH}/items", json=payload, headers=headers(client)),
            422,
            "VALIDATION_ERROR",
        )
    for sku_id in ("0", "-1", str(2**53), "private-value"):
        response = client.patch(
            f"{PATH}/items/{sku_id}", json={"quantity": 1}, headers=headers(client)
        )
        assert_error(response, 422, "VALIDATION_ERROR")
        assert "private-value" not in response.text
    with migrated_database.sessions() as session:
        assert session.scalar(select(func.count()).select_from(Cart)) == 0


def test_increment_cannot_exceed_the_per_position_limit(
    client: TestClient, migrated_database: Database, catalog: list[Sku]
) -> None:
    sku = catalog[1]
    with migrated_database.sessions.begin() as session:
        session.execute(update(Inventory).where(Inventory.sku_id == sku.id).values(on_hand=200))
    assert add(client, sku, 99).json()["total_quantity"] == 99
    assert_error(add(client, sku), 409, "QUANTITY_CONFLICT")
    assert client.get(PATH).json()["total_quantity"] == 99


def test_concurrent_first_additions_share_one_cart_and_do_not_lose_quantity(
    client: TestClient, migrated_database: Database, catalog: list[Sku]
) -> None:
    settings = Settings(
        database_url=migrated_database.engine.url.render_as_string(hide_password=False)
    )
    cookies = dict(client.cookies)
    start = Barrier(2)

    def worker(browser: TestClient) -> Response:
        start.wait(timeout=10)
        return add(browser, catalog[1])

    with ExitStack() as stack:
        browsers = []
        for _ in range(2):
            browser = stack.enter_context(TestClient(create_app(settings)))
            browser.cookies.update(cookies)
            # Build each app's lazy route schemas before racing the database operations.
            assert browser.get(PATH).status_code == 200
            browsers.append(browser)
        with migrated_database.sessions() as session:
            assert session.scalar(select(func.count()).select_from(Cart)) == 0

        with ThreadPoolExecutor(max_workers=2) as pool:
            responses = list(pool.map(worker, browsers))
    assert [response.status_code for response in responses] == [200, 200], [
        response.text for response in responses
    ]
    assert sorted(response.json()["total_quantity"] for response in responses) == [1, 2]
    assert client.get(PATH).json()["total_quantity"] == 2
    with migrated_database.sessions() as session:
        assert session.scalar(select(func.count()).select_from(Cart)) == 1
        assert session.scalar(select(func.count()).select_from(CartItem)) == 1
