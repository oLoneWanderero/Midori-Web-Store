"""Cart command ordering, lost HTTP responses and session ownership on PostgreSQL."""

from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from datetime import UTC, datetime, timedelta
from threading import Barrier, Event

import httpx2 as httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event, select, update
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.csrf import hash_guest_token
from app.core.http import Application
from app.core.passwords import hash_password
from app.db.session import Database
from app.main import create_app
from app.models import Cart, CartItem, Inventory, Sku, User, UserSession
from app.schemas.cart import CartResponse
from app.services import auth, cart, cart_merge, users
from app.services.cart_availability import quantity_limit
from app.services.catalog_seed import seed_catalog

pytestmark = pytest.mark.postgres
PATH = "/api/v1/cart"
EMAIL = "anna@example.com"
PASSWORD = "password-123"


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
        seed_catalog(session, product_count=3)
        return list(session.scalars(select(Sku).order_by(Sku.id)))


@pytest.fixture
def client(migrated_database: Database, account: User, skus: list[Sku]) -> Iterator[TestClient]:
    settings = Settings(
        database_url=migrated_database.engine.url.render_as_string(hide_password=False)
    )
    with TestClient(create_app(settings), raise_server_exceptions=False) as browser:
        assert browser.get("/api/v1/auth/csrf").status_code == 204
        yield browser


def headers(client: TestClient | httpx.Client) -> dict[str, str]:
    return {"Origin": "http://testserver", "X-CSRF-Token": client.cookies["csrf_token"]}


def login(client: TestClient | httpx.Client, email: str = EMAIL) -> httpx.Response:
    return client.post(
        "/api/v1/auth/login", json={"email": email, "password": PASSWORD}, headers=headers(client)
    )


def command(
    client: TestClient | httpx.Client, operation: str, sku_id: int, quantity: int = 2
) -> httpx.Response:
    method, path, body = {
        "add": ("POST", PATH + "/items", {"sku_id": sku_id, "quantity": quantity}),
        "set": ("PATCH", f"{PATH}/items/{sku_id}", {"quantity": quantity}),
        "remove": ("DELETE", f"{PATH}/items/{sku_id}", None),
        "clear": ("DELETE", PATH, None),
        "preview": ("POST", "/api/v1/checkout/preview", None),
    }[operation]
    return client.request(method, path, headers=headers(client), json=body)


def owner(client: TestClient, account: User) -> cart.CartOwner:
    if "midori_session" in client.cookies:
        return cart.CartOwner(user_id=account.id)
    return cart.CartOwner(
        guest_token_hash=hash_guest_token(client.cookies["midori_guest_session"], Settings())
    )


def cart_state(database: Database) -> dict[str, list[tuple[object, ...]]]:
    with database.sessions() as session:
        return {
            model.__tablename__: [
                tuple(row)
                for row in session.execute(
                    select(model.__table__).order_by(*model.__table__.primary_key)
                )
            ]
            for model in (Cart, CartItem, Inventory)
        }


def apply(
    session: Session, current_owner: cart.CartOwner, operation: str, sku_id: int, quantity: int
) -> CartResponse:
    if operation == "add":
        return cart.add_item(session, current_owner, sku_id, quantity)
    if operation == "set":
        return cart.set_quantity(session, current_owner, sku_id, quantity)
    if operation == "remove":
        return cart.remove_item(session, current_owner, sku_id)
    return cart.clear_cart(session, current_owner)


@pytest.mark.parametrize("as_account", [False, True])
@pytest.mark.parametrize(
    ("first", "first_quantity", "second", "second_quantity", "expected_quantity", "status"),
    [
        ("add", 2, "add", 3, 6, 200),
        ("set", 5, "add", 2, 7, 200),
        ("add", 2, "set", 5, 5, 200),
        ("remove", 0, "add", 2, 2, 200),
        ("clear", 0, "set", 5, 0, 404),
        ("set", 5, "remove", 0, 0, 200),
        ("set", 5, "set", 3, 3, 200),
        ("remove", 0, "remove", 0, 0, 200),
    ],
)
def test_waiting_commands_follow_committed_order_without_lost_updates(
    client: TestClient,
    migrated_database: Database,
    account: User,
    skus: list[Sku],
    as_account: bool,
    first: str,
    first_quantity: int,
    second: str,
    second_quantity: int,
    expected_quantity: int,
    status: int,
) -> None:
    if as_account:
        assert login(client).status_code == 200
    sku = skus[1]
    assert command(client, "add", sku.id, 1).status_code == 200
    current_owner = owner(client, account)
    stock = cart_state(migrated_database)["inventory"]
    reached = Event()
    assert isinstance(client.app, Application)
    engine = client.app.state.database.engine
    table = "users" if as_account else "carts"

    def before_lock(
        connection: object,
        cursor: object,
        statement: str,
        parameters: object,
        context: object,
        executemany: bool,
    ) -> None:
        if f"FROM {table}" in statement and "FOR UPDATE" in statement:
            reached.set()

    with ThreadPoolExecutor(max_workers=1) as pool, migrated_database.sessions() as changing:
        if as_account:
            auth.current_user(changing, client.cookies["midori_session"], lock=True)
        assert cart.lock_cart(changing, current_owner) is not None
        event.listen(engine, "before_cursor_execute", before_lock)
        try:
            future = pool.submit(command, client, second, sku.id, second_quantity)
            assert reached.wait(timeout=5)
            apply(changing, current_owner, first, sku.id, first_quantity)
            response = future.result(timeout=10)
        finally:
            changing.rollback()
            event.remove(engine, "before_cursor_execute", before_lock)
    assert response.status_code == status, response.text
    current = client.get(PATH).json()
    assert current["total_quantity"] == expected_quantity
    if status == 200:
        assert response.json() == current
    else:
        assert response.json()["error"]["code"] == "NOT_FOUND"
    assert cart_state(migrated_database)["inventory"] == stock


@pytest.mark.parametrize("as_account", [False, True])
@pytest.mark.parametrize("limit", [2, 99])
def test_concurrent_increments_cannot_exceed_stock_or_quantity_limits(
    client: TestClient,
    migrated_database: Database,
    skus: list[Sku],
    as_account: bool,
    limit: int,
) -> None:
    if as_account:
        assert login(client).status_code == 200
    sku = skus[1]
    with migrated_database.sessions.begin() as session:
        session.execute(
            update(Inventory)
            .where(Inventory.sku_id == sku.id)
            .values(on_hand=limit if limit == 2 else 200, reserved=0)
        )
    assert command(client, "add", sku.id, limit - 1).status_code == 200
    cookies = dict(client.cookies)
    settings = Settings(
        database_url=migrated_database.engine.url.render_as_string(hide_password=False)
    )
    start = Barrier(2)

    def add(browser: TestClient) -> httpx.Response:
        start.wait(timeout=5)
        return command(browser, "add", sku.id, 1)

    with ExitStack() as stack:
        browsers = [stack.enter_context(TestClient(create_app(settings))) for _ in range(2)]
        # Build lazy route schemas sequentially; only the cart commands need to race.
        for browser in browsers:
            browser.cookies.update(cookies)
            assert browser.get(PATH).status_code == 200
        with ThreadPoolExecutor(max_workers=2) as pool:
            responses = list(pool.map(add, browsers))
    assert sorted(response.status_code for response in responses) == [200, 409]
    failed = next(response for response in responses if response.status_code == 409)
    assert failed.json()["error"]["code"] == "QUANTITY_CONFLICT"
    assert client.get(PATH).json()["total_quantity"] == limit


@pytest.mark.parametrize("operation", ["add", "set", "remove", "clear", "preview"])
@pytest.mark.parametrize("change", ["logout", "logout_all", "expire", "block"])
def test_a_command_waiting_for_the_user_lock_rechecks_session_before_accessing_the_cart(
    client: TestClient,
    migrated_database: Database,
    account: User,
    skus: list[Sku],
    operation: str,
    change: str,
) -> None:
    assert login(client).status_code == 200
    sku = skus[1]
    assert command(client, "add", sku.id, 1).status_code == 200
    before = cart_state(migrated_database)
    token = client.cookies["midori_session"]
    reached = Event()
    assert isinstance(client.app, Application)
    engine = client.app.state.database.engine

    def before_lock(
        connection: object,
        cursor: object,
        statement: str,
        parameters: object,
        context: object,
        executemany: bool,
    ) -> None:
        if "FROM users" in statement and "FOR UPDATE" in statement:
            reached.set()

    with ThreadPoolExecutor(max_workers=1) as pool, migrated_database.sessions() as changing:
        auth.current_user(changing, token, lock=True)
        event.listen(engine, "before_cursor_execute", before_lock)
        try:
            future = pool.submit(command, client, operation, sku.id)
            assert reached.wait(timeout=5)
            if change == "logout":
                auth.logout(changing, token)
            elif change == "logout_all":
                auth.logout_all(changing, token)
            elif change == "block":
                users.set_user_blocked(changing, account.id, is_blocked=True)
            else:
                changing.execute(
                    update(UserSession).values(
                        created_at=datetime.now(UTC) - timedelta(hours=2),
                        expires_at=datetime.now(UTC) - timedelta(seconds=1),
                    )
                )
                changing.commit()
            response = future.result(timeout=10)
        finally:
            changing.rollback()
            event.remove(engine, "before_cursor_execute", before_lock)
    assert response.status_code == 401, response.text
    assert response.json()["error"]["code"] == (
        "SESSION_EXPIRED" if change == "expire" else "AUTH_REQUIRED"
    )
    assert "Set-Cookie" not in response.headers
    assert cart_state(migrated_database) == before


def losing_transport(
    client: TestClient, path: str, method: str
) -> tuple[httpx.MockTransport, list[str]]:
    """Run the real API to completion, then discard one successful HTTP response."""
    lost = False
    requests: list[str] = []

    def forward(request: httpx.Request) -> httpx.Response:
        nonlocal lost
        requests.append(request.method + " " + request.url.path)
        response = client.request(
            request.method, str(request.url), headers=dict(request.headers), content=request.content
        )
        if (
            not lost
            and request.url.path == path
            and request.method == method
            and response.is_success
        ):
            lost = True
            raise httpx.ReadError("Response lost after server commit", request=request)
        return httpx.Response(
            response.status_code,
            headers=response.headers,
            content=response.content,
            request=request,
        )

    return httpx.MockTransport(forward), requests


@pytest.mark.parametrize("operation", ["add", "set", "remove", "clear"])
def test_lost_cart_response_is_recovered_by_reading_without_replaying_the_command(
    client: TestClient,
    migrated_database: Database,
    skus: list[Sku],
    operation: str,
) -> None:
    sku = skus[1]
    assert command(client, "add", sku.id, 1).status_code == 200
    assert command(client, "add", skus[2].id, 2).status_code == 200
    path, method = {
        "add": (PATH + "/items", "POST"),
        "set": (f"{PATH}/items/{sku.id}", "PATCH"),
        "remove": (f"{PATH}/items/{sku.id}", "DELETE"),
        "clear": (PATH, "DELETE"),
    }[operation]
    transport, requests = losing_transport(client, path, method)
    stock = cart_state(migrated_database)["inventory"]
    with httpx.Client(
        transport=transport, base_url="http://testserver", cookies=client.cookies
    ) as browser:
        with pytest.raises(httpx.ReadError):
            command(browser, operation, sku.id, 2)
        recovered = browser.get(PATH)
        assert recovered.status_code == 200
        expected = {
            "add": {sku.id: 3, skus[2].id: 2},
            "set": {sku.id: 2, skus[2].id: 2},
            "remove": {skus[2].id: 2},
            "clear": {},
        }[operation]
        assert {item["sku_id"]: item["quantity"] for item in recovered.json()["items"]} == expected
        assert requests.count(method + " " + path) == 1
        # POST is additive. A manual replay would be a second action, not a recovery read.
        if operation == "add":
            assert command(browser, "add", sku.id, 2).json()["items"][0]["quantity"] == 5
    assert cart_state(migrated_database)["inventory"] == stock


def test_lost_login_response_does_not_transfer_the_same_guest_items_twice(
    client: TestClient,
    migrated_database: Database,
    account: User,
    skus: list[Sku],
) -> None:
    assert command(client, "add", skus[1].id, 2).status_code == 200
    transport, _requests = losing_transport(client, "/api/v1/auth/login", "POST")
    with httpx.Client(
        transport=transport, base_url="http://testserver", cookies=client.cookies
    ) as browser:
        with pytest.raises(httpx.ReadError):
            login(browser)
        assert "midori_session" not in browser.cookies
        assert browser.get(PATH).json()["items"] == []
        restored = login(browser)
        assert restored.status_code == 200, restored.text
        assert restored.json()["cart_merge"]["guest_item_count"] == 0
        assert restored.json()["cart"]["total_quantity"] == 2
        assert browser.get(PATH).json() == restored.json()["cart"]
    with migrated_database.sessions() as session:
        assert cart.read_cart(session, cart.CartOwner(user_id=account.id)).total_quantity == 2


def test_lost_logout_response_keeps_revoked_cookies_from_opening_either_cart(
    client: TestClient,
    migrated_database: Database,
    account: User,
    skus: list[Sku],
) -> None:
    assert login(client).status_code == 200
    assert command(client, "add", skus[1].id, 2).status_code == 200
    transport, _requests = losing_transport(client, "/api/v1/auth/logout", "POST")
    with httpx.Client(
        transport=transport, base_url="http://testserver", cookies=client.cookies
    ) as browser:
        with pytest.raises(httpx.ReadError):
            browser.post("/api/v1/auth/logout", headers=headers(browser))
        assert "midori_session" in browser.cookies
        assert browser.get(PATH).status_code == 401
        assert command(browser, "add", skus[1].id).status_code == 401
        assert browser.post("/api/v1/auth/logout", headers=headers(browser)).status_code == 204
        assert browser.get(PATH).json()["items"] == []
    with migrated_database.sessions() as session:
        assert cart.read_cart(session, cart.CartOwner(user_id=account.id)).total_quantity == 2


def test_switching_accounts_and_logging_out_preserves_separate_saved_carts(
    client: TestClient,
    migrated_database: Database,
    account: User,
    password_hash: str,
    skus: list[Sku],
) -> None:
    with migrated_database.sessions.begin() as session:
        other = User(name="Ольга", email="other@example.com", password_hash=password_hash)
        session.add(other)
    assert command(client, "add", skus[1].id, 2).status_code == 200
    assert login(client).json()["cart"]["total_quantity"] == 2
    old_cookies = httpx.Cookies(client.cookies)
    assert login(client, "other@example.com").json()["cart"]["items"] == []
    assert command(client, "add", skus[2].id, 3).status_code == 200
    new_cookies = httpx.Cookies(client.cookies)
    client.cookies.clear()
    client.cookies.update(old_cookies)
    assert client.get(PATH).status_code == 401
    assert command(client, "clear", skus[1].id).status_code == 401
    client.cookies.clear()
    client.cookies.update(new_cookies)
    assert client.get(PATH).json()["total_quantity"] == 3
    assert client.post("/api/v1/auth/logout", headers=headers(client)).status_code == 204
    assert client.get(PATH).json()["items"] == []
    assert command(client, "add", skus[1].id, 1).status_code == 200
    assert login(client).json()["cart"]["total_quantity"] == 3
    with migrated_database.sessions() as session:
        assert cart.read_cart(session, cart.CartOwner(user_id=account.id)).total_quantity == 3
        assert cart.read_cart(session, cart.CartOwner(user_id=other.id)).total_quantity == 3


def test_guest_command_that_waits_for_login_stays_in_its_original_guest_cart(
    client: TestClient,
    migrated_database: Database,
    account: User,
    skus: list[Sku],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sku = skus[1]
    assert command(client, "add", sku.id, 2).status_code == 200
    guest_cookies = dict(client.cookies)
    login_locked, release_login, command_waiting = Event(), Event(), Event()
    original_limit = quantity_limit

    def pause_merge(session: Session, sku_id: int) -> int:
        login_locked.set()
        assert release_login.wait(timeout=5)
        return original_limit(session, sku_id)

    monkeypatch.setattr(cart_merge, "quantity_limit", pause_merge)
    settings = Settings(
        database_url=migrated_database.engine.url.render_as_string(hide_password=False)
    )
    with TestClient(create_app(settings), raise_server_exceptions=False) as guest:
        guest.cookies.update(guest_cookies)
        assert isinstance(guest.app, Application)
        engine = guest.app.state.database.engine

        def before_lock(
            connection: object,
            cursor: object,
            statement: str,
            parameters: object,
            context: object,
            executemany: bool,
        ) -> None:
            if "FROM carts" in statement and "FOR UPDATE" in statement:
                command_waiting.set()

        event.listen(engine, "before_cursor_execute", before_lock)
        try:
            with ThreadPoolExecutor(max_workers=2) as pool:
                signing_in = pool.submit(login, client)
                try:
                    assert login_locked.wait(timeout=5)
                    adding = pool.submit(command, guest, "add", sku.id, 1)
                    assert command_waiting.wait(timeout=5)
                    release_login.set()
                    assert signing_in.result(timeout=10).json()["cart"]["total_quantity"] == 2
                    assert adding.result(timeout=10).json()["total_quantity"] == 1
                finally:
                    release_login.set()
        finally:
            event.remove(engine, "before_cursor_execute", before_lock)
    assert client.get(PATH).json()["total_quantity"] == 2
    with migrated_database.sessions() as session:
        assert cart.read_cart(session, cart.CartOwner(user_id=account.id)).total_quantity == 2
        old_guest = cart.CartOwner(
            guest_token_hash=hash_guest_token(guest_cookies["midori_guest_session"], Settings())
        )
        assert cart.read_cart(session, old_guest).total_quantity == 1
