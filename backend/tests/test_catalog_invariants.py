"""Catalog rules hold for direct SQL and competing PostgreSQL transactions."""

from concurrent.futures import ThreadPoolExecutor
from threading import Barrier, Event

import pytest
from psycopg import Error
from sqlalchemy import insert, select, text, update
from sqlalchemy.exc import DBAPIError, IntegrityError

from app.db.session import Database
from app.models import Brand, Category, Inventory, Product, ProductImage, Sku
from app.schemas.catalog import ProductCreate, SkuCreate
from app.services.catalog import create_product

pytestmark = pytest.mark.postgres


def sqlstate(error: DBAPIError) -> str | None:
    assert isinstance(error.orig, Error)
    return error.orig.sqlstate


@pytest.fixture
def category_tree(migrated_database: Database) -> tuple[int, int, int]:
    with migrated_database.sessions.begin() as session:
        root = Category(slug="root", name="Корень")
        child = Category(slug="child", name="Дочерняя", parent=root)
        leaf = Category(slug="leaf", name="Лист", parent=child)
        session.add_all([root, child, leaf])
        session.flush()
        return root.id, child.id, leaf.id


@pytest.fixture
def catalog_products(migrated_database: Database) -> tuple[Product, Product]:
    with migrated_database.sessions.begin() as session:
        category = Category(slug="care", name="Уход")
        brand = Brand(slug="midori", name="Мидори")
        session.add_all([category, brand])
    products = []
    for number in (1, 2):
        with migrated_database.sessions() as session:
            products.append(
                create_product(
                    session,
                    ProductCreate(
                        name=f"Товар {number}",
                        slug=f"product-{number}",
                        category_id=category.id,
                        brand_id=brand.id,
                        country_of_origin="JP",
                        sku=SkuCreate(
                            sku=f"MID-{number}",
                            barcode=f"100{number}",
                            price="150.00",
                            net_quantity="1",
                            net_unit="PCS",
                        ),
                    ),
                )
            )
    return products[0], products[1]


@pytest.mark.parametrize("descendant", [1, 2])
@pytest.mark.parametrize("is_active", [True, False])
def test_category_cannot_move_below_its_descendant(
    migrated_database: Database,
    category_tree: tuple[int, int, int],
    descendant: int,
    is_active: bool,
) -> None:
    root_id, child_id, leaf_id = category_tree
    with migrated_database.engine.begin() as connection:
        connection.execute(update(Category).values(is_active=is_active))
    with pytest.raises(IntegrityError) as caught, migrated_database.engine.begin() as connection:
        connection.execute(
            update(Category)
            .where(Category.id == root_id)
            .values(parent_id=category_tree[descendant])
        )
    assert sqlstate(caught.value) == "23514"
    assert isinstance(caught.value.orig, Error)
    assert caught.value.orig.diag.constraint_name == "ck_categories_acyclic"
    with migrated_database.engine.connect() as connection:
        assert connection.execute(
            select(Category.id, Category.parent_id).order_by(Category.id)
        ).all() == [(root_id, None), (child_id, root_id), (leaf_id, child_id)]


def test_category_can_move_to_another_branch_and_become_a_root(
    migrated_database: Database, category_tree: tuple[int, int, int]
) -> None:
    root_id, child_id, leaf_id = category_tree
    with migrated_database.engine.begin() as connection:
        connection.execute(update(Category).where(Category.id == leaf_id).values(parent_id=root_id))
        connection.execute(
            update(Category).where(Category.id == child_id).values(parent_id=leaf_id)
        )
        connection.execute(update(Category).where(Category.id == leaf_id).values(parent_id=None))
    with migrated_database.engine.connect() as connection:
        assert connection.execute(
            select(Category.id, Category.parent_id).order_by(Category.id)
        ).all() == [(root_id, None), (child_id, leaf_id), (leaf_id, None)]


@pytest.mark.parametrize("operation", ["insert", "update"])
def test_multirow_statement_cannot_create_a_cycle(
    migrated_database: Database, operation: str
) -> None:
    if operation == "update":
        with migrated_database.engine.begin() as connection:
            connection.execute(
                text(
                    "INSERT INTO categories (id, slug, name) "
                    "VALUES (100, 'one', 'One'), (101, 'two', 'Two')"
                )
            )
    statement = (
        "INSERT INTO categories (id, slug, name, parent_id) "
        "VALUES (100, 'one', 'One', 101), (101, 'two', 'Two', 100)"
        if operation == "insert"
        else "UPDATE categories SET parent_id = CASE id WHEN 100 THEN 101 ELSE 100 END"
    )
    with pytest.raises(IntegrityError) as caught, migrated_database.engine.begin() as connection:
        connection.execute(text(statement))
    assert sqlstate(caught.value) == "23514"
    with migrated_database.engine.connect() as connection:
        assert connection.execute(select(Category.parent_id)).scalars().all() == (
            [] if operation == "insert" else [None, None]
        )


def test_category_depth_has_no_fixed_limit_and_self_parent_is_rejected(
    migrated_database: Database,
) -> None:
    with migrated_database.engine.begin() as connection:
        for number in range(1, 65):
            connection.execute(
                insert(Category).values(
                    id=number,
                    slug=f"level-{number}",
                    name=f"Level {number}",
                    parent_id=number - 1 if number > 1 else None,
                )
            )
    with pytest.raises(IntegrityError) as caught, migrated_database.engine.begin() as connection:
        connection.execute(update(Category).where(Category.id == 1).values(parent_id=64))
    assert sqlstate(caught.value) == "23514"
    with pytest.raises(IntegrityError) as caught, migrated_database.engine.begin() as connection:
        connection.execute(update(Category).where(Category.id == 64).values(parent_id=64))
    assert sqlstate(caught.value) == "23514"


@pytest.mark.parametrize("isolation", ["READ COMMITTED", "REPEATABLE READ"])
def test_competing_moves_cannot_commit_a_category_cycle(
    migrated_database: Database, category_tree: tuple[int, int, int], isolation: str
) -> None:
    root_id, child_id, _ = category_tree
    with migrated_database.engine.begin() as connection:
        connection.execute(update(Category).where(Category.id == child_id).values(parent_id=None))
    barrier = Barrier(2)

    def move(category_id: int, parent_id: int) -> str:
        try:
            with (
                migrated_database.engine.connect().execution_options(
                    isolation_level=isolation
                ) as connection,
                connection.begin(),
            ):
                connection.execute(text("SET LOCAL lock_timeout = '5s'"))
                # Keep FK key-share checks compatible; the tree trigger must detect the race.
                connection.execute(
                    text("SELECT id FROM categories WHERE id = :id FOR NO KEY UPDATE"),
                    {"id": category_id},
                )
                barrier.wait(timeout=5)
                connection.execute(
                    update(Category).where(Category.id == category_id).values(parent_id=parent_id)
                )
            return "committed"
        except DBAPIError as error:
            state = sqlstate(error)
            assert state in {"23514", "40001", "40P01"}
            return str(state)

    with ThreadPoolExecutor(max_workers=2) as executor:
        first = executor.submit(move, root_id, child_id)
        second = executor.submit(move, child_id, root_id)
        results = [first.result(timeout=10), second.result(timeout=10)]
    assert results.count("committed") == 1
    with migrated_database.engine.connect() as connection:
        parents = dict(connection.execute(select(Category.id, Category.parent_id)).all())
    assert parents[root_id] is None or parents[child_id] is None


@pytest.mark.parametrize("isolation", ["READ COMMITTED", "REPEATABLE READ"])
def test_category_move_checks_ancestry_changed_after_its_snapshot(
    migrated_database: Database, category_tree: tuple[int, int, int], isolation: str
) -> None:
    root_id, child_id, leaf_id = category_tree
    with migrated_database.engine.begin() as connection:
        connection.execute(update(Category).values(parent_id=None))
    snapshot_taken = Event()
    continue_move = Event()

    def move_with_old_snapshot() -> str:
        try:
            with (
                migrated_database.engine.connect().execution_options(
                    isolation_level=isolation
                ) as connection,
                connection.begin(),
            ):
                connection.execute(text("SET LOCAL lock_timeout = '5s'"))
                connection.execute(select(Category.id)).all()
                snapshot_taken.set()
                assert continue_move.wait(timeout=5)
                connection.execute(
                    update(Category).where(Category.id == leaf_id).values(parent_id=child_id)
                )
            return "committed"
        except DBAPIError as error:
            state = sqlstate(error)
            assert state in {"23514", "40001"}
            return str(state)

    with ThreadPoolExecutor(max_workers=1) as executor:
        moving = executor.submit(move_with_old_snapshot)
        try:
            assert snapshot_taken.wait(timeout=5)
            with migrated_database.engine.begin() as connection:
                connection.execute(
                    update(Category).where(Category.id == child_id).values(parent_id=root_id)
                )
                connection.execute(
                    update(Category).where(Category.id == root_id).values(parent_id=leaf_id)
                )
            continue_move.set()
            assert moving.result(timeout=10) == (
                "23514" if isolation == "READ COMMITTED" else "40001"
            )
        finally:
            continue_move.set()
    with migrated_database.engine.connect() as connection:
        assert connection.scalar(select(Category.parent_id).where(Category.id == leaf_id)) is None


@pytest.mark.parametrize(
    "field", ["category_slug", "brand_slug", "product_slug", "sku", "barcode", "product_id"]
)
def test_catalog_unique_keys_cannot_be_duplicated_by_direct_sql(
    migrated_database: Database, catalog_products: tuple[Product, Product], field: str
) -> None:
    first, second = catalog_products
    statements = {
        "category_slug": insert(Category).values(slug="care", name="Другой уход"),
        "brand_slug": insert(Brand).values(slug="midori", name="Другой бренд"),
        "product_slug": update(Product).where(Product.id == second.id).values(slug=first.slug),
        "sku": update(Sku).where(Sku.id == second.sku.id).values(sku=first.sku.sku),
        "barcode": update(Sku).where(Sku.id == second.sku.id).values(barcode=first.sku.barcode),
        "product_id": update(Sku).where(Sku.id == second.sku.id).values(product_id=first.id),
    }
    with pytest.raises(IntegrityError) as caught, migrated_database.engine.begin() as connection:
        connection.execute(statements[field])
    assert sqlstate(caught.value) == "23505"


@pytest.mark.parametrize("operation", ["insert", "update"])
def test_second_primary_image_is_rejected(
    migrated_database: Database, catalog_products: tuple[Product, Product], operation: str
) -> None:
    product, _ = catalog_products
    with migrated_database.engine.begin() as connection:
        connection.execute(
            insert(ProductImage).values(product_id=product.id, url="/one.webp", is_primary=True)
        )
        secondary_id = connection.scalar(
            insert(ProductImage)
            .values(product_id=product.id, url="/two.webp")
            .returning(ProductImage.id)
        )
    statement = (
        insert(ProductImage).values(product_id=product.id, url="/three.webp", is_primary=True)
        if operation == "insert"
        else update(ProductImage).where(ProductImage.id == secondary_id).values(is_primary=True)
    )
    with pytest.raises(IntegrityError) as caught, migrated_database.engine.begin() as connection:
        connection.execute(statement)
    assert sqlstate(caught.value) == "23505"
    assert isinstance(caught.value.orig, Error)
    assert caught.value.orig.diag.constraint_name == "uq_product_images_primary_per_product"


def test_primary_image_is_optional_unique_per_card_and_can_be_replaced(
    migrated_database: Database, catalog_products: tuple[Product, Product]
) -> None:
    first, second = catalog_products
    with migrated_database.engine.begin() as connection:
        for product in catalog_products:
            connection.execute(
                insert(ProductImage).values(product_id=product.id, url="/secondary.webp")
            )
            connection.execute(
                insert(ProductImage).values(product_id=product.id, url="/another.webp")
            )
        connection.execute(
            insert(ProductImage).values(product_id=first.id, url="/first.webp", is_primary=True)
        )
        connection.execute(
            insert(ProductImage).values(product_id=second.id, url="/second.webp", is_primary=True)
        )
        connection.execute(
            update(ProductImage).where(ProductImage.product_id == first.id).values(is_primary=False)
        )
        connection.execute(
            update(ProductImage)
            .where(ProductImage.product_id == first.id, ProductImage.url == "/another.webp")
            .values(is_primary=True)
        )
    with migrated_database.engine.connect() as connection:
        assert connection.execute(
            select(ProductImage.product_id, ProductImage.url)
            .where(ProductImage.is_primary)
            .order_by(ProductImage.product_id)
        ).all() == [(first.id, "/another.webp"), (second.id, "/second.webp")]


def test_competing_primary_images_leave_only_one_primary(
    migrated_database: Database, catalog_products: tuple[Product, Product]
) -> None:
    product, _ = catalog_products
    barrier = Barrier(2)

    def add_primary(number: int) -> str:
        barrier.wait(timeout=5)
        try:
            with migrated_database.engine.begin() as connection:
                connection.execute(
                    insert(ProductImage).values(
                        product_id=product.id, url=f"/{number}.webp", is_primary=True
                    )
                )
            return "committed"
        except IntegrityError as error:
            assert sqlstate(error) == "23505"
            return "conflict"

    with ThreadPoolExecutor(max_workers=2) as executor:
        results = list(executor.map(add_primary, (1, 2)))
    assert sorted(results) == ["committed", "conflict"]
    with migrated_database.engine.connect() as connection:
        assert (
            len(connection.execute(select(ProductImage.id).where(ProductImage.is_primary)).all())
            == 1
        )


def test_competing_stock_reserves_cannot_exceed_on_hand(
    migrated_database: Database, catalog_products: tuple[Product, Product]
) -> None:
    product, _ = catalog_products
    with migrated_database.engine.begin() as connection:
        connection.execute(
            update(Inventory).where(Inventory.sku_id == product.sku.id).values(on_hand=1)
        )
    barrier = Barrier(2)

    def reserve() -> str:
        barrier.wait(timeout=5)
        try:
            with migrated_database.engine.begin() as connection:
                connection.execute(
                    update(Inventory)
                    .where(Inventory.sku_id == product.sku.id)
                    .values(reserved=Inventory.reserved + 1)
                )
            return "committed"
        except IntegrityError as error:
            assert sqlstate(error) == "23514"
            return "conflict"

    with ThreadPoolExecutor(max_workers=2) as executor:
        first = executor.submit(reserve)
        second = executor.submit(reserve)
        assert sorted([first.result(timeout=10), second.result(timeout=10)]) == [
            "committed",
            "conflict",
        ]
    with migrated_database.sessions() as session:
        stock = session.get(Inventory, product.sku.id)
        assert stock is not None
        assert stock.reserved == stock.on_hand == 1
        assert stock.available == 0
