"""Read live cart data and serialize changes for one cookie-derived owner."""

from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from decimal import Decimal

from sqlalchemy import ColumnElement, delete, false, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.core.errors import ApiError
from app.models import Cart, CartItem, Inventory, Product, ProductImage, Sku
from app.schemas.cart import CartItemResponse, CartResponse
from app.services.products import public_product_query


@dataclass(frozen=True)
class CartOwner:
    user_id: int | None = None
    guest_token_hash: str | None = field(default=None, repr=False)

    def __post_init__(self) -> None:
        if (self.user_id is None) == (self.guest_token_hash is None):
            raise ValueError("A cart needs exactly one owner")

    def predicate(self) -> ColumnElement[bool]:
        if self.user_id is not None:
            return Cart.user_id == self.user_id
        return Cart.guest_token_hash == self.guest_token_hash


def read_cart(session: Session, owner: CartOwner | None) -> CartResponse:
    if owner is None:
        return CartResponse(items=[], total_quantity=0, total="0.00")

    # Keep hidden or unavailable positions visible; only their availability changes.
    visible = (
        public_product_query()
        .with_only_columns(
            Sku.id.label("sku_id"), (Inventory.on_hand - Inventory.reserved).label("stock")
        )
        .cte("cart_visible_skus")
    )
    image = (
        select(ProductImage.url)
        .where(ProductImage.product_id == Product.id)
        .order_by(ProductImage.is_primary.desc(), ProductImage.position, ProductImage.id)
        .limit(1)
        .correlate(Product)
        .scalar_subquery()
    )
    query = (
        select(
            CartItem.sku_id,
            CartItem.quantity,
            Sku.price,
            Product.slug,
            Product.name,
            image.label("image_url"),
            func.coalesce(visible.c.stock >= CartItem.quantity, false()).label("available"),
        )
        .select_from(Cart)
        .join(CartItem, CartItem.cart_id == Cart.id)
        .join(Sku, Sku.id == CartItem.sku_id)
        .join(Product, Product.id == Sku.product_id)
        .outerjoin(visible, visible.c.sku_id == Sku.id)
        .where(owner.predicate())
        .order_by(CartItem.created_at, CartItem.sku_id)
    )
    items = []
    total = Decimal("0.00")
    for row in session.execute(query):
        line_total = row.price * row.quantity
        total += line_total
        items.append(
            CartItemResponse(
                sku_id=row.sku_id,
                product_slug=row.slug,
                name=row.name,
                image_url=row.image_url,
                quantity=row.quantity,
                unit_price=f"{row.price:.2f}",
                line_total=f"{line_total:.2f}",
                available=row.available,
            )
        )
    return CartResponse(
        items=items,
        total_quantity=sum(item.quantity for item in items),
        total=f"{total:.2f}",
    )


@contextmanager
def cart_change(session: Session) -> Iterator[None]:
    # Authentication may have already opened this transaction and locked the user.
    try:
        yield
        session.commit()
    except Exception:
        session.rollback()
        raise


def lock_cart(session: Session, owner: CartOwner, *, create: bool = False) -> Cart | None:
    if create:
        # Concurrent first additions must converge on the same current cart.
        if owner.user_id is not None:
            statement = (
                insert(Cart)
                .values(user_id=owner.user_id)
                .on_conflict_do_nothing(index_elements=[Cart.user_id])
            )
        else:
            statement = (
                insert(Cart)
                .values(guest_token_hash=owner.guest_token_hash)
                .on_conflict_do_nothing(index_elements=[Cart.guest_token_hash])
            )
        session.execute(statement)
    return session.scalar(
        select(Cart)
        .where(owner.predicate())
        .with_for_update()
        .execution_options(populate_existing=True)
    )


def check_quantity(session: Session, sku_id: int, quantity: int) -> None:
    stock = session.scalar(
        public_product_query()
        .with_only_columns(Inventory.on_hand - Inventory.reserved)
        .where(Sku.id == sku_id)
    )
    if stock is None or stock <= 0:
        raise ApiError(409, "SKU_UNAVAILABLE", "Товар недоступен для заказа.")
    if not 1 <= quantity <= 99 or quantity > stock:
        raise ApiError(409, "QUANTITY_CONFLICT", "Не удалось применить выбранное количество.")


def add_item(session: Session, owner: CartOwner, sku_id: int, quantity: int) -> CartResponse:
    with cart_change(session):
        cart = lock_cart(session, owner, create=True)
        assert cart is not None
        item = session.get(CartItem, (cart.id, sku_id))
        new_quantity = quantity + (item.quantity if item is not None else 0)
        check_quantity(session, sku_id, new_quantity)
        if item is None:
            session.add(CartItem(cart_id=cart.id, sku_id=sku_id, quantity=new_quantity))
        else:
            item.quantity = new_quantity
        cart.updated_at = func.now()
        session.flush()
        # Validate the response before commit so serialization errors also roll back.
        return read_cart(session, owner)


def set_quantity(session: Session, owner: CartOwner, sku_id: int, quantity: int) -> CartResponse:
    with cart_change(session):
        cart = lock_cart(session, owner)
        item = None if cart is None else session.get(CartItem, (cart.id, sku_id))
        if cart is None or item is None:
            raise ApiError(404, "NOT_FOUND", "Позиция корзины не найдена.")
        check_quantity(session, sku_id, quantity)
        item.quantity = quantity
        cart.updated_at = func.now()
        session.flush()
        return read_cart(session, owner)


def remove_item(session: Session, owner: CartOwner, sku_id: int) -> CartResponse:
    with cart_change(session):
        cart = lock_cart(session, owner)
        if cart is not None:
            removed = session.execute(
                delete(CartItem)
                .where(CartItem.cart_id == cart.id, CartItem.sku_id == sku_id)
                .returning(CartItem.sku_id)
            ).scalar_one_or_none()
            if removed is not None:
                cart.updated_at = func.now()
                session.flush()
        return read_cart(session, owner)


def clear_cart(session: Session, owner: CartOwner) -> CartResponse:
    with cart_change(session):
        cart = lock_cart(session, owner)
        if cart is not None:
            removed = session.execute(
                delete(CartItem).where(CartItem.cart_id == cart.id).returning(CartItem.sku_id)
            ).all()
            if removed:
                cart.updated_at = func.now()
                session.flush()
        return read_cart(session, owner)
