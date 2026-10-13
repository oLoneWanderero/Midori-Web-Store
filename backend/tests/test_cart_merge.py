"""Atomic login/cart merging, ownership and real PostgreSQL lock races."""

from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal
from threading import Barrier, Event
from typing import cast

import pytest
from argon2 import PasswordHasher
from fastapi.testclient import TestClient
from httpx2 import Response
from sqlalchemy import delete, event, func, select, text, update
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.csrf import hash_guest_token
from app.core.http import Application
from app.core.passwords import hash_password
from app.db.session import Database
from app.main import create_app
from app.models import (
    Brand,
    Cart,
    CartItem,
    Category,
    Inventory,
    Product,
    ProductStatus,
    Sku,
    User,
    UserRole,
    UserSession,
)
from app.services import auth, cart
from app.services.cart_merge import merge_guest_cart
from app.services.catalog_seed import seed_catalog

pytestmark = pytest.mark.postgres
EMAIL = "anna@example.com"
PASSWORD = "password-123"
LOGIN = "/api/v1/auth/login"
EMPTY_SUMMARY = {
    "guest_item_count": 0,
    "merged_item_count": 0,
    "adjusted_item_count": 0,
    "removed_item_count": 0,
}


@pytest.fixture(scope="module")
def password_hash() -> str:
    return hash_password(PASSWORD)


@pytest.fixture
def account(migrated_database: Database, password_hash: str) -> User:
    with migrated_database.sessions.begin() as session:
        user = User(name="Анна", email=EMAIL, password_hash=password_hash)
        session.add(user)
    return user


@pytest.fixture
def skus(migrated_database: Database) -> list[Sku]:
    with migrated_database.sessions() as session:
        seed_catalog(session, product_count=4)
        skus = list(session.scalars(select(Sku).order_by(Sku.id)))
        category_id = session.scalar(select(Category.id).where(Category.slug == "demo-cleansing"))
        session.execute(
            update(Product).where(Product.id == skus[1].product_id).values(category_id=category_id)
        )
        session.commit()
        return skus


@pytest.fixture
def client(migrated_database: Database, account: User, skus: list[Sku]) -> Iterator[TestClient]:
    settings = Settings(
        database_url=migrated_database.engine.url.render_as_string(hide_password=False)
    )
    with TestClient(create_app(settings), raise_server_exceptions=False) as browser:
        assert browser.get("/api/v1/auth/csrf").status_code == 204
        yield browser


def guest_owner(client: TestClient) -> cart.CartOwner:
    return cart.CartOwner(
        guest_token_hash=hash_guest_token(client.cookies["midori_guest_session"], Settings())
    )


def headers(client: TestClient) -> dict[str, str]:
    return {"Origin": "http://testserver", "X-CSRF-Token": client.cookies["csrf_token"]}


def sign_in(client: TestClient, *, password: str = PASSWORD) -> Response:
    return client.post(LOGIN, json={"email": EMAIL, "password": password}, headers=headers(client))


def save_cart(database: Database, owner: cart.CartOwner, quantities: dict[int, int]) -> None:
    # Set up saved positions, including ones made unavailable by later catalog changes.
    with database.sessions.begin() as session:
        record = cart.lock_cart(session, owner, create=True)
        assert record is not None
        session.add_all(
            CartItem(cart_id=record.id, sku_id=sku_id, quantity=quantity)
            for sku_id, quantity in quantities.items()
        )


def quantities(database: Database, owner: cart.CartOwner) -> dict[int, int]:
    with database.sessions() as session:
        return {item.sku_id: item.quantity for item in cart.read_cart(session, owner).items}


def business_state(database: Database) -> dict[str, list[tuple[object, ...]]]:
    with database.sessions() as session:
        return {
            "carts": [
                tuple(row) for row in session.execute(select(Cart.__table__).order_by(Cart.id))
            ],
            "items": [
                tuple(row)
                for row in session.execute(
                    select(CartItem.__table__).order_by(CartItem.cart_id, CartItem.sku_id)
                )
            ],
            "sessions": [
                tuple(row)
                for row in session.execute(select(UserSession.__table__).order_by(UserSession.id))
            ],
            "users": [
                tuple(row) for row in session.execute(select(User.__table__).order_by(User.id))
            ],
            "stock": [
                tuple(row)
                for row in session.execute(select(Inventory.__table__).order_by(Inventory.sku_id))
            ],
        }


def test_login_returns_exact_cart_and_all_three_merge_outcomes(
    client: TestClient, migrated_database: Database, account: User, skus: list[Sku]
) -> None:
    guest, owner = guest_owner(client), cart.CartOwner(user_id=account.id)
    save_cart(migrated_database, guest, {skus[0].id: 1, skus[1].id: 7, skus[2].id: 3})
    save_cart(migrated_database, owner, {skus[0].id: 2, skus[1].id: 18, skus[3].id: 5})
    stock_before = business_state(migrated_database)["stock"]
    old_cookies = dict(client.cookies)
    response = sign_in(client)
    assert response.status_code == 200, response.text
    data = response.json()
    assert set(data) == {"cart", "cart_merge"}
    assert data["cart_merge"] == {
        "guest_item_count": 3,
        "merged_item_count": 1,
        "adjusted_item_count": 1,
        "removed_item_count": 1,
    }
    assert quantities(migrated_database, owner) == {
        skus[0].id: 2,
        skus[1].id: 20,
        skus[2].id: 3,
        skus[3].id: 5,
    }
    assert quantities(migrated_database, guest) == {}
    assert client.get("/api/v1/cart").json() == data["cart"]
    assert data["cart"]["total_quantity"] == 30
    assert Decimal(data["cart"]["total"]) == sum(
        Decimal(item["unit_price"]) * item["quantity"] for item in data["cart"]["items"]
    )
    assert data["cart"]["items"][0]["available"] is False
    assert response.headers["Cache-Control"] == "no-store"
    assert "cookie" in response.headers["Vary"].lower()
    assert all(value not in response.text for value in old_cookies.values())
    assert "token_hash" not in response.text and "reserved" not in response.text
    assert business_state(migrated_database)["stock"] == stock_before


@pytest.mark.parametrize(
    ("account_quantity", "guest_quantity", "stock", "expected"),
    [
        (0, 3, 20, 3),
        (5, 3, 20, 8),
        (18, 7, 20, 20),
        (25, 3, 2, 2),
        (0, 7, 1, 1),
        (95, 10, 200, 99),
        (99, 1, 200, 99),
        (0, 99, 200, 99),
    ],
)
def test_merge_caps_combined_quantities_by_unreserved_stock_and_per_item_limit(
    client: TestClient,
    migrated_database: Database,
    account: User,
    skus: list[Sku],
    account_quantity: int,
    guest_quantity: int,
    stock: int,
    expected: int,
) -> None:
    sku, guest, owner = skus[1], guest_owner(client), cart.CartOwner(user_id=account.id)
    save_cart(migrated_database, guest, {sku.id: guest_quantity})
    if account_quantity:
        save_cart(migrated_database, owner, {sku.id: account_quantity})
    with migrated_database.sessions.begin() as session:
        session.execute(
            update(Inventory)
            .where(Inventory.sku_id == sku.id)
            .values(on_hand=stock + 5, reserved=5)
        )
        session.execute(update(Sku).where(Sku.id == sku.id).values(price=Decimal("0.10")))
    response = sign_in(client)
    assert response.status_code == 200
    item = response.json()["cart"]["items"][0]
    assert item["quantity"] == expected and item["available"]
    assert (
        item["unit_price"] == "0.10" and item["line_total"] == f"{expected * Decimal('0.10'):.2f}"
    )
    summary = response.json()["cart_merge"]
    complete = expected == account_quantity + guest_quantity
    assert summary == {
        "guest_item_count": 1,
        "merged_item_count": int(complete),
        "adjusted_item_count": int(not complete),
        "removed_item_count": 0,
    }
    assert quantities(migrated_database, guest) == {}


def change_catalog(session: Session, sku: Sku, change: str) -> str:
    product = session.get(Product, sku.product_id)
    assert product is not None
    if change in {"draft", "archived", "unpublished"}:
        values = (
            {"published_at": None}
            if change == "unpublished"
            else {"status": ProductStatus.DRAFT if change == "draft" else ProductStatus.ARCHIVED}
        )
        session.execute(update(Product).where(Product.id == product.id).values(**values))
        return "products"
    if change in {"sku", "price"}:
        session.execute(
            update(Sku)
            .where(Sku.id == sku.id)
            .values(**({"is_active": False} if change == "sku" else {"price": Decimal("0.10")}))
        )
        return "skus"
    if change == "brand":
        session.execute(update(Brand).where(Brand.id == product.brand_id).values(is_active=False))
        return "brands"
    if change in {"category", "ancestor"}:
        category = session.get(Category, product.category_id)
        assert category is not None
        category_id = category.id if change == "category" else category.parent_id
        assert category_id is not None
        session.execute(update(Category).where(Category.id == category_id).values(is_active=False))
        return "categories"
    if change == "missing_inventory":
        session.execute(delete(Inventory).where(Inventory.sku_id == sku.id))
    else:
        session.execute(
            update(Inventory)
            .where(Inventory.sku_id == sku.id)
            .values(
                **(
                    {"on_hand": 3, "reserved": 2}
                    if change == "stock"
                    else {"on_hand": 2, "reserved": 2}
                )
            )
        )
    return "inventory"


@pytest.mark.parametrize("existing", [False, True])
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
        "zero_stock",
        "missing_inventory",
    ],
)
def test_unavailable_guest_positions_are_consumed_without_erasing_account_positions(
    client: TestClient,
    migrated_database: Database,
    account: User,
    skus: list[Sku],
    existing: bool,
    change: str,
) -> None:
    sku, guest, owner = skus[1], guest_owner(client), cart.CartOwner(user_id=account.id)
    save_cart(migrated_database, guest, {sku.id: 3})
    if existing:
        save_cart(migrated_database, owner, {sku.id: 2})
    with migrated_database.sessions.begin() as session:
        change_catalog(session, sku, change)
    response = sign_in(client)
    assert response.status_code == 200, response.text
    assert response.json()["cart_merge"] == {
        **EMPTY_SUMMARY,
        "guest_item_count": 1,
        "removed_item_count": 1,
    }
    assert quantities(migrated_database, guest) == {}
    assert quantities(migrated_database, owner) == ({sku.id: 2} if existing else {})
    if existing:
        assert response.json()["cart"]["items"][0]["available"] is False
    else:
        with migrated_database.sessions() as session:
            assert session.scalar(select(Cart.id).where(Cart.user_id == account.id)) is None


@pytest.mark.parametrize("empty_guest", [False, True])
def test_empty_guest_login_preserves_account_cart_and_does_not_create_another_cart(
    client: TestClient,
    migrated_database: Database,
    account: User,
    skus: list[Sku],
    empty_guest: bool,
) -> None:
    guest, owner = guest_owner(client), cart.CartOwner(user_id=account.id)
    if empty_guest:
        save_cart(migrated_database, guest, {})
    save_cart(migrated_database, owner, {skus[0].id: 5, skus[1].id: 2})
    before = business_state(migrated_database)
    response = sign_in(client)
    assert response.status_code == 200 and response.json()["cart_merge"] == EMPTY_SUMMARY
    after = business_state(migrated_database)
    assert after["carts"] == before["carts"] and after["items"] == before["items"]
    assert response.json()["cart"]["items"][0]["available"] is False


def test_cookie_rotation_and_replaying_consumed_guest_cannot_repeat_the_transfer(
    client: TestClient, migrated_database: Database, account: User, skus: list[Sku]
) -> None:
    guest, owner = guest_owner(client), cart.CartOwner(user_id=account.id)
    save_cart(migrated_database, guest, {skus[1].id: 3})
    old_cookies = dict(client.cookies)
    first = sign_in(client)
    assert first.status_code == 200 and first.json()["cart_merge"]["guest_item_count"] == 1
    assert client.cookies["midori_guest_session"] != old_cookies["midori_guest_session"]
    assert sign_in(client).json()["cart_merge"] == EMPTY_SUMMARY
    client.cookies.clear()
    client.cookies.update(old_cookies)
    assert client.get("/api/v1/cart").json()["items"] == []
    replay = sign_in(client)
    assert replay.status_code == 200 and replay.json()["cart_merge"] == EMPTY_SUMMARY
    assert quantities(migrated_database, owner) == {skus[1].id: 3}


@pytest.mark.parametrize("failure", ["password", "blocked", "csrf", "owner_input", "rate_limit"])
def test_rejected_login_leaves_both_carts_sessions_and_cookies_unchanged(
    client: TestClient,
    migrated_database: Database,
    account: User,
    skus: list[Sku],
    failure: str,
) -> None:
    save_cart(migrated_database, guest_owner(client), {skus[1].id: 3})
    save_cart(migrated_database, cart.CartOwner(user_id=account.id), {skus[2].id: 2})
    expected = 401
    payload: dict[str, object] = {"email": EMAIL, "password": PASSWORD}
    request_headers = headers(client)
    if failure == "password":
        payload["password"] = "wrong-password"
    elif failure == "blocked":
        with migrated_database.sessions.begin() as session:
            session.execute(update(User).where(User.id == account.id).values(is_blocked=True))
        expected = 403
    elif failure == "csrf":
        request_headers = {}
        expected = 403
    elif failure == "owner_input":
        payload.update(user_id=account.id, guest_token_hash=guest_owner(client).guest_token_hash)
        expected = 422
    elif failure == "rate_limit":
        settings: Settings = cast(Application, client.app).state.settings
        for _ in range(settings.login_account_limit):
            assert sign_in(client, password="wrong-password").status_code == 401
        expected = 429
    before, cookies = business_state(migrated_database), dict(client.cookies)
    response = client.post(LOGIN, headers=request_headers, json=payload)
    assert response.status_code == expected, response.text
    assert "Set-Cookie" not in response.headers and dict(client.cookies) == cookies
    assert business_state(migrated_database) == before


@pytest.mark.parametrize("failure", ["merge", "response", "commit"])
def test_login_failure_rolls_back_consumption_replacement_and_password_rehash(
    client: TestClient,
    migrated_database: Database,
    account: User,
    skus: list[Sku],
    monkeypatch: pytest.MonkeyPatch,
    failure: str,
) -> None:
    with migrated_database.sessions() as session:
        previous = auth.login(
            session, email=EMAIL, password=PASSWORD, expire_hours=24, previous_token=None
        )
    client.cookies.set("midori_session", previous.token)
    assert client.get("/api/v1/auth/csrf").status_code == 204
    save_cart(migrated_database, guest_owner(client), {skus[1].id: 3, skus[2].id: 4})
    save_cart(migrated_database, cart.CartOwner(user_id=account.id), {skus[1].id: 2})
    with migrated_database.sessions.begin() as session:
        session.execute(
            update(User)
            .where(User.id == account.id)
            .values(
                password_hash=PasswordHasher(time_cost=1, memory_cost=8192, parallelism=1).hash(
                    PASSWORD
                )
            )
        )
    before, cookies = business_state(migrated_database), dict(client.cookies)
    merge, commit = merge_guest_cart, Session.commit
    commits = 0

    def fail_merge(session: Session, *, user_id: int, guest_token_hash: str | None) -> object:
        merge(session, user_id=user_id, guest_token_hash=guest_token_hash)
        raise SQLAlchemyError("private-merge-failure")

    def fail_response(session: Session, owner: cart.CartOwner) -> object:
        raise ValueError("private-response-failure")

    def fail_commit(session: Session) -> None:
        nonlocal commits
        commits += 1
        if commits == 2:  # The quota transaction succeeds; the login transaction fails.
            raise SQLAlchemyError("private-commit-failure")
        commit(session)

    if failure == "merge":
        monkeypatch.setattr(auth, "merge_guest_cart", fail_merge)
    elif failure == "response":
        monkeypatch.setattr(auth, "read_cart", fail_response)
    else:
        monkeypatch.setattr(Session, "commit", fail_commit)
    response = sign_in(client)
    assert response.status_code == 500 and response.json()["error"]["code"] == "INTERNAL_ERROR"
    assert "private-" not in response.text and "Set-Cookie" not in response.headers
    assert dict(client.cookies) == cookies and business_state(migrated_database) == before
    assert client.get("/api/v1/auth/me").json()["id"] == account.id


@pytest.mark.parametrize("different_accounts", [False, True])
def test_simultaneous_logins_consume_one_guest_cart_exactly_once(
    client: TestClient,
    migrated_database: Database,
    account: User,
    skus: list[Sku],
    password_hash: str,
    different_accounts: bool,
) -> None:
    guest = guest_owner(client)
    save_cart(migrated_database, guest, {skus[1].id: 3})
    second_email = "other@example.com" if different_accounts else EMAIL
    if different_accounts:
        with migrated_database.sessions.begin() as session:
            session.add(User(name="Другой", email=second_email, password_hash=password_hash))
    barrier = Barrier(2)

    def sign_in_account(email: str) -> auth.LoginResult:
        with migrated_database.sessions() as session:
            session.execute(text("SET LOCAL lock_timeout = '5s'"))
            barrier.wait(timeout=5)
            return auth.login(
                session,
                email=email,
                password=PASSWORD,
                expire_hours=24,
                previous_token=None,
                guest_token_hash=guest.guest_token_hash,
            )

    with ThreadPoolExecutor(max_workers=2) as pool:
        futures = [pool.submit(sign_in_account, email) for email in (EMAIL, second_email)]
        results = [future.result(timeout=15) for future in futures]
    assert sorted(result.response.cart_merge.guest_item_count for result in results) == [0, 1]
    assert quantities(migrated_database, guest) == {}
    with migrated_database.sessions() as session:
        assert session.scalar(select(func.sum(CartItem.quantity))) == 3
        assert session.scalar(select(func.count()).select_from(UserSession)) == 2


def test_two_guest_carts_merge_into_one_account_without_lost_updates(
    client: TestClient, migrated_database: Database, account: User, skus: list[Sku]
) -> None:
    owners = [guest_owner(client), cart.CartOwner(guest_token_hash="a" * 64)]
    for owner in owners:
        save_cart(migrated_database, owner, {skus[1].id: 3})
    save_cart(migrated_database, cart.CartOwner(user_id=account.id), {skus[1].id: 2})
    barrier = Barrier(2)

    def sign_in_guest(owner: cart.CartOwner) -> auth.LoginResult:
        with migrated_database.sessions() as session:
            session.execute(text("SET LOCAL lock_timeout = '5s'"))
            barrier.wait(timeout=5)
            return auth.login(
                session,
                email=EMAIL,
                password=PASSWORD,
                expire_hours=24,
                previous_token=None,
                guest_token_hash=owner.guest_token_hash,
            )

    with ThreadPoolExecutor(max_workers=2) as pool:
        futures = [pool.submit(sign_in_guest, owner) for owner in owners]
        results = [future.result(timeout=15) for future in futures]
    assert all(result.response.cart_merge.merged_item_count == 1 for result in results)
    assert quantities(migrated_database, cart.CartOwner(user_id=account.id)) == {skus[1].id: 8}
    assert all(quantities(migrated_database, owner) == {} for owner in owners)


@pytest.mark.parametrize("change", ["archived", "stock", "missing_inventory", "price"])
def test_merge_rechecks_catalog_after_waiting_for_concurrent_changes(
    client: TestClient,
    migrated_database: Database,
    account: User,
    skus: list[Sku],
    change: str,
) -> None:
    sku, guest = skus[1], guest_owner(client)
    save_cart(migrated_database, guest, {sku.id: 3})
    reached_lock = Event()

    def sign_in_guest() -> auth.LoginResult:
        with migrated_database.sessions() as session:
            session.execute(text("SET LOCAL lock_timeout = '5s'"))
            return auth.login(
                session,
                email=EMAIL,
                password=PASSWORD,
                expire_hours=24,
                previous_token=None,
                guest_token_hash=guest.guest_token_hash,
            )

    with ThreadPoolExecutor(max_workers=1) as pool, migrated_database.sessions() as changing:
        table = change_catalog(changing, sku, change)

        def before_lock(
            connection: object,
            cursor: object,
            statement: str,
            parameters: object,
            context: object,
            executemany: bool,
        ) -> None:
            if "FOR SHARE" in statement and f"FROM {table}" in statement:
                reached_lock.set()

        event.listen(migrated_database.engine, "before_cursor_execute", before_lock)
        try:
            future = pool.submit(sign_in_guest)
            assert reached_lock.wait(timeout=5)
            changing.commit()
            result = future.result(timeout=10).response
        finally:
            changing.rollback()
            event.remove(migrated_database.engine, "before_cursor_execute", before_lock)
    if change == "price":
        assert result.cart.total == "0.30" and result.cart_merge.merged_item_count == 1
    elif change == "stock":
        assert result.cart.total_quantity == 1 and result.cart_merge.adjusted_item_count == 1
    else:
        assert result.cart.items == [] and result.cart_merge.removed_item_count == 1
    assert quantities(migrated_database, guest) == {}


@pytest.mark.parametrize("role", list(UserRole))
def test_login_merges_only_the_cookie_owned_guest_and_authenticated_account(
    client: TestClient,
    migrated_database: Database,
    account: User,
    password_hash: str,
    skus: list[Sku],
    role: UserRole,
) -> None:
    with migrated_database.sessions.begin() as session:
        session.execute(update(User).where(User.id == account.id).values(role=role))
        other = User(name="Другой", email="other@example.com", password_hash=password_hash)
        session.add(other)
    other_owner = cart.CartOwner(user_id=other.id)
    other_guest = cart.CartOwner(guest_token_hash="a" * 64)
    save_cart(migrated_database, other_owner, {skus[1].id: 4})
    save_cart(migrated_database, other_guest, {skus[2].id: 5})
    save_cart(migrated_database, guest_owner(client), {skus[1].id: 2})
    assert sign_in(client).status_code == 200
    assert quantities(migrated_database, cart.CartOwner(user_id=account.id)) == {skus[1].id: 2}
    assert quantities(migrated_database, other_owner) == {skus[1].id: 4}
    assert quantities(migrated_database, other_guest) == {skus[2].id: 5}


def test_first_login_without_guest_positions_does_not_create_cart_rows(
    client: TestClient,
    migrated_database: Database,
) -> None:
    response = sign_in(client)
    assert response.status_code == 200
    assert response.json()["cart_merge"] == EMPTY_SUMMARY
    assert response.json()["cart"] == {
        "items": [],
        "total_quantity": 0,
        "total": "0.00",
        "currency": "RUB",
    }
    with migrated_database.sessions() as session:
        assert session.scalar(select(func.count()).select_from(Cart)) == 0


def test_login_includes_a_guest_change_committed_while_waiting_for_the_cart_lock(
    client: TestClient,
    migrated_database: Database,
    account: User,
    skus: list[Sku],
) -> None:
    guest, sku = guest_owner(client), skus[1]
    save_cart(migrated_database, guest, {sku.id: 2})
    reached_lock = Event()

    def sign_in_guest() -> auth.LoginResult:
        with migrated_database.sessions() as session:
            session.execute(text("SET LOCAL lock_timeout = '5s'"))
            return auth.login(
                session,
                email=EMAIL,
                password=PASSWORD,
                expire_hours=24,
                previous_token=None,
                guest_token_hash=guest.guest_token_hash,
            )

    def before_lock(
        connection: object,
        cursor: object,
        statement: str,
        parameters: object,
        context: object,
        executemany: bool,
    ) -> None:
        if "FROM carts" in statement and "FOR UPDATE" in statement:
            reached_lock.set()

    with ThreadPoolExecutor(max_workers=1) as pool, migrated_database.sessions() as changing:
        record = cart.lock_cart(changing, guest)
        assert record is not None
        changing.execute(update(CartItem).where(CartItem.cart_id == record.id).values(quantity=6))
        event.listen(migrated_database.engine, "before_cursor_execute", before_lock)
        try:
            future = pool.submit(sign_in_guest)
            assert reached_lock.wait(timeout=5)
            changing.commit()
            result = future.result(timeout=10)
        finally:
            changing.rollback()
            event.remove(migrated_database.engine, "before_cursor_execute", before_lock)
    assert result.response.cart.total_quantity == 6
    assert result.response.cart_merge.merged_item_count == 1
    assert quantities(migrated_database, guest) == {}
    assert quantities(migrated_database, cart.CartOwner(user_id=account.id)) == {sku.id: 6}
