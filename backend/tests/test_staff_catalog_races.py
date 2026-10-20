"""Independent PostgreSQL transactions competing over catalog and warehouse locks."""

from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier, Event

import pytest
from catalog_test_helpers import CatalogContext, image_bytes
from order_helpers import create_account, saved_order
from sqlalchemy import event, func, select, update

from app.core.errors import ApiError
from app.models import (
    Brand,
    Inventory,
    OrderStatus,
    Product,
    ProductImage,
    ProductStatus,
    Sku,
    StockMovement,
    StockMovementType,
    User,
    UserRole,
)
from app.schemas.staff_catalog import StaffProductInput, StaffProductResponse
from app.schemas.staff_inventory import StaffInventoryResponse
from app.schemas.staff_order import StaffOrderCommand, StaffOrderResponse
from app.services import (
    cart,
    product_drafts,
    product_images,
    staff_brands,
    staff_inventory,
    staff_orders,
    staff_product_deletion,
    staff_products,
)

pytestmark = pytest.mark.postgres


def compete(
    ctx: CatalogContext, first: Callable[[], object], second: Callable[[], object], lock_table: str
) -> list[object]:
    barrier = Barrier(2)

    def synchronize(*args: object) -> None:
        statement = str(args[2])
        if f"FROM {lock_table}" in statement and (
            "FOR UPDATE" in statement or "FOR SHARE" in statement
        ):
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


def other_actor(ctx: CatalogContext) -> str:
    return create_account(
        ctx.database, ctx.actor.user.password_hash, email="other@example.com", role=UserRole.STAFF
    ).token


def test_parallel_creation_retries_a_shared_generated_article(
    staff_catalog: CatalogContext, monkeypatch: pytest.MonkeyPatch
) -> None:
    ctx = staff_catalog
    token = other_actor(ctx)
    codes = iter(["MID-111111", "MID-111111", "MID-222222"])
    monkeypatch.setattr(product_drafts, "generate_article", lambda: next(codes))

    def create(actor: str) -> StaffProductResponse:
        with ctx.database.sessions() as session:
            return staff_products.save_product(
                session, actor, StaffProductInput.model_validate(ctx.input())
            )

    results = compete(ctx, lambda: create(ctx.actor.token), lambda: create(token), "brands")
    products = [result for result in results if isinstance(result, StaffProductResponse)]
    assert len(products) == 2 and products[0].id != products[1].id
    assert {product.sku.sku for product in products} == {"MID-111111", "MID-222222"}
    assert [len(records) for records in ctx.state()[:3]] == [2, 2, 2]


def test_brand_archive_and_new_product_cannot_both_commit(staff_catalog: CatalogContext) -> None:
    ctx = staff_catalog
    token = other_actor(ctx)

    def create() -> object:
        with ctx.database.sessions() as session:
            return staff_products.save_product(
                session, ctx.actor.token, StaffProductInput.model_validate(ctx.input())
            )

    def archive() -> object:
        with ctx.database.sessions() as session:
            return staff_brands.change_brand_state(session, token, ctx.brand.id, restore=False)

    results = compete(ctx, create, archive, "brands")
    errors = [result for result in results if isinstance(result, ApiError)]
    assert len(errors) == 1 and errors[0].status_code == 409
    with ctx.database.sessions() as session:
        active = session.scalar(select(Brand.is_active).where(Brand.id == ctx.brand.id))
        count = session.scalar(select(func.count()).select_from(Product))
        assert (active, count) in {(True, 1), (False, 0)}


def test_brand_archive_and_product_restore_cannot_both_commit(
    staff_catalog: CatalogContext,
) -> None:
    ctx = staff_catalog
    product = ctx.create()
    token = other_actor(ctx)
    assert (
        ctx.client.post(
            f"/api/v1/staff/products/{product['id']}/archive", headers=ctx.headers
        ).status_code
        == 200
    )

    def restore() -> object:
        with ctx.database.sessions() as session:
            return staff_products.restore_product(session, ctx.actor.token, product["id"])

    def archive() -> object:
        with ctx.database.sessions() as session:
            return staff_brands.change_brand_state(session, token, ctx.brand.id, restore=False)

    results = compete(ctx, restore, archive, "brands")
    assert len([result for result in results if isinstance(result, ApiError)]) == 1
    with ctx.database.sessions() as session:
        active = session.scalar(select(Brand.is_active).where(Brand.id == ctx.brand.id))
        status = session.scalar(select(Product.status).where(Product.id == product["id"]))
        assert (active, status) in {(True, ProductStatus.DRAFT), (False, ProductStatus.ARCHIVED)}


def test_deletion_and_stock_receipt_cannot_lose_stock_history(
    staff_catalog: CatalogContext,
) -> None:
    ctx = staff_catalog
    product = ctx.create()
    token = other_actor(ctx)

    def remove() -> object:
        with ctx.database.sessions() as session:
            staff_product_deletion.delete_product(
                session, ctx.actor.token, product["id"], ctx.settings
            )
        return None

    def receive() -> object:
        with ctx.database.sessions() as session:
            return staff_inventory.change_stock(
                session, token, product["sku"]["id"], StockMovementType.RECEIPT, 3, "Поставка"
            )

    results = compete(ctx, remove, receive, "products")
    assert len([result for result in results if isinstance(result, ApiError)]) == 1
    with ctx.database.sessions() as session:
        exists = session.get(Product, product["id"])
        movement_count = session.scalar(select(func.count()).select_from(StockMovement))
        inventory = session.get(Inventory, product["sku"]["id"])
        if exists is None:
            assert inventory is None and movement_count == 0
        else:
            assert inventory is not None and inventory.on_hand == 3 and movement_count == 1


def test_archiving_a_product_serializes_with_cart_validation(staff_catalog: CatalogContext) -> None:
    ctx = staff_catalog
    product = ctx.create()
    ctx.upload(product["id"])
    with ctx.database.sessions.begin() as session:
        session.execute(update(Inventory).values(on_hand=10))
    assert (
        ctx.client.post(
            f"/api/v1/staff/products/{product['id']}/publish", headers=ctx.headers
        ).status_code
        == 200
    )
    owner = cart.CartOwner(guest_token_hash="a" * 64)

    def add() -> object:
        with ctx.database.sessions() as session:
            return cart.add_item(session, owner, product["sku"]["id"], 1)

    def archive() -> object:
        with ctx.database.sessions() as session:
            return staff_products.change_product_state(
                session, ctx.actor.token, product["id"], publish=False
            )

    results = compete(ctx, add, archive, "products")
    assert isinstance(results[1], StaffProductResponse)
    with ctx.database.sessions() as session:
        assert session.scalar(select(Product.status)) is ProductStatus.ARCHIVED
        current = cart.read_cart(session, owner)
        assert not current.items or current.items[0].available is False
        assert session.scalar(select(Inventory.reserved)) == 0


def test_issuance_and_manual_write_off_preserve_reserved_stock(
    staff_catalog: CatalogContext,
) -> None:
    ctx = staff_catalog
    token = other_actor(ctx)
    product = ctx.create()
    with ctx.database.sessions.begin() as session:
        session.execute(update(Inventory).values(on_hand=3))
        sku = session.get(Sku, product["sku"]["id"])
        assert sku is not None
    order = saved_order(ctx.database, None, [sku], status=OrderStatus.READY)

    def issue() -> object:
        with ctx.database.sessions() as session:
            return staff_orders.command_order(
                session, ctx.actor.token, order.id, StaffOrderCommand.COMPLETE, ctx.settings
            )

    def write_off() -> object:
        with ctx.database.sessions() as session:
            return staff_inventory.change_stock(
                session, token, sku.id, StockMovementType.WRITE_OFF, 1, "Повреждение"
            )

    results = compete(ctx, issue, write_off, "inventory")
    assert isinstance(results[0], StaffOrderResponse) and isinstance(
        results[1], StaffInventoryResponse
    )
    with ctx.database.sessions() as session:
        inventory = session.get(Inventory, sku.id)
        assert inventory is not None and inventory.on_hand == inventory.reserved == 0
        assert sorted(session.scalars(select(StockMovement.quantity))) == [-2, -1]


def test_two_write_offs_cannot_consume_the_same_available_stock(
    staff_catalog: CatalogContext,
) -> None:
    ctx = staff_catalog
    token = other_actor(ctx)
    product = ctx.create()
    sku_id = product["sku"]["id"]
    with ctx.database.sessions.begin() as session:
        session.execute(update(Inventory).values(on_hand=3, reserved=2))

    def write_off(actor: str) -> object:
        with ctx.database.sessions() as session:
            return staff_inventory.change_stock(
                session, actor, sku_id, StockMovementType.WRITE_OFF, 1, "Списание"
            )

    results = compete(
        ctx, lambda: write_off(ctx.actor.token), lambda: write_off(token), "inventory"
    )
    assert sum(isinstance(result, StaffInventoryResponse) for result in results) == 1
    assert (
        sum(
            isinstance(result, ApiError) and result.code == "INSUFFICIENT_AVAILABLE_STOCK"
            for result in results
        )
        == 1
    )
    with ctx.database.sessions() as session:
        inventory = session.get(Inventory, sku_id)
        assert inventory is not None and inventory.on_hand == inventory.reserved == 2
        assert session.scalar(select(func.count()).select_from(StockMovement)) == 1


def test_parallel_uploads_cannot_exceed_total_or_create_two_primary_images(
    staff_catalog: CatalogContext,
) -> None:
    ctx = staff_catalog
    token = other_actor(ctx)
    product = ctx.create()
    image = product_images.normalize_image(image_bytes(), "image/png", ctx.settings)

    def upload(actor: str) -> object:
        with ctx.database.sessions() as session:
            return product_images.upload_images(
                session, actor, product["id"], [image] * 5, ctx.settings
            )

    results = compete(ctx, lambda: upload(ctx.actor.token), lambda: upload(token), "products")
    assert sum(isinstance(result, StaffProductResponse) for result in results) == 1
    assert (
        sum(
            isinstance(result, ApiError) and result.code == "IMAGE_LIMIT_EXCEEDED"
            for result in results
        )
        == 1
    )
    with ctx.database.sessions() as session:
        assert session.scalar(select(func.count()).select_from(ProductImage)) == 5
        assert (
            session.scalar(
                select(func.count()).select_from(ProductImage).where(ProductImage.is_primary)
            )
            == 1
        )
    assert len(list(ctx.settings.upload_dir.iterdir())) == 5


@pytest.mark.parametrize("operation", ["product", "stock", "image", "brand"])
def test_role_is_rechecked_after_waiting_for_the_user_lock(
    staff_catalog: CatalogContext, operation: str
) -> None:
    ctx = staff_catalog
    product = ctx.create()
    before = ctx.state()
    reached = Event()

    def waiting(*args: object) -> None:
        if "FROM users" in str(args[2]) and "FOR UPDATE" in str(args[2]):
            reached.set()

    def mutate() -> object:
        with ctx.database.sessions() as session:
            if operation == "product":
                return staff_products.save_product(
                    session, ctx.actor.token, StaffProductInput.model_validate(ctx.input("two"))
                )
            if operation == "stock":
                return staff_inventory.change_stock(
                    session,
                    ctx.actor.token,
                    product["sku"]["id"],
                    StockMovementType.RECEIPT,
                    1,
                    "Поставка",
                )
            if operation == "image":
                return product_images.upload_images(
                    session, ctx.actor.token, product["id"], [b"normalized fixture"], ctx.settings
                )
            return staff_brands.change_brand_state(
                session, ctx.actor.token, ctx.brand.id, restore=False
            )

    with ctx.database.sessions() as changing, ThreadPoolExecutor(max_workers=1) as pool:
        changing.scalar(select(User).where(User.id == ctx.actor.user.id).with_for_update())
        event.listen(ctx.database.engine, "before_cursor_execute", waiting)
        try:
            pending = pool.submit(mutate)
            assert reached.wait(timeout=10)
            changing.execute(
                update(User).where(User.id == ctx.actor.user.id).values(role=UserRole.CUSTOMER)
            )
            changing.commit()
            with pytest.raises(ApiError) as failure:
                pending.result(timeout=15)
            assert failure.value.status_code == 403
        finally:
            changing.rollback()
            event.remove(ctx.database.engine, "before_cursor_execute", waiting)
    assert ctx.state() == before and not ctx.settings.upload_dir.exists()
