"""Current-cart ownership and item invariants are enforced by PostgreSQL."""

from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import timedelta
from threading import Barrier

import pytest
from sqlalchemy import delete, func, insert, select, update
from sqlalchemy.exc import DBAPIError, IntegrityError

from app.core.passwords import hash_password
from app.db.session import Database
from app.models import Cart, CartItem, Inventory, Sku, User
from app.services.catalog_seed import seed_catalog

pytestmark = pytest.mark.postgres
GUEST_HASH = "a" * 64


@dataclass(frozen=True)
class References:
    user_id: int
    other_user_id: int
    sku_id: int
    other_sku_id: int


@pytest.fixture(scope="module")
def password_hash() -> str:
    return hash_password("cart-test-password")


@pytest.fixture
def references(migrated_database: Database, password_hash: str) -> References:
    with migrated_database.sessions() as session:
        seed_catalog(session, product_count=2)
    with migrated_database.sessions.begin() as session:
        first = User(name="Анна", email="anna@example.com", password_hash=password_hash)
        second = User(name="Олег", email="oleg@example.com", password_hash=password_hash)
        session.add_all([first, second])
        session.flush()
        sku_ids = session.scalars(select(Sku.id).order_by(Sku.id)).all()
        return References(first.id, second.id, sku_ids[0], sku_ids[1])


def add_guest_cart(database: Database, sku_id: int | None = None) -> int:
    with database.sessions.begin() as session:
        cart = Cart(guest_token_hash=GUEST_HASH)
        if sku_id is not None:
            cart.items = [CartItem(sku_id=sku_id, quantity=2)]
        session.add(cart)
        session.flush()
        return cart.id


def test_multiple_guest_and_user_carts_roundtrip_with_live_sku_references(
    migrated_database: Database,
    references: References,
) -> None:
    with migrated_database.sessions.begin() as session:
        guest = Cart(
            guest_token_hash=GUEST_HASH,
            items=[
                CartItem(sku_id=references.sku_id, quantity=1),
                CartItem(sku_id=references.other_sku_id, quantity=99),
            ],
        )
        customer = Cart(
            user_id=references.user_id,
            items=[CartItem(sku_id=references.sku_id, quantity=3)],
        )
        session.add_all(
            [
                guest,
                customer,
                Cart(guest_token_hash="b" * 64),
                Cart(user_id=references.other_user_id),
            ]
        )
    with migrated_database.sessions() as session:
        saved = session.get(Cart, guest.id)
        assert saved is not None
        assert saved.user is None
        assert saved.guest_token_hash == GUEST_HASH
        assert saved.created_at.utcoffset() == timedelta(0)
        assert saved.updated_at == saved.created_at
        assert [item.quantity for item in saved.items] == [1, 99]
        assert saved.items[0].cart is saved
        assert saved.items[0].sku.id == references.sku_id
        assert saved.items[0].created_at.utcoffset() == timedelta(0)
        assert saved.items[0].updated_at == saved.items[0].created_at
        owner = session.get(Cart, customer.id)
        assert owner is not None and owner.user is not None
        assert owner.user.id == references.user_id
        assert owner.guest_token_hash is None
        assert session.scalar(select(func.count()).select_from(Cart)) == 4
        assert session.scalar(select(func.count()).select_from(CartItem)) == 3


@pytest.mark.parametrize("both_owners", [False, True])
def test_cart_requires_exactly_one_owner(
    both_owners: bool,
    migrated_database: Database,
    references: References,
) -> None:
    with (
        pytest.raises(IntegrityError, match="ck_carts_exactly_one_owner"),
        migrated_database.sessions.begin() as session,
    ):
        session.execute(
            insert(Cart).values(
                user_id=references.user_id if both_owners else None,
                guest_token_hash=GUEST_HASH if both_owners else None,
            )
        )


@pytest.mark.parametrize("digest", ["raw-cookie", "a" * 63, "A" * 64, "g" * 64, " " * 64, ""])
def test_cart_rejects_plaintext_or_malformed_guest_hash(
    digest: str,
    migrated_database: Database,
) -> None:
    with (
        pytest.raises(IntegrityError, match="ck_carts_guest_token_hash"),
        migrated_database.sessions.begin() as session,
    ):
        session.execute(insert(Cart).values(guest_token_hash=digest))


def test_cart_rejects_oversized_hash_without_truncation(migrated_database: Database) -> None:
    with pytest.raises(DBAPIError), migrated_database.sessions.begin() as session:
        session.execute(insert(Cart).values(guest_token_hash="a" * 65))


@pytest.mark.parametrize("owner", ["guest", "user"])
def test_one_current_cart_per_owner(
    owner: str,
    migrated_database: Database,
    references: References,
) -> None:
    values = (
        {"guest_token_hash": GUEST_HASH} if owner == "guest" else {"user_id": references.user_id}
    )
    with migrated_database.sessions.begin() as session:
        session.execute(insert(Cart).values(values))
    with (
        pytest.raises(IntegrityError, match=f"uq_carts_{next(iter(values))}"),
        migrated_database.sessions.begin() as session,
    ):
        session.execute(insert(Cart).values(values))


@pytest.mark.parametrize("quantity", [None, -1, 0, 100, 2147483647])
def test_quantity_is_required_and_within_cart_limit(
    quantity: int | None,
    migrated_database: Database,
    references: References,
) -> None:
    cart_id = add_guest_cart(migrated_database)
    with pytest.raises(IntegrityError), migrated_database.sessions.begin() as session:
        session.execute(
            insert(CartItem).values(
                cart_id=cart_id,
                sku_id=references.sku_id,
                quantity=quantity,
            )
        )


def test_same_sku_cannot_appear_twice_in_one_cart(
    migrated_database: Database,
    references: References,
) -> None:
    cart_id = add_guest_cart(migrated_database, references.sku_id)
    with (
        pytest.raises(IntegrityError, match="pk_cart_items"),
        migrated_database.sessions.begin() as session,
    ):
        session.execute(
            insert(CartItem).values(cart_id=cart_id, sku_id=references.sku_id, quantity=1)
        )


def test_guest_owner_can_be_transferred_atomically_and_collisions_roll_back(
    migrated_database: Database,
    references: References,
) -> None:
    cart_id = add_guest_cart(migrated_database, references.sku_id)
    with migrated_database.sessions.begin() as session:
        session.add(Cart(user_id=references.user_id))
    with (
        pytest.raises(IntegrityError, match="uq_carts_user_id"),
        migrated_database.sessions.begin() as session,
    ):
        session.execute(
            update(Cart)
            .where(Cart.id == cart_id)
            .values(
                user_id=references.user_id,
                guest_token_hash=None,
            )
        )
    with migrated_database.sessions() as session:
        guest = session.get(Cart, cart_id)
        assert guest is not None and guest.guest_token_hash == GUEST_HASH
        assert guest.user_id is None
        assert len(guest.items) == 1
    with migrated_database.sessions.begin() as session:
        session.execute(
            update(Cart)
            .where(Cart.id == cart_id)
            .values(
                user_id=references.other_user_id,
                guest_token_hash=None,
            )
        )
    with migrated_database.sessions() as session:
        saved = session.get(Cart, cart_id)
        assert saved is not None
        assert saved.user_id == references.other_user_id and saved.guest_token_hash is None
        assert len(saved.items) == 1
        assert saved.updated_at > saved.created_at


@pytest.mark.parametrize("missing", ["user", "cart", "sku"])
def test_cart_foreign_keys_reject_missing_references(
    missing: str,
    migrated_database: Database,
    references: References,
) -> None:
    cart_id = add_guest_cart(migrated_database)
    with pytest.raises(IntegrityError, match="fk_"), migrated_database.sessions.begin() as session:
        if missing == "user":
            session.execute(insert(Cart).values(user_id=1_000_000))
        else:
            session.execute(
                insert(CartItem).values(
                    cart_id=1_000_000 if missing == "cart" else cart_id,
                    sku_id=1_000_000 if missing == "sku" else references.sku_id,
                    quantity=1,
                )
            )


@pytest.mark.parametrize("remove", ["user", "cart", "orm_cart"])
def test_owner_and_cart_deletion_cascade_only_their_items(
    remove: str,
    migrated_database: Database,
    references: References,
) -> None:
    guest_id = add_guest_cart(migrated_database, references.sku_id)
    with migrated_database.sessions.begin() as session:
        cart = Cart(
            user_id=references.user_id, items=[CartItem(sku_id=references.sku_id, quantity=1)]
        )
        session.add(cart)
        session.flush()
        cart_id = cart.id
    with migrated_database.sessions.begin() as session:
        if remove == "user":
            session.execute(delete(User).where(User.id == references.user_id))
        elif remove == "cart":
            session.execute(delete(Cart).where(Cart.id == cart_id))
        else:
            saved = session.get(Cart, cart_id)
            assert saved is not None
            assert len(saved.items) == 1
            session.delete(saved)
    with migrated_database.sessions() as session:
        assert session.get(Cart, cart_id) is None
        assert session.get(CartItem, (cart_id, references.sku_id)) is None
        assert session.get(Cart, guest_id) is not None
        assert session.get(CartItem, (guest_id, references.sku_id)) is not None
        assert session.get(Sku, references.sku_id) is not None
        assert session.get(Inventory, references.sku_id) is not None


def test_referenced_sku_cannot_be_deleted(
    migrated_database: Database, references: References
) -> None:
    add_guest_cart(migrated_database, references.sku_id)
    with (
        pytest.raises(IntegrityError, match="fk_cart_items_sku_id_skus"),
        migrated_database.sessions.begin() as session,
    ):
        session.execute(delete(Inventory).where(Inventory.sku_id == references.sku_id))
        session.execute(delete(Sku).where(Sku.id == references.sku_id))


def test_editing_cart_does_not_change_stock_or_store_catalog_snapshots(
    migrated_database: Database,
    references: References,
) -> None:
    with migrated_database.sessions() as session:
        before = session.execute(select(Inventory.__table__).order_by(Inventory.sku_id)).all()
    cart_id = add_guest_cart(migrated_database, references.sku_id)
    with migrated_database.sessions.begin() as session:
        item = session.get(CartItem, (cart_id, references.sku_id))
        assert item is not None
        item.quantity = 5
    with migrated_database.sessions() as session:
        item = session.get(CartItem, (cart_id, references.sku_id))
        assert item is not None and item.quantity == 5
        assert item.updated_at > item.created_at
        assert (
            session.execute(select(Inventory.__table__).order_by(Inventory.sku_id)).all() == before
        )


@pytest.mark.parametrize("conflict", ["guest", "user", "item"])
def test_concurrent_inserts_keep_one_owner_and_one_sku_entry(
    conflict: str,
    migrated_database: Database,
    references: References,
) -> None:
    cart_id = add_guest_cart(migrated_database) if conflict == "item" else None
    barrier = Barrier(2)

    def insert_once() -> bool:
        try:
            with migrated_database.sessions.begin() as session:
                barrier.wait(timeout=10)
                session.execute(select(func.set_config("lock_timeout", "5s", True)))
                if conflict == "item":
                    session.execute(
                        insert(CartItem).values(
                            cart_id=cart_id, sku_id=references.sku_id, quantity=1
                        )
                    )
                else:
                    values = (
                        {"guest_token_hash": GUEST_HASH}
                        if conflict == "guest"
                        else {"user_id": references.user_id}
                    )
                    session.execute(insert(Cart).values(values))
            return True
        except IntegrityError:
            return False

    with ThreadPoolExecutor(max_workers=2) as executor:
        futures = [executor.submit(insert_once) for _ in range(2)]
        assert sorted(future.result(timeout=15) for future in futures) == [False, True]
    with migrated_database.sessions() as session:
        assert session.scalar(select(func.count()).select_from(Cart)) == 1
        assert session.scalar(select(func.count()).select_from(CartItem)) == (
            1 if conflict == "item" else 0
        )
