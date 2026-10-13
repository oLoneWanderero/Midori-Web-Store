"""Real PostgreSQL races over category dependencies, roles and session revocation."""

from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier, Event

import pytest
from admin_helpers import input_category
from catalog_test_helpers import CatalogContext
from order_helpers import Account, create_account
from sqlalchemy import delete, event, func, select

from app.core.errors import ApiError
from app.models import Category, Product, User, UserRole, UserSession
from app.schemas.admin import CategoryInput
from app.schemas.staff_catalog import StaffProductInput
from app.services import admin_categories, admin_users, auth, staff_products

pytestmark = pytest.mark.postgres


def other_admin(ctx: CatalogContext) -> Account:
    return create_account(
        ctx.database,
        ctx.actor.user.password_hash,
        email="other-admin@example.com",
        role=UserRole.ADMIN,
    )


def compete(
    ctx: CatalogContext,
    first: Callable[[], object],
    second: Callable[[], object],
    match: Callable[[str], bool],
) -> list[object]:
    barrier = Barrier(2)

    def synchronize(*args: object) -> None:
        if match(str(args[2])):
            barrier.wait(timeout=10)

    def run(operation: Callable[[], object]) -> object:
        try:
            return operation()
        except ApiError as error:
            return error

    event.listen(ctx.database.engine, "before_cursor_execute", synchronize)
    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            one, two = pool.submit(run, first), pool.submit(run, second)
            return [one.result(timeout=20), two.result(timeout=20)]
    finally:
        event.remove(ctx.database.engine, "before_cursor_execute", synchronize)


@pytest.mark.parametrize("command", ["role", "block"])
def test_opposing_admin_changes_preserve_one_active_admin(
    admin_catalog: CatalogContext, command: str
) -> None:
    ctx = admin_catalog
    other = other_admin(ctx)

    def change(actor: Account, target: Account) -> object:
        with ctx.database.sessions() as session:
            if command == "role":
                return admin_users.change_role(
                    session, actor.token, target.user.id, UserRole.CUSTOMER
                )
            return admin_users.change_blocking(session, actor.token, target.user.id, blocked=True)

    results = compete(
        ctx,
        lambda: change(ctx.actor, other),
        lambda: change(other, ctx.actor),
        lambda sql: "pg_advisory_xact_lock(91703, 2)" in sql,
    )
    errors = [result for result in results if isinstance(result, ApiError)]
    assert len(errors) == 1 and errors[0].status_code == (403 if command == "role" else 401)
    with ctx.database.sessions() as session:
        assert (
            session.scalar(
                select(func.count())
                .select_from(User)
                .where(User.role == UserRole.ADMIN, User.is_blocked.is_(False))
            )
            == 1
        )
        if command == "block":
            blocked = session.scalar(select(User.id).where(User.is_blocked.is_(True)))
            assert (
                session.scalar(
                    select(func.count())
                    .select_from(UserSession)
                    .where(UserSession.user_id == blocked)
                )
                == 0
            )


def test_opposing_category_moves_return_a_stable_cycle_conflict(
    admin_catalog: CatalogContext,
) -> None:
    ctx = admin_catalog
    other = other_admin(ctx)
    with ctx.database.sessions.begin() as session:
        root = Category(name="Другая", slug="other")
        session.add(root)

    def move(token: str, category_id: int, parent_id: int, slug: str) -> object:
        with ctx.database.sessions() as session:
            return admin_categories.save_category(
                session,
                token,
                CategoryInput.model_validate(input_category(slug, parent_id)),
                category_id,
            )

    results = compete(
        ctx,
        lambda: move(ctx.actor.token, ctx.category.id, root.id, "care"),
        lambda: move(other.token, root.id, ctx.category.id, "other"),
        lambda sql: "pg_advisory_xact_lock(91703, 1)" in sql,
    )
    errors = [result for result in results if isinstance(result, ApiError)]
    assert len(errors) == 1 and errors[0].code == "CATEGORY_CYCLE"
    with ctx.database.sessions() as session:
        parents = list(session.scalars(select(Category.parent_id)))
        assert parents.count(None) == 1


@pytest.mark.parametrize("operation", ["product", "child", "restore"])
def test_category_archive_cannot_race_past_a_new_dependency(
    admin_catalog: CatalogContext, operation: str
) -> None:
    ctx = admin_catalog
    other = other_admin(ctx)
    child_id: int | None = None
    if operation == "restore":
        with ctx.database.sessions.begin() as session:
            child = Category(
                name="Дочерняя", slug="child", parent_id=ctx.category.id, is_active=False
            )
            session.add(child)
        child_id = child.id

    def dependency() -> object:
        with ctx.database.sessions() as session:
            if operation == "product":
                return staff_products.save_product(
                    session, other.token, StaffProductInput.model_validate(ctx.input())
                )
            if operation == "restore":
                assert child_id is not None
                return admin_categories.change_category_state(
                    session, other.token, child_id, restore=True
                )
            return admin_categories.save_category(
                session,
                other.token,
                CategoryInput.model_validate(input_category("child", ctx.category.id)),
            )

    def archive() -> object:
        with ctx.database.sessions() as session:
            return admin_categories.change_category_state(
                session, ctx.actor.token, ctx.category.id, restore=False
            )

    match = (
        (lambda sql: "FROM categories" in sql and ("FOR SHARE" in sql or "FOR UPDATE" in sql))
        if operation == "product"
        else (lambda sql: "pg_advisory_xact_lock(91703, 1)" in sql)
    )
    results = compete(ctx, dependency, archive, match)
    errors = [result for result in results if isinstance(result, ApiError)]
    assert len(errors) == 1 and errors[0].status_code == 409
    with ctx.database.sessions() as session:
        active = session.scalar(select(Category.is_active).where(Category.id == ctx.category.id))
        if not active:
            assert session.scalar(select(func.count()).select_from(Product)) == 0
            assert (
                session.scalar(
                    select(func.count())
                    .select_from(Category)
                    .where(Category.parent_id == ctx.category.id, Category.is_active.is_(True))
                )
                == 0
            )


@pytest.mark.parametrize("kind", ["category", "user"])
@pytest.mark.parametrize("change", ["role", "block", "logout"])
def test_administrator_access_is_rechecked_after_waiting(
    admin_catalog: CatalogContext, kind: str, change: str
) -> None:
    ctx = admin_catalog
    other = other_admin(ctx)
    waiting = Event()

    def observe(*args: object) -> None:
        if "FROM users" in str(args[2]) and "FOR UPDATE" in str(args[2]):
            waiting.set()

    def request() -> ApiError:
        with ctx.database.sessions() as session:
            try:
                if kind == "category":
                    admin_categories.save_category(
                        session, ctx.actor.token, CategoryInput.model_validate(input_category())
                    )
                else:
                    admin_users.change_role(session, ctx.actor.token, other.user.id, UserRole.STAFF)
            except ApiError as error:
                return error
        raise AssertionError("A stale administrator must not perform a mutation")

    with ctx.database.sessions() as holder:
        actor = holder.scalar(select(User).where(User.id == ctx.actor.user.id).with_for_update())
        assert actor is not None
        event.listen(ctx.database.engine, "before_cursor_execute", observe)
        try:
            with ThreadPoolExecutor(max_workers=1) as pool:
                pending = pool.submit(request)
                assert waiting.wait(timeout=10)
                if change == "role":
                    actor.role = UserRole.CUSTOMER
                elif change == "block":
                    actor.is_blocked = True
                if change != "role":
                    holder.execute(delete(UserSession).where(UserSession.user_id == actor.id))
                holder.commit()
                error = pending.result(timeout=15)
        finally:
            event.remove(ctx.database.engine, "before_cursor_execute", observe)
    assert error.code == ("FORBIDDEN" if change == "role" else "AUTH_REQUIRED")
    with ctx.database.sessions() as session:
        assert session.scalar(select(func.count()).select_from(Category)) == 1
        assert session.scalar(select(User.role).where(User.id == other.user.id)) is UserRole.ADMIN


def test_login_and_admin_block_leave_no_live_session(admin_catalog: CatalogContext) -> None:
    ctx = admin_catalog
    target = create_account(ctx.database, ctx.actor.user.password_hash, email="target@example.com")

    def login() -> object:
        with ctx.database.sessions() as session:
            return auth.login(
                session,
                email=target.user.email,
                password="test-password-123",
                expire_hours=24,
                previous_token=None,
            )

    def block() -> object:
        with ctx.database.sessions() as session:
            return admin_users.change_blocking(
                session, ctx.actor.token, target.user.id, blocked=True
            )

    barrier = Barrier(2)

    def observe(*args: object) -> None:
        sql, params = str(args[2]), args[3]
        if (
            "FROM users" in sql
            and "FOR UPDATE" in sql
            and isinstance(params, dict)
            and target.user.id in params.values()
        ):
            barrier.wait(timeout=10)

    def run(operation: Callable[[], object]) -> object:
        try:
            return operation()
        except ApiError as error:
            return error

    event.listen(ctx.database.engine, "before_cursor_execute", observe)
    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            first, second = pool.submit(run, login), pool.submit(run, block)
            results = [first.result(timeout=20), second.result(timeout=20)]
    finally:
        event.remove(ctx.database.engine, "before_cursor_execute", observe)
    assert not isinstance(results[1], ApiError)
    if isinstance(results[0], ApiError):
        assert results[0].code == "ACCOUNT_BLOCKED"
    with ctx.database.sessions() as session:
        assert session.scalar(select(User.is_blocked).where(User.id == target.user.id)) is True
        assert (
            session.scalar(
                select(func.count())
                .select_from(UserSession)
                .where(UserSession.user_id == target.user.id)
            )
            == 0
        )
