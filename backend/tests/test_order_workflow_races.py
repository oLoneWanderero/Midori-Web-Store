"""Actual staff commands competing with customer cancellation and worker expiration."""

from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from threading import Barrier, Event

import pytest
from order_helpers import Account, create_account, saved_order
from sqlalchemy import event, func, select, text, update

from app.core.config import Settings
from app.core.errors import ApiError
from app.core.passwords import hash_password
from app.db.session import Database
from app.models import (
    Inventory,
    Order,
    OrderStatus,
    OrderStatusHistory,
    Sku,
    StockMovement,
    User,
    UserRole,
)
from app.schemas.account_order import AccountOrderResponse
from app.schemas.staff_order import StaffOrderCommand, StaffOrderResponse
from app.services import account_orders, staff_orders
from app.services.catalog_seed import seed_catalog
from app.services.order_expiration import expire_orders

pytestmark = pytest.mark.postgres


@pytest.fixture(scope="module")
def password_hash() -> str:
    return hash_password("test-password-123")


@pytest.fixture
def accounts(migrated_database: Database, password_hash: str) -> list[Account]:
    return [
        create_account(migrated_database, password_hash, email=f"account{i}@example.com", role=role)
        for i, role in enumerate((UserRole.STAFF, UserRole.STAFF, UserRole.CUSTOMER))
    ]


@pytest.fixture
def skus(migrated_database: Database) -> list[Sku]:
    with migrated_database.sessions() as session:
        seed_catalog(session, product_count=3)
        session.execute(update(Inventory).values(on_hand=100, reserved=0))
        session.commit()
        return list(session.scalars(select(Sku).order_by(Sku.id)))[1:]


def apply(
    database: Database, account: Account, order_id: int, operation: str
) -> StaffOrderResponse | AccountOrderResponse | ApiError | int:
    with database.sessions() as session:
        session.execute(text("SET LOCAL lock_timeout = '5s'"))
        try:
            if operation == "expire":
                return expire_orders(session, batch_size=1)
            if operation == "customer-cancel":
                return account_orders.cancel_account_order(session, account.token, order_id)
            return staff_orders.command_order(
                session, account.token, order_id, StaffOrderCommand(operation), Settings()
            )
        except ApiError as error:
            return error


@pytest.mark.parametrize("second", ["complete", "cancel", "customer-cancel"])
def test_competing_final_commands_have_one_winner_and_one_terminal_event(
    migrated_database: Database, accounts: list[Account], skus: list[Sku], second: str
) -> None:
    order = saved_order(migrated_database, accounts[2].user.id, skus, status=OrderStatus.READY)
    start = Barrier(2)

    def synchronize(*args: object) -> None:
        if "FROM orders" in str(args[2]) and "FOR UPDATE" in str(args[2]):
            start.wait(timeout=10)

    event.listen(migrated_database.engine, "before_cursor_execute", synchronize)
    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            first = pool.submit(apply, migrated_database, accounts[0], order.id, "complete")
            other = pool.submit(
                apply,
                migrated_database,
                accounts[2] if second == "customer-cancel" else accounts[1],
                order.id,
                second,
            )
            results = [first.result(timeout=15), other.result(timeout=15)]
    finally:
        event.remove(migrated_database.engine, "before_cursor_execute", synchronize)
    assert (
        sum(isinstance(result, (StaffOrderResponse, AccountOrderResponse)) for result in results)
        == 1
    )
    errors = [result for result in results if isinstance(result, ApiError)]
    assert len(errors) == 1 and errors[0].code == "ORDER_STATE_CONFLICT"
    with migrated_database.sessions() as session:
        status = session.scalar(select(Order.status).where(Order.id == order.id))
        assert status in {OrderStatus.COMPLETED, OrderStatus.CANCELLED}
        completed = status is OrderStatus.COMPLETED
        assert all(
            (row.on_hand, row.reserved) == (98 if completed else 100, 0)
            for row in session.scalars(
                select(Inventory).where(Inventory.sku_id.in_([sku.id for sku in skus]))
            )
        )
        assert session.scalar(select(func.count()).select_from(StockMovement)) == (
            len(skus) if completed else 0
        )
        assert (
            session.scalar(
                select(func.count())
                .select_from(OrderStatusHistory)
                .where(OrderStatusHistory.order_id == order.id)
            )
            == 4
        )


@pytest.mark.parametrize("command", ["complete", "cancel", "customer-cancel"])
def test_command_and_worker_cannot_issue_or_release_the_same_expired_order_twice(
    migrated_database: Database, accounts: list[Account], skus: list[Sku], command: str
) -> None:
    order = saved_order(
        migrated_database,
        accounts[2].user.id,
        skus,
        status=OrderStatus.READY,
        created_at=datetime.now(UTC) - timedelta(days=2),
    )
    start = Barrier(2)

    def synchronize(*args: object) -> None:
        if "FROM orders" in str(args[2]) and "FOR UPDATE" in str(args[2]):
            start.wait(timeout=10)

    event.listen(migrated_database.engine, "before_cursor_execute", synchronize)
    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            worker = pool.submit(apply, migrated_database, accounts[1], order.id, "expire")
            pending = pool.submit(
                apply,
                migrated_database,
                accounts[2] if command == "customer-cancel" else accounts[0],
                order.id,
                command,
            )
            worker.result(timeout=15)
            result = pending.result(timeout=15)
            assert isinstance(result, ApiError) and result.details == {"current_status": "EXPIRED"}
    finally:
        event.remove(migrated_database.engine, "before_cursor_execute", synchronize)
    with migrated_database.sessions() as session:
        assert (
            session.scalar(select(Order.status).where(Order.id == order.id)) is OrderStatus.EXPIRED
        )
        assert session.scalar(select(func.count()).select_from(StockMovement)) == 0
        assert (
            session.scalar(
                select(func.count())
                .select_from(OrderStatusHistory)
                .where(
                    OrderStatusHistory.order_id == order.id,
                    OrderStatusHistory.status == OrderStatus.EXPIRED,
                )
            )
            == 1
        )
        assert all(
            (row.on_hand, row.reserved) == (100, 0)
            for row in session.scalars(
                select(Inventory).where(Inventory.sku_id.in_([sku.id for sku in skus]))
            )
        )


def test_staff_role_is_rechecked_after_waiting_for_the_user_lock(
    migrated_database: Database, accounts: list[Account], skus: list[Sku]
) -> None:
    order = saved_order(migrated_database, None, skus, status=OrderStatus.READY)
    writer = migrated_database.sessions()
    writer.scalar(select(User).where(User.id == accounts[0].user.id).with_for_update())
    waiting = Event()

    def observe(*args: object) -> None:
        if "FROM users" in str(args[2]) and "FOR UPDATE" in str(args[2]):
            waiting.set()

    event.listen(migrated_database.engine, "before_cursor_execute", observe)
    pool = ThreadPoolExecutor(max_workers=1)
    try:
        future = pool.submit(apply, migrated_database, accounts[0], order.id, "complete")
        assert waiting.wait(timeout=10) and not future.done()
        writer.execute(
            update(User).where(User.id == accounts[0].user.id).values(role=UserRole.CUSTOMER)
        )
        writer.commit()
        result = future.result(timeout=10)
        assert isinstance(result, ApiError) and result.code == "FORBIDDEN"
    finally:
        writer.rollback()
        writer.close()
        pool.shutdown(wait=True)
        event.remove(migrated_database.engine, "before_cursor_execute", observe)
    with migrated_database.sessions() as session:
        assert session.scalar(select(Order.status).where(Order.id == order.id)) is OrderStatus.READY
        assert session.scalar(select(StockMovement.id)) is None
