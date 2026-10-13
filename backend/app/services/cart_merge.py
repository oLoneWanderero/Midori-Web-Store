"""Consume guest positions inside the login transaction; never commit independently."""

from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from app.core.errors import ApiError
from app.models import CartItem
from app.schemas.cart import CartMergeSummary
from app.services.cart import CartOwner, lock_cart
from app.services.cart_availability import quantity_limit


def merge_guest_cart(
    session: Session, *, user_id: int, guest_token_hash: str | None
) -> CartMergeSummary:
    # The caller holds the user lock. Guest-first locking also serializes logins
    # to different accounts that present the same guest cookie.
    if guest_token_hash is None:
        return CartMergeSummary()
    guest = lock_cart(session, CartOwner(guest_token_hash=guest_token_hash))
    if guest is None:
        return CartMergeSummary()
    guest_items = list(
        session.scalars(
            select(CartItem)
            .where(CartItem.cart_id == guest.id)
            .order_by(CartItem.sku_id)
            .execution_options(populate_existing=True)
        )
    )
    if not guest_items:
        return CartMergeSummary()

    owner = CartOwner(user_id=user_id)
    account = lock_cart(session, owner)
    account_items = (
        {}
        if account is None
        else {
            item.sku_id: item
            for item in session.scalars(
                select(CartItem)
                .where(CartItem.cart_id == account.id)
                .execution_options(populate_existing=True)
            )
        }
    )
    merged = adjusted = removed = 0
    account_changed = False
    for guest_item in guest_items:
        try:
            limit = quantity_limit(session, guest_item.sku_id)
        except ApiError as error:
            if error.code != "SKU_UNAVAILABLE":
                raise
            # An unavailable guest item does not erase an existing account item.
            removed += 1
            continue
        item = account_items.get(guest_item.sku_id)
        requested = guest_item.quantity + (item.quantity if item is not None else 0)
        accepted = min(requested, limit)
        if account is None:
            account = lock_cart(session, owner, create=True)
            assert account is not None
        if item is None:
            session.add(CartItem(cart_id=account.id, sku_id=guest_item.sku_id, quantity=accepted))
            account_changed = True
        elif item.quantity != accepted:
            item.quantity = accepted
            account_changed = True
        if accepted == requested:
            merged += 1
        else:
            adjusted += 1

    # Keep the empty owner row: another request waiting on it sees consumed items.
    session.execute(delete(CartItem).where(CartItem.cart_id == guest.id))
    guest.updated_at = func.now()
    if account is not None and account_changed:
        account.updated_at = func.now()
    session.flush()
    return CartMergeSummary(
        guest_item_count=len(guest_items),
        merged_item_count=merged,
        adjusted_item_count=adjusted,
        removed_item_count=removed,
    )
