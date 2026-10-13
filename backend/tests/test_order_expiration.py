"""Worker batches, locked orders, interruption, retries and transaction failures."""

from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from threading import Barrier, Event

import pytest
from order_helpers import Account, create_account, saved_order
from sqlalchemy import event, select, update
from sqlalchemy.orm import Session

from app.core.passwords import hash_password
from app.db.session import Database
from app.models import (
    Inventory,
    Order,
    OrderActorType,
    OrderStatus,
    OrderStatusHistory,
    Sku,
    StockMovement,
)
from app.services.catalog_seed import seed_catalog
from app.services.order_expiration import expire_orders

pytestmark = pytest.mark.postgres


@pytest.fixture
def account(migrated_database: Database) -> Account:
    return create_account(migrated_database, hash_password("test-password-123"))


@pytest.fixture
def skus(migrated_database: Database) -> list[Sku]:
    with migrated_database.sessions() as session:
        seed_catalog(session, product_count=3)
        session.execute(update(Inventory).values(on_hand=100, reserved=0))
        session.commit()
        return list(session.scalars(select(Sku).order_by(Sku.id)))[1:]


def overdue(
    database: Database,
    skus: list[Sku],
    *,
    user_id: int | None = None,
    status: OrderStatus = OrderStatus.NEW,
) -> Order:
    return saved_order(
        database, user_id, skus, status=status, created_at=datetime.now(UTC) - timedelta(days=2)
    )


def run_pass(database: Database, *, size: int = 100, stop: Event | None = None) -> int:
    with database.sessions() as session:
        return expire_orders(session, batch_size=size, stop=stop)


def assert_expiration(database: Database, orders: list[Order]) -> None:
    with database.sessions() as session:
        for order in orders:
            current = session.get(Order, order.id)
            assert (
                current is not None
                and current.status is OrderStatus.EXPIRED
                and current.reserved_until is None
            )
            history = list(
                session.scalars(
                    select(OrderStatusHistory).where(
                        OrderStatusHistory.order_id == order.id,
                        OrderStatusHistory.status == OrderStatus.EXPIRED,
                    )
                )
            )
            assert len(history) == 1 and history[0].actor_type is OrderActorType.SYSTEM
            assert history[0].actor_name is None and history[0].actor_user_id is None
        assert session.scalar(select(StockMovement.id)) is None


def test_bounded_pass_expires_active_states_and_ignores_future_and_final_orders(
    migrated_database: Database, account: Account, skus: list[Sku]
) -> None:
    orders = [
        overdue(migrated_database, skus, user_id=account.user.id, status=status)
        for status in (OrderStatus.NEW, OrderStatus.ASSEMBLING, OrderStatus.READY)
    ]
    future = saved_order(migrated_database, None, skus)
    saved_order(migrated_database, None, skus, status=OrderStatus.CANCELLED)
    assert run_pass(migrated_database, size=2) == 2
    assert run_pass(migrated_database, size=2) == 1
    assert run_pass(migrated_database) == 0
    assert_expiration(migrated_database, orders)
    with migrated_database.sessions() as session:
        current = session.get(Order, future.id)
        assert current is not None and current.status is OrderStatus.NEW
        assert all(
            (row.on_hand, row.reserved) == (100, 2)
            for row in session.scalars(
                select(Inventory).where(Inventory.sku_id.in_([sku.id for sku in skus]))
            )
        )


def test_parallel_workers_release_each_order_once(
    migrated_database: Database, skus: list[Sku]
) -> None:
    orders = [overdue(migrated_database, skus) for _ in range(6)]
    start = Barrier(2)

    def worker() -> int:
        start.wait(timeout=10)
        return run_pass(migrated_database)

    with ThreadPoolExecutor(max_workers=2) as pool:
        counts = list(pool.map(lambda _: worker(), range(2)))
    assert sum(counts) == 6
    assert_expiration(migrated_database, orders)
    with migrated_database.sessions() as session:
        assert all(
            (row.on_hand, row.reserved) == (100, 0)
            for row in session.scalars(
                select(Inventory).where(Inventory.sku_id.in_([sku.id for sku in skus]))
            )
        )
    assert run_pass(migrated_database) == 0


def test_worker_skips_a_locked_order_and_can_expire_it_on_the_next_pass(
    migrated_database: Database, skus: list[Sku]
) -> None:
    first, second = [overdue(migrated_database, skus) for _ in range(2)]
    writer = migrated_database.sessions()
    writer.scalar(select(Order).where(Order.id == first.id).with_for_update())
    pool = ThreadPoolExecutor(max_workers=1)
    try:
        assert pool.submit(run_pass, migrated_database).result(timeout=10) == 1
        with migrated_database.sessions() as session:
            assert (
                session.scalar(select(Order.status).where(Order.id == first.id)) is OrderStatus.NEW
            )
            assert (
                session.scalar(select(Order.status).where(Order.id == second.id))
                is OrderStatus.EXPIRED
            )
    finally:
        writer.rollback()
        writer.close()
        pool.shutdown(wait=True)
    assert run_pass(migrated_database) == 1


def test_stop_between_orders_keeps_completed_work_and_restart_finishes_the_rest(
    migrated_database: Database, skus: list[Sku]
) -> None:
    orders = [overdue(migrated_database, skus) for _ in range(3)]
    stop = Event()

    def stop_after_commit(session: Session) -> None:
        if session.bind is migrated_database.engine:
            stop.set()

    event.listen(Session, "after_commit", stop_after_commit)
    try:
        assert run_pass(migrated_database, stop=stop) == 1
    finally:
        event.remove(Session, "after_commit", stop_after_commit)
    assert run_pass(migrated_database) == 2
    assert run_pass(migrated_database) == 0
    with migrated_database.sessions() as session:
        assert all(
            session.scalar(select(Order.status).where(Order.id == order.id)) is OrderStatus.EXPIRED
            for order in orders
        )


def test_error_in_second_order_preserves_first_commit_and_rolls_back_only_current_order(
    migrated_database: Database, skus: list[Sku]
) -> None:
    first, second = [overdue(migrated_database, skus) for _ in range(2)]
    inserts = 0

    def fail_history(*args: object) -> None:
        nonlocal inserts
        if str(args[2]).startswith("INSERT INTO order_status_history"):
            inserts += 1
            if inserts == 2:
                raise RuntimeError("synthetic worker interruption")

    event.listen(migrated_database.engine, "before_cursor_execute", fail_history)
    try:
        with pytest.raises(RuntimeError):
            run_pass(migrated_database)
    finally:
        event.remove(migrated_database.engine, "before_cursor_execute", fail_history)
    with migrated_database.sessions() as session:
        assert (
            session.scalar(select(Order.status).where(Order.id == first.id)) is OrderStatus.EXPIRED
        )
        assert session.scalar(select(Order.status).where(Order.id == second.id)) is OrderStatus.NEW
        assert all(
            row.reserved == 2
            for row in session.scalars(
                select(Inventory).where(Inventory.sku_id.in_([sku.id for sku in skus]))
            )
        )
    assert run_pass(migrated_database) == 1


@pytest.mark.parametrize("size", [0, 1001])
def test_invalid_batch_limits_do_not_open_business_transactions(
    migrated_database: Database, size: int
) -> None:
    with pytest.raises(ValueError):
        run_pass(migrated_database, size=size)
