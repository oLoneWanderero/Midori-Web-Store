"""Guest and account cart operations; ownership is never accepted from the client."""

import hashlib
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Path, Request, Response

from app.api.dependencies import DatabaseSession, SessionToken
from app.core.config import Settings
from app.core.csrf import SAFE_METHODS, csrf_error, single_cookie, valid_guest_token
from app.core.errors import error_response_docs
from app.schemas.cart import AddCartItemRequest, CartResponse, SetCartQuantityRequest
from app.services import cart
from app.services.auth import current_user

router = APIRouter(prefix="/cart", tags=["Cart"])
ACCESS_ERRORS: dict[int | str, dict[str, Any]] = {
    401: error_response_docs("The supplied user session is invalid or expired"),
    403: error_response_docs("The account is blocked or session/CSRF protection failed"),
}
CHANGE_ERRORS: dict[int | str, dict[str, Any]] = {
    **ACCESS_ERRORS,
    409: error_response_docs("SKU_UNAVAILABLE or QUANTITY_CONFLICT; the cart is unchanged"),
}
CartSkuPath = Annotated[int, Path(gt=0, le=2**53 - 1)]


def get_cart_owner(
    request: Request, response: Response, token: SessionToken, session: DatabaseSession
) -> cart.CartOwner | None:
    response.headers["Cache-Control"] = "no-store"
    response.headers["Vary"] = "Cookie"
    if token is not None:
        # Preserve the auth lock order and recheck revocation before an account mutation.
        user = current_user(session, token, lock=request.method not in SAFE_METHODS)
        return cart.CartOwner(user_id=user.id)

    settings: Settings = request.app.state.settings
    guest_token = single_cookie(request, settings.guest_session_cookie_name)
    if guest_token is None and request.method in SAFE_METHODS:
        return None
    if not valid_guest_token(guest_token, settings):
        raise csrf_error()
    assert guest_token is not None
    return cart.CartOwner(guest_token_hash=hashlib.sha256(guest_token.encode("ascii")).hexdigest())


CartOwner = Annotated[cart.CartOwner | None, Depends(get_cart_owner)]


def require_cart_owner(owner: CartOwner) -> cart.CartOwner:
    if owner is None:
        raise csrf_error()
    return owner


MutationOwner = Annotated[cart.CartOwner, Depends(require_cart_owner)]


@router.get(
    "",
    response_model=CartResponse,
    operation_id="cart_get",
    summary="Read the current guest or account cart",
    description=(
        "An absent session returns an empty cart without creating cookies or business data. "
        "A supplied user session takes precedence over a guest session and must be valid. "
        "Prices and availability are read in one catalog snapshot; stock is not reserved. "
        "Unavailable positions stay visible. Availability covers the saved quantity."
    ),
    responses=ACCESS_ERRORS,
)
def get_cart(owner: CartOwner, session: DatabaseSession) -> CartResponse:
    return cart.read_cart(session, owner)


@router.post(
    "/items",
    response_model=CartResponse,
    operation_id="cart_add_item",
    summary="Add a SKU or increment its quantity",
    description=(
        "Requires a signed guest session or a valid account session, and CSRF protection. "
        "Creates the cart lazily and adds to an existing quantity. Returns the complete cart "
        "after commit. Requires a published product, an active SKU, brand and category branch, "
        "and enough unreserved stock for the resulting quantity (1..99). Catalog data is "
        "locked for validation until commit. Does not reserve stock. "
        "Do not automatically retry POST."
    ),
    responses=CHANGE_ERRORS,
)
def post_item(
    data: AddCartItemRequest, owner: MutationOwner, session: DatabaseSession
) -> CartResponse:
    return cart.add_item(session, owner, data.sku_id, data.quantity)


@router.patch(
    "/items/{sku_id}",
    response_model=CartResponse,
    operation_id="cart_set_quantity",
    summary="Set the absolute quantity of an existing cart position",
    description=(
        "Requires CSRF protection. Validates the new absolute quantity (1..99), product "
        "visibility and unreserved stock under catalog locks held until commit. A reduction "
        "can restore availability when stock has fallen. Conflicts leave the cart unchanged. "
        "Returns current prices and totals without reserving stock."
    ),
    responses={**CHANGE_ERRORS, 404: error_response_docs("The position is absent from this cart")},
)
def patch_item(
    sku_id: CartSkuPath,
    data: SetCartQuantityRequest,
    owner: MutationOwner,
    session: DatabaseSession,
) -> CartResponse:
    return cart.set_quantity(session, owner, sku_id, data.quantity)


@router.delete(
    "/items/{sku_id}",
    response_model=CartResponse,
    operation_id="cart_remove_item",
    summary="Remove a cart position, including an unavailable SKU",
    description="Requires CSRF protection. An absent position is a successful no-op.",
    responses=ACCESS_ERRORS,
)
def delete_item(
    sku_id: CartSkuPath, owner: MutationOwner, session: DatabaseSession
) -> CartResponse:
    return cart.remove_item(session, owner, sku_id)


@router.delete(
    "",
    response_model=CartResponse,
    operation_id="cart_clear",
    summary="Clear the current cart",
    description="Requires CSRF protection. An absent or empty cart is a successful no-op.",
    responses=ACCESS_ERRORS,
)
def delete_cart(owner: MutationOwner, session: DatabaseSession) -> CartResponse:
    return cart.clear_cart(session, owner)
