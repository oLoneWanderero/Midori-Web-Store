"""Cancellation races against another device, staff work and session revocation."""

from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from threading import Barrier, Event

import pytest
from order_helpers import Account, create_account, saved_order
from sqlalchemy import delete, event, func, select, text, update
from sqlalchemy.orm import Session

from app.core.errors import ApiError
from app.core.passwords import hash_password
from app.db.session import Database
from app.models import (
    Inventory,
    Order,
    OrderActorType,
    OrderStatus,
    OrderStatusHistory,
    PaymentStatus,
    Sku,
    User,
    UserRole,
    UserSession,
)
from app.schemas.account_order import AccountOrderResponse
from app.services import account_orders, auth
from app.services.catalog_seed import seed_catalog
from app.services.order_cancellation import cancel_reserved_order

pytestmark = pytest.mark.postgres


@pytest.fixture(scope="module")
def password_hash() -> str:
    return hash_password("test-password-123")


@pytest.fixture
def account(migrated_database: Database, password_hash: str) -> Account:
    return create_account(migrated_database, password_hash)


@pytest.fixture
def skus(migrated_database: Database) -> list[Sku]:
    with migrated_database.sessions() as session:
        seed_catalog(session, product_count=3)
        session.execute(update(Inventory).values(on_hand=100, reserved=0))
        session.commit()
        return list(session.scalars(select(Sku).order_by(Sku.id)))[1:]


def cancel(database: Database, account: Account, order_id: int) -> AccountOrderResponse | ApiError:
    with database.sessions() as session:
        session.execute(text("SET LOCAL lock_timeout = '5s'"))
        try:
            return account_orders.cancel_account_order(session, account.token, order_id)
        except ApiError as error:
            return error


def test_two_device_cancellations_release_one_reserve_and_record_one_event(
    migrated_database: Database,
    account: Account,
    skus: list[Sku],
) -> None:
    order = saved_order(migrated_database, account.user.id, skus)
    saved_order(migrated_database, account.user.id, skus)
    start = Barrier(2)

    def synchronize(*args: object) -> None:
        statement = str(args[2])
        if "FROM users" in statement and "FOR UPDATE" in statement:
            start.wait(timeout=10)

    event.listen(migrated_database.engine, "before_cursor_execute", synchronize)
    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(
                pool.map(lambda _: cancel(migrated_database, account, order.id), range(2))
            )
    finally:
        event.remove(migrated_database.engine, "before_cursor_execute", synchronize)
    assert sum(isinstance(result, AccountOrderResponse) for result in results) == 1
    errors = [result for result in results if isinstance(result, ApiError)]
    assert len(errors) == 1 and errors[0].code == "ORDER_STATE_CONFLICT"
    with migrated_database.sessions() as session:
        assert all(
            (row.on_hand, row.reserved) == (100, 2)
            for row in session.scalars(
                select(Inventory).where(Inventory.sku_id.in_([sku.id for sku in skus]))
            )
        )
        assert (
            session.scalar(
                select(func.count())
                .select_from(OrderStatusHistory)
                .where(OrderStatusHistory.order_id == order.id)
            )
            == 2
        )


def staff_cancel(session: Session, staff: Account, order_id: int) -> None:
    actor = auth.current_user(session, staff.token, lock=True)
    assert actor.role is UserRole.STAFF
    order = session.scalar(
        select(Order)
        .where(Order.id == order_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    assert order is not None
    cancel_reserved_order(session, order, actor, actor_type=OrderActorType.STAFF)
    session.flush()


@pytest.mark.parametrize("first", ["customer", "staff"])
def test_customer_and_staff_cancellation_serialize_on_the_same_order(
    migrated_database: Database,
    account: Account,
    password_hash: str,
    skus: list[Sku],
    first: str,
) -> None:
    staff = create_account(
        migrated_database, password_hash, email="staff@example.com", role=UserRole.STAFF
    )
    order = saved_order(migrated_database, account.user.id, skus, status=OrderStatus.READY)
    writer = migrated_database.sessions()
    if first == "staff":
        staff_cancel(writer, staff, order.id)
    else:
        actor = auth.current_user(writer, account.token, lock=True)
        locked = writer.scalar(select(Order).where(Order.id == order.id).with_for_update())
        assert locked is not None
        cancel_reserved_order(writer, locked, actor)
        writer.flush()
    waiting = Event()

    def observe(*args: object) -> None:
        statement = str(args[2])
        if "FROM orders" in statement and "FOR UPDATE" in statement:
            waiting.set()

    def second() -> ApiError | AccountOrderResponse | None:
        if first == "staff":
            return cancel(migrated_database, account, order.id)
        with migrated_database.sessions() as session:
            session.execute(text("SET LOCAL lock_timeout = '5s'"))
            try:
                staff_cancel(session, staff, order.id)
                session.commit()
            except ApiError as error:
                session.rollback()
                return error
        return None

    event.listen(migrated_database.engine, "before_cursor_execute", observe)
    pool = ThreadPoolExecutor(max_workers=1)
    try:
        future = pool.submit(second)
        assert waiting.wait(timeout=10) and not future.done()
        writer.commit()
        result = future.result(timeout=10)
        assert isinstance(result, ApiError) and result.code == "ORDER_STATE_CONFLICT"
    finally:
        writer.rollback()
        writer.close()
        pool.shutdown(wait=True)
        event.remove(migrated_database.engine, "before_cursor_execute", observe)
    with migrated_database.sessions() as session:
        assert all(
            (row.on_hand, row.reserved) == (100, 0)
            for row in session.scalars(
                select(Inventory).where(Inventory.sku_id.in_([sku.id for sku in skus]))
            )
        )
        history = list(
            session.scalars(
                select(OrderStatusHistory)
                .where(OrderStatusHistory.order_id == order.id)
                .order_by(OrderStatusHistory.id)
            )
        )
        assert [entry.status for entry in history] == [
            OrderStatus.NEW,
            OrderStatus.ASSEMBLING,
            OrderStatus.READY,
            OrderStatus.CANCELLED,
        ]
        assert history[-1].actor_type is (
            OrderActorType.STAFF if first == "staff" else OrderActorType.CUSTOMER
        )


def test_staff_completion_wins_against_waiting_customer_cancellation(
    migrated_database: Database,
    account: Account,
    password_hash: str,
    skus: list[Sku],
) -> None:
    staff = create_account(
        migrated_database, password_hash, email="staff@example.com", role=UserRole.STAFF
    )
    order = saved_order(migrated_database, account.user.id, skus, status=OrderStatus.READY)
    writer = migrated_database.sessions()
    actor = auth.current_user(writer, staff.token, lock=True)
    locked = writer.scalar(select(Order).where(Order.id == order.id).with_for_update())
    assert locked is not None
    # Model the BE-07 issuance transaction under its order/inventory locks.
    for stock in writer.scalars(
        select(Inventory)
        .where(Inventory.sku_id.in_([sku.id for sku in skus]))
        .order_by(Inventory.sku_id)
        .with_for_update()
    ):
        stock.on_hand -= 2
        stock.reserved -= 2
    locked.status = OrderStatus.COMPLETED
    locked.payment_status = PaymentStatus.PAID
    locked.reserved_until = None
    writer.add(
        OrderStatusHistory(
            order_id=order.id,
            from_status=OrderStatus.READY,
            status=OrderStatus.COMPLETED,
            actor_type=OrderActorType.STAFF,
            actor_user_id=actor.id,
            actor_name=actor.name,
        )
    )
    writer.flush()
    waiting = Event()

    def observe(*args: object) -> None:
        if "FROM orders" in str(args[2]) and "FOR UPDATE" in str(args[2]):
            waiting.set()

    event.listen(migrated_database.engine, "before_cursor_execute", observe)
    pool = ThreadPoolExecutor(max_workers=1)
    try:
        future = pool.submit(cancel, migrated_database, account, order.id)
        assert waiting.wait(timeout=10) and not future.done()
        writer.commit()
        result = future.result(timeout=10)
        assert isinstance(result, ApiError) and result.code == "ORDER_STATE_CONFLICT"
        assert result.details == {"current_status": "COMPLETED"}
    finally:
        writer.rollback()
        writer.close()
        pool.shutdown(wait=True)
        event.remove(migrated_database.engine, "before_cursor_execute", observe)
    with migrated_database.sessions() as session:
        assert all(
            (row.on_hand, row.reserved) == (98, 0)
            for row in session.scalars(
                select(Inventory).where(Inventory.sku_id.in_([sku.id for sku in skus]))
            )
        )
        assert (
            session.scalar(
                select(func.count())
                .select_from(OrderStatusHistory)
                .where(
                    OrderStatusHistory.order_id == order.id,
                    OrderStatusHistory.status == OrderStatus.CANCELLED,
                )
            )
            == 0
        )


@pytest.mark.parametrize("change", ["revoke", "expire", "block"])
def test_cancellation_rechecks_session_after_waiting_for_the_account_lock(
    migrated_database: Database,
    account: Account,
    skus: list[Sku],
    change: str,
) -> None:
    order = saved_order(migrated_database, account.user.id, skus)
    writer = migrated_database.sessions()
    assert auth.current_user(writer, account.token, lock=True).id == account.user.id
    waiting = Event()

    def observe(*args: object) -> None:
        if "FROM users" in str(args[2]) and "FOR UPDATE" in str(args[2]):
            waiting.set()

    event.listen(migrated_database.engine, "before_cursor_execute", observe)
    pool = ThreadPoolExecutor(max_workers=1)
    try:
        future = pool.submit(cancel, migrated_database, account, order.id)
        assert waiting.wait(timeout=10) and not future.done()
        if change == "revoke":
            writer.execute(delete(UserSession).where(UserSession.user_id == account.user.id))
        elif change == "expire":
            writer.execute(
                update(UserSession)
                .where(UserSession.user_id == account.user.id)
                .values(
                    created_at=datetime.now(UTC) - timedelta(days=2),
                    expires_at=datetime.now(UTC) - timedelta(days=1),
                )
            )
        else:
            writer.execute(update(User).where(User.id == account.user.id).values(is_blocked=True))
        writer.commit()
        result = future.result(timeout=10)
        assert isinstance(result, ApiError)
        assert (
            result.code
            == {"revoke": "AUTH_REQUIRED", "expire": "SESSION_EXPIRED", "block": "ACCOUNT_BLOCKED"}[
                change
            ]
        )
    finally:
        writer.rollback()
        writer.close()
        pool.shutdown(wait=True)
        event.remove(migrated_database.engine, "before_cursor_execute", observe)
    with migrated_database.sessions() as session:
        current = session.get(Order, order.id)
        assert current is not None and current.status is OrderStatus.NEW
        assert (
            session.scalar(
                select(func.count())
                .select_from(OrderStatusHistory)
                .where(OrderStatusHistory.order_id == order.id)
            )
            == 1
        )
        assert all(
            row.reserved == 2
            for row in session.scalars(
                select(Inventory).where(Inventory.sku_id.in_([sku.id for sku in skus]))
            )
        )


def test_deadline_is_checked_after_waiting_for_inventory_not_at_request_start(
    migrated_database: Database,
    account: Account,
    skus: list[Sku],
) -> None:
    order = saved_order(migrated_database, account.user.id, skus)
    with migrated_database.sessions.begin() as session:
        session.execute(
            update(Order)
            .where(Order.id == order.id)
            .values(reserved_until=datetime.now(UTC) + timedelta(milliseconds=250))
        )
    writer = migrated_database.sessions()
    writer.scalar(select(Inventory).where(Inventory.sku_id == skus[0].id).with_for_update())
    waiting = Event()

    def observe(*args: object) -> None:
        if "FROM inventory" in str(args[2]) and "FOR UPDATE" in str(args[2]):
            waiting.set()

    event.listen(migrated_database.engine, "before_cursor_execute", observe)
    pool = ThreadPoolExecutor(max_workers=1)
    try:
        future = pool.submit(cancel, migrated_database, account, order.id)
        assert waiting.wait(timeout=10) and not future.done()
        writer.execute(select(func.pg_sleep(0.35)))
        writer.commit()
        result = future.result(timeout=10)
        assert isinstance(result, ApiError) and result.code == "ORDER_STATE_CONFLICT"
    finally:
        writer.rollback()
        writer.close()
        pool.shutdown(wait=True)
        event.remove(migrated_database.engine, "before_cursor_execute", observe)
    with migrated_database.sessions() as session:
        current = session.get(Order, order.id)
        assert current is not None and current.status is OrderStatus.EXPIRED
        assert all(
            row.reserved == 0
            for row in session.scalars(
                select(Inventory).where(Inventory.sku_id.in_([sku.id for sku in skus]))
            )
        )
