"""Live cart calculations and catalog races on real PostgreSQL."""

import hashlib
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal
from threading import Barrier, Event

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete, event, func, select, text, update
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.errors import ApiError
from app.core.http import Application
from app.db.session import Database
from app.main import create_app
from app.models import Brand, Cart, CartItem, Category, Inventory, Product, ProductStatus, Sku
from app.schemas.cart import CartResponse
from app.services import cart
from app.services.cart_availability import category_ancestors_query
from app.services.catalog_seed import seed_catalog

pytestmark = pytest.mark.postgres
PATH = "/api/v1/cart"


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


def owner(client: TestClient) -> cart.CartOwner:
    token = client.cookies["midori_guest_session"]
    return cart.CartOwner(guest_token_hash=hashlib.sha256(token.encode("ascii")).hexdigest())


def add(client: TestClient, sku: Sku, quantity: int = 1) -> None:
    response = client.post(
        f"{PATH}/items", json={"sku_id": sku.id, "quantity": quantity}, headers=headers(client)
    )
    assert response.status_code == 200, response.text


def change_catalog(session: Session, sku: Sku, change: str) -> str:
    """Apply one uncommitted catalog change; return the table whose row it locks."""
    product = session.get(Product, sku.product_id)
    assert product is not None
    if change in ("draft", "archived", "unpublished"):
        values = (
            {"published_at": None}
            if change == "unpublished"
            else {"status": ProductStatus.DRAFT if change == "draft" else ProductStatus.ARCHIVED}
        )
        session.execute(update(Product).where(Product.id == product.id).values(**values))
        return "products"
    if change in ("sku", "price"):
        session.execute(
            update(Sku)
            .where(Sku.id == sku.id)
            .values(**({"is_active": False} if change == "sku" else {"price": Decimal("0.10")}))
        )
        return "skus"
    if change == "brand":
        session.execute(update(Brand).where(Brand.id == product.brand_id).values(is_active=False))
        return "brands"
    if change in ("category", "ancestor"):
        category = session.get(Category, product.category_id)
        assert category is not None
        category_id = category.id if change == "category" else category.parent_id
        assert category_id is not None
        session.execute(update(Category).where(Category.id == category_id).values(is_active=False))
        return "categories"
    if change == "missing_inventory":
        session.execute(delete(Inventory).where(Inventory.sku_id == sku.id))
    else:
        stock_values = {
            "stock": {"on_hand": 3, "reserved": 2},
            "zero": {"on_hand": 0, "reserved": 0},
            "reserved": {"reserved": 22},
        }[change]
        session.execute(update(Inventory).where(Inventory.sku_id == sku.id).values(**stock_values))
    return "inventory"


@pytest.mark.parametrize("method", ["POST", "PATCH"])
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
        "zero",
        "reserved",
        "missing_inventory",
    ],
)
def test_unavailable_catalog_changes_reject_additions_and_quantity_updates(
    client: TestClient, migrated_database: Database, skus: list[Sku], method: str, change: str
) -> None:
    sku = skus[1]
    if method == "PATCH":
        add(client, sku, 2)
    with migrated_database.sessions.begin() as session:
        change_catalog(session, sku, change)
    path = f"{PATH}/items" if method == "POST" else f"{PATH}/items/{sku.id}"
    payload = {"quantity": 3, **({"sku_id": sku.id} if method == "POST" else {})}
    response = client.request(method, path, json=payload, headers=headers(client))
    assert response.status_code == 409 and response.json()["error"]["code"] == "SKU_UNAVAILABLE"
    assert response.json()["error"]["details"] == {}
    with migrated_database.sessions() as session:
        if method == "POST":
            assert session.scalar(select(func.count()).select_from(Cart)) == 0
        else:
            assert session.scalar(select(CartItem.quantity)) == 2
    response = client.get(PATH)
    assert response.status_code == 200
    if method == "PATCH":
        assert response.json()["items"][0]["available"] is False
        assert response.json()["total_quantity"] == 2


def test_decimal_totals_include_every_line_and_zero_prices(
    client: TestClient, migrated_database: Database, skus: list[Sku]
) -> None:
    with migrated_database.sessions.begin() as session:
        session.execute(update(Sku).where(Sku.id == skus[1].id).values(price=Decimal("0.10")))
        session.execute(update(Sku).where(Sku.id == skus[2].id).values(price=Decimal("0.29")))
    add(client, skus[1], 3)
    add(client, skus[2], 7)
    response = client.get(PATH).json()
    assert [item["line_total"] for item in response["items"]] == ["0.30", "2.03"]
    assert response["total"] == "2.33" and response["total_quantity"] == 10
    with migrated_database.sessions.begin() as session:
        session.execute(update(Sku).values(price=Decimal("0.00")))
    response = client.get(PATH).json()
    assert response["total"] == "0.00"
    assert all(item["unit_price"] == item["line_total"] == "0.00" for item in response["items"])
    assert all(item["available"] for item in response["items"])


def test_maximum_price_and_quantities_have_exact_multi_line_totals(
    client: TestClient, migrated_database: Database, skus: list[Sku]
) -> None:
    with migrated_database.sessions.begin() as session:
        session.execute(update(Sku).values(price=Decimal("9999999999.99")))
        session.execute(update(Inventory).values(on_hand=200, reserved=0))
    for sku in skus[1:]:
        add(client, sku, 99)
    response = client.get(PATH).json()
    assert [item["line_total"] for item in response["items"]] == ["989999999999.01"] * 2
    assert response["total"] == "1979999999998.02" and response["total_quantity"] == 198
    assert all(item["available"] for item in response["items"])


def test_reduced_stock_does_not_rewrite_quantity_and_allows_a_valid_reduction(
    client: TestClient, migrated_database: Database, skus: list[Sku]
) -> None:
    sku = skus[1]
    add(client, sku, 2)
    with migrated_database.sessions.begin() as session:
        change_catalog(session, sku, "stock")
    with migrated_database.sessions() as session:
        before = session.scalar(select(CartItem))
        assert before is not None
        item_dates = (before.created_at, before.updated_at)
    response = client.get(PATH).json()
    assert response["items"][0]["quantity"] == 2 and not response["items"][0]["available"]
    with migrated_database.sessions() as session:
        item = session.scalar(select(CartItem))
        assert item is not None and (item.created_at, item.updated_at) == item_dates
    response = client.patch(f"{PATH}/items/{sku.id}", json={"quantity": 1}, headers=headers(client))
    assert response.status_code == 200 and response.json()["items"][0]["available"]
    with migrated_database.sessions() as session:
        stock = session.get(Inventory, sku.id)
        assert stock is not None and (stock.on_hand, stock.reserved) == (3, 2)


@pytest.mark.parametrize("method", ["add", "set"])
@pytest.mark.parametrize(
    "change",
    ["archived", "sku", "brand", "ancestor", "stock", "reserved", "missing_inventory", "price"],
)
def test_mutation_rechecks_catalog_changes_after_waiting_for_locks(
    client: TestClient, migrated_database: Database, skus: list[Sku], method: str, change: str
) -> None:
    sku = skus[1]
    add(client, sku, 2)
    cart_owner = owner(client)
    reached_lock = Event()

    def mutate() -> CartResponse:
        with migrated_database.sessions() as session:
            session.execute(text("SET LOCAL lock_timeout = '5s'"))
            operation = cart.add_item if method == "add" else cart.set_quantity
            return operation(session, cart_owner, sku.id, 3)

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
            future = pool.submit(mutate)
            assert reached_lock.wait(timeout=5)
            changing.commit()
            if change == "price":
                response = future.result(timeout=10)
                quantity = 5 if method == "add" else 3
                assert response.total_quantity == quantity
                assert response.items[0].unit_price == "0.10"
                assert response.total == ("0.50" if method == "add" else "0.30")
            else:
                with pytest.raises(ApiError) as caught:
                    future.result(timeout=10)
                assert caught.value.code == (
                    "QUANTITY_CONFLICT" if change == "stock" else "SKU_UNAVAILABLE"
                )
        finally:
            changing.rollback()
            event.remove(migrated_database.engine, "before_cursor_execute", before_lock)
    if change != "price":
        with migrated_database.sessions() as session:
            assert session.scalar(select(CartItem.quantity)) == 2


def test_moving_to_an_unlocked_category_branch_rejects_the_change(
    client: TestClient, migrated_database: Database, skus: list[Sku]
) -> None:
    sku = skus[1]
    add(client, sku, 2)
    cart_owner = owner(client)
    reached_lock = Event()
    with migrated_database.sessions.begin() as session:
        parent = Category(slug="new-parent", name="Новая категория")
        session.add(parent)

    def before_lock(
        connection: object,
        cursor: object,
        statement: str,
        parameters: object,
        context: object,
        executemany: bool,
    ) -> None:
        if "FROM categories" in statement and "FOR SHARE" in statement:
            reached_lock.set()

    def mutate() -> CartResponse:
        with migrated_database.sessions() as session:
            session.execute(text("SET LOCAL lock_timeout = '5s'"))
            return cart.add_item(session, cart_owner, sku.id, 1)

    with ThreadPoolExecutor(max_workers=1) as pool, migrated_database.sessions() as changing:
        product = changing.get(Product, sku.product_id)
        assert product is not None
        changing.execute(
            update(Category).where(Category.id == product.category_id).values(parent_id=parent.id)
        )
        event.listen(migrated_database.engine, "before_cursor_execute", before_lock)
        try:
            future = pool.submit(mutate)
            assert reached_lock.wait(timeout=5)
            changing.commit()
            with pytest.raises(ApiError) as caught:
                future.result(timeout=10)
            assert caught.value.code == "SKU_UNAVAILABLE"
        finally:
            changing.rollback()
            event.remove(migrated_database.engine, "before_cursor_execute", before_lock)
    assert client.get(PATH).json()["total_quantity"] == 2
    assert client.get(PATH).json()["items"][0]["available"]


def test_reassigning_a_sku_while_waiting_cannot_validate_the_old_product(
    client: TestClient, migrated_database: Database, skus: list[Sku]
) -> None:
    sku = skus[1]
    add(client, sku, 2)
    cart_owner = owner(client)
    reached_lock = Event()
    with migrated_database.sessions.begin() as session:
        original = session.get(Product, sku.product_id)
        assert original is not None
        replacement = Product(
            slug="replacement-product",
            name="Другой товар",
            category_id=original.category_id,
            brand_id=original.brand_id,
            country_of_origin="JP",
            status=ProductStatus.PUBLISHED,
            published_at=original.published_at,
        )
        session.add(replacement)

    def before_lock(
        connection: object,
        cursor: object,
        statement: str,
        parameters: object,
        context: object,
        executemany: bool,
    ) -> None:
        if "FROM skus" in statement and "FOR SHARE" in statement:
            reached_lock.set()

    def mutate() -> CartResponse:
        with migrated_database.sessions() as session:
            session.execute(text("SET LOCAL lock_timeout = '5s'"))
            return cart.add_item(session, cart_owner, sku.id, 1)

    with ThreadPoolExecutor(max_workers=1) as pool, migrated_database.sessions() as changing:
        changing.execute(update(Sku).where(Sku.id == sku.id).values(product_id=replacement.id))
        event.listen(migrated_database.engine, "before_cursor_execute", before_lock)
        try:
            future = pool.submit(mutate)
            assert reached_lock.wait(timeout=5)
            changing.commit()
            with pytest.raises(ApiError) as caught:
                future.result(timeout=10)
            assert caught.value.code == "SKU_UNAVAILABLE"
        finally:
            changing.rollback()
            event.remove(migrated_database.engine, "before_cursor_execute", before_lock)
    current = client.get(PATH).json()
    assert current["total_quantity"] == 2
    assert current["items"][0]["name"] == "Другой товар"


def test_catalog_locks_remain_held_until_the_mutation_commits(
    client: TestClient,
    migrated_database: Database,
    skus: list[Sku],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sku = skus[1]
    cart_owner = owner(client)
    read_cart = cart.read_cart
    checked = Event()

    def read_with_lock_checks(
        session: Session, current_owner: cart.CartOwner | None
    ) -> CartResponse:
        product = session.get(Product, sku.product_id)
        assert product is not None
        queries = [
            select(Product).where(Product.id == product.id),
            select(Sku).where(Sku.id == sku.id),
            select(Brand).where(Brand.id == product.brand_id),
            select(Inventory).where(Inventory.sku_id == sku.id),
        ]
        for category_id in session.scalars(category_ancestors_query(product.category_id)):
            queries.append(select(Category).where(Category.id == category_id))
        for query in queries:
            with migrated_database.sessions() as writing:
                with pytest.raises(OperationalError) as caught:
                    writing.execute(query.with_for_update(nowait=True)).all()
                assert getattr(caught.value.orig, "sqlstate", None) == "55P03"
        checked.set()
        return read_cart(session, current_owner)

    monkeypatch.setattr(cart, "read_cart", read_with_lock_checks)
    with migrated_database.sessions() as session:
        response = cart.add_item(session, cart_owner, sku.id, 2)
    assert checked.is_set() and response.total_quantity == 2
    # After commit a catalog update can proceed normally.
    with migrated_database.sessions.begin() as session:
        session.execute(text("SET LOCAL lock_timeout = '1s'"))
        session.execute(update(Sku).where(Sku.id == sku.id).values(price=Decimal("0.20")))


def test_independent_carts_can_share_the_last_available_unit_without_reserving_it(
    migrated_database: Database, skus: list[Sku], monkeypatch: pytest.MonkeyPatch
) -> None:
    sku = skus[1]
    with migrated_database.sessions.begin() as session:
        session.execute(
            update(Inventory).where(Inventory.sku_id == sku.id).values(on_hand=1, reserved=0)
        )
    ready = Barrier(2)
    read_cart = cart.read_cart

    def read_together(session: Session, cart_owner: cart.CartOwner | None) -> CartResponse:
        ready.wait(timeout=5)
        return read_cart(session, cart_owner)

    def mutate(digest: str) -> CartResponse:
        with migrated_database.sessions() as session:
            session.execute(text("SET LOCAL lock_timeout = '5s'"))
            return cart.add_item(session, cart.CartOwner(guest_token_hash=digest), sku.id, 1)

    monkeypatch.setattr(cart, "read_cart", read_together)
    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(mutate, ["a" * 64, "b" * 64]))
    assert all(
        response.total_quantity == 1 and response.items[0].available for response in responses
    )
    with migrated_database.sessions() as session:
        stock = session.get(Inventory, sku.id)
        assert stock is not None and (stock.on_hand, stock.reserved) == (1, 0)


def test_cached_cart_items_do_not_hide_a_committed_quantity_change(
    client: TestClient, migrated_database: Database, skus: list[Sku]
) -> None:
    sku = skus[1]
    add(client, sku)
    with migrated_database.sessions() as session:
        item = session.scalar(select(CartItem))
        assert item is not None and item.quantity == 1
        response = client.patch(
            f"{PATH}/items/{sku.id}", json={"quantity": 5}, headers=headers(client)
        )
        assert response.status_code == 200
        response_cart = cart.add_item(session, owner(client), sku.id, 2)
        assert response_cart.total_quantity == 7


def test_inventory_created_after_an_empty_lock_result_is_not_used_without_a_lock(
    client: TestClient, migrated_database: Database, skus: list[Sku]
) -> None:
    sku = skus[1]
    with migrated_database.sessions.begin() as session:
        session.execute(delete(Inventory).where(Inventory.sku_id == sku.id))
    inserted = Event()

    def insert_after_lookup(
        connection: object,
        cursor: object,
        statement: str,
        parameters: object,
        context: object,
        executemany: bool,
    ) -> None:
        if "FROM inventory" not in statement or "FOR SHARE" not in statement or inserted.is_set():
            return
        inserted.set()
        with migrated_database.sessions.begin() as session:
            session.add(Inventory(sku_id=sku.id, on_hand=1, reserved=0))

    event.listen(migrated_database.engine, "after_cursor_execute", insert_after_lookup)
    try:
        with migrated_database.sessions() as session:
            with pytest.raises(ApiError) as caught:
                cart.add_item(session, owner(client), sku.id, 1)
            assert caught.value.code == "SKU_UNAVAILABLE"
    finally:
        event.remove(migrated_database.engine, "after_cursor_execute", insert_after_lookup)
    assert inserted.is_set()
    with migrated_database.sessions() as session:
        assert session.scalar(select(func.count()).select_from(Cart)) == 0
        assert cart.add_item(session, owner(client), sku.id, 1).items[0].available


def test_get_reads_one_catalog_snapshot_without_mutating_the_cart(
    client: TestClient, migrated_database: Database, skus: list[Sku]
) -> None:
    sku = skus[1]
    add(client, sku, 2)
    original = client.get(PATH).json()
    changed = Event()
    cart_reads = []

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
        cart_reads.append(statement)
        if not changed.is_set():
            changed.set()
            with migrated_database.sessions.begin() as session:
                session.execute(update(Sku).where(Sku.id == sku.id).values(price=Decimal("0.10")))
                session.execute(
                    update(Product)
                    .where(Product.id == sku.product_id)
                    .values(name="Новое название")
                )
                session.execute(
                    update(Inventory).where(Inventory.sku_id == sku.id).values(reserved=22)
                )

    assert isinstance(client.app, Application)
    engine = client.app.state.database.engine
    event.listen(engine, "after_cursor_execute", after_read)
    try:
        assert client.get(PATH).json() == original
        assert len(cart_reads) == 1
        current = client.get(PATH).json()
    finally:
        event.remove(engine, "after_cursor_execute", after_read)
    assert current["items"][0]["unit_price"] == "0.10"
    assert current["total"] == "0.20"
    assert current["items"][0]["name"] == "Новое название"
    assert current["items"][0]["available"] is False
