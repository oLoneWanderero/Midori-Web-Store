"""Real PostgreSQL races: last units, retries and catalog writers."""

from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal
from threading import Barrier, Event
from uuid import uuid4

import pytest
from sqlalchemy import event, func, select, text, update

from app.core.config import Settings
from app.core.errors import ApiError
from app.db.session import Database
from app.models import (
    Brand,
    CartItem,
    Category,
    Inventory,
    Order,
    OrderItem,
    Product,
    ProductStatus,
    Sku,
)
from app.schemas.order import CreateOrderRequest
from app.services import cart, orders
from app.services.catalog_seed import seed_catalog

pytestmark = pytest.mark.postgres


@pytest.fixture
def skus(migrated_database: Database) -> list[Sku]:
    with migrated_database.sessions() as session:
        seed_catalog(session, product_count=3)
        session.execute(update(Inventory).values(on_hand=20, reserved=0))
        session.commit()
        return list(session.scalars(select(Sku).order_by(Sku.id)))[1:]


def prepare(database: Database, owner: cart.CartOwner, skus: list[Sku]) -> CreateOrderRequest:
    with database.sessions() as session:
        for sku in skus:
            cart.add_item(session, owner, sku.id, 1)
    return CreateOrderRequest.model_validate(
        dict(
            client_request_id=str(uuid4()),
            customer_name="Анна",
            phone="+79141234567",
            email=None,
            comment=None,
            payment_method="PAY_ON_PICKUP",
            items=[{"sku_id": sku.id, "quantity": 1} for sku in skus],
        )
    )


def apply(
    database: Database, owner: cart.CartOwner, body: CreateOrderRequest
) -> orders.CreationResult | ApiError:
    with database.sessions() as session:
        session.execute(text("SET LOCAL lock_timeout = '5s'"))
        try:
            return orders.create_order(session, owner, body, Settings())
        except ApiError as error:
            return error


@pytest.mark.parametrize("scenario", ["last_units", "same", "changed", "foreign", "new_key"])
def test_parallel_creations_have_one_commit_and_no_duplicate_reservation(
    migrated_database: Database, skus: list[Sku], scenario: str
) -> None:
    first_owner = cart.CartOwner(guest_token_hash="a" * 64)
    second_owner = (
        first_owner
        if scenario in {"same", "changed", "new_key"}
        else cart.CartOwner(guest_token_hash="b" * 64)
    )
    first = prepare(migrated_database, first_owner, skus)
    if second_owner != first_owner:
        prepare(migrated_database, second_owner, list(reversed(skus)))
    if scenario == "last_units":
        with migrated_database.sessions.begin() as session:
            session.execute(update(Inventory).values(on_hand=1))
    second = first.model_copy(deep=True)
    if scenario in {"last_units", "new_key"}:
        second.client_request_id = uuid4()
    if scenario == "changed":
        second.comment = "Другой запрос"

    start = Barrier(2)

    def synchronize(*args: object) -> None:
        if "pg_advisory_xact_lock" in str(args[2]):
            start.wait(timeout=10)

    event.listen(migrated_database.engine, "before_cursor_execute", synchronize)
    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [
                pool.submit(apply, migrated_database, owner, body)
                for owner, body in ((first_owner, first), (second_owner, second))
            ]
            results = [future.result(timeout=15) for future in futures]
    finally:
        event.remove(migrated_database.engine, "before_cursor_execute", synchronize)
    successes = [result for result in results if isinstance(result, orders.CreationResult)]
    failures = [result for result in results if isinstance(result, ApiError)]
    assert sum(result.created for result in successes) == 1
    if scenario == "same":
        assert len(successes) == 2 and successes[0].response == successes[1].response
        assert sorted(result.created for result in successes) == [False, True]
    else:
        assert len(failures) == 1
        assert (
            failures[0].code
            == {
                "last_units": "SKU_UNAVAILABLE",
                "changed": "IDEMPOTENCY_CONFLICT",
                "foreign": "ORDER_NOT_FOUND",
                "new_key": "CART_CHANGED",
            }[scenario]
        )
    with migrated_database.sessions() as session:
        assert session.scalar(select(func.count()).select_from(Order)) == 1
        assert session.scalar(select(func.count()).select_from(OrderItem)) == len(skus)
        for sku in skus:
            inventory = session.get(Inventory, sku.id)
            assert inventory is not None and inventory.reserved == 1
            assert inventory.on_hand == (1 if scenario == "last_units" else 20)
        assert session.scalar(select(func.count()).select_from(CartItem)) == (
            len(skus) if second_owner != first_owner else 0
        )


@pytest.mark.parametrize("change", ["price", "product", "sku", "brand", "category", "stock"])
def test_creation_waits_for_catalog_writer_and_rechecks_committed_values(
    migrated_database: Database, skus: list[Sku], change: str
) -> None:
    owner = cart.CartOwner(guest_token_hash="a" * 64)
    sku = skus[0]
    body = prepare(migrated_database, owner, [sku])
    writer = migrated_database.sessions()
    product = writer.get(Product, sku.product_id)
    assert product is not None
    if change == "price":
        writer.execute(update(Sku).where(Sku.id == sku.id).values(price=Decimal("123.45")))
        table = "skus"
    elif change == "product":
        writer.execute(
            update(Product).where(Product.id == product.id).values(status=ProductStatus.ARCHIVED)
        )
        table = "products"
    elif change == "sku":
        writer.execute(update(Sku).where(Sku.id == sku.id).values(is_active=False))
        table = "skus"
    elif change == "brand":
        writer.execute(update(Brand).where(Brand.id == product.brand_id).values(is_active=False))
        table = "brands"
    elif change == "category":
        writer.execute(
            update(Category).where(Category.id == product.category_id).values(is_active=False)
        )
        table = "categories"
    else:
        writer.execute(update(Inventory).where(Inventory.sku_id == sku.id).values(reserved=20))
        table = "inventory"
    waiting = Event()

    def observe(*args: object) -> None:
        statement = str(args[2])
        if f"FROM {table}" in statement and ("FOR SHARE" in statement or "FOR UPDATE" in statement):
            waiting.set()

    event.listen(migrated_database.engine, "before_cursor_execute", observe)
    pool = ThreadPoolExecutor(max_workers=1)
    try:
        future = pool.submit(apply, migrated_database, owner, body)
        assert waiting.wait(timeout=10)
        assert not future.done()
        writer.commit()
        result = future.result(timeout=10)
    finally:
        writer.rollback()
        writer.close()
        pool.shutdown(wait=True)
        event.remove(migrated_database.engine, "before_cursor_execute", observe)
    with migrated_database.sessions() as session:
        if change == "price":
            assert isinstance(result, orders.CreationResult) and result.created
            assert session.scalar(select(OrderItem.unit_price)) == Decimal("123.45")
        else:
            assert isinstance(result, ApiError) and result.code == "SKU_UNAVAILABLE"
            assert session.scalar(select(func.count()).select_from(Order)) == 0
            assert session.scalar(select(CartItem.quantity)) == 1
            assert session.scalar(select(Inventory.reserved).where(Inventory.sku_id == sku.id)) == (
                20 if change == "stock" else 0
            )
