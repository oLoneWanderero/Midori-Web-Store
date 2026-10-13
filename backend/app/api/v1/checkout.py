"""Preview the current cart without changing it or reserving stock."""

from typing import Annotated

from fastapi import APIRouter, Body

from app.api.cart_dependencies import RequiredCartOwner
from app.api.dependencies import DatabaseSession
from app.core.errors import error_response_docs
from app.schemas.cart import CartResponse
from app.schemas.checkout import CheckoutPreviewRequest
from app.services import cart

router = APIRouter(prefix="/checkout", tags=["Checkout"])


@router.post(
    "/preview",
    response_model=CartResponse,
    operation_id="checkout_preview",
    summary="Calculate the current cart before placing a preorder",
    description=(
        "Requires CSRF protection and a signed guest or valid account session. "
        "Ownership comes only from cookies; the optional JSON body must be empty or null. "
        "Reads saved quantities, current prices and availability in one SQL snapshot. "
        "Unavailable positions remain visible with available=false; an empty cart returns 200. "
        "Does not change the cart, create an order, reserve stock or pin catalog rows. "
        "The result does not guarantee prices or availability at order creation."
    ),
    responses={
        401: error_response_docs("The supplied user session is invalid or expired"),
        403: error_response_docs("The account is blocked or session/CSRF protection failed"),
    },
)
def preview(
    owner: RequiredCartOwner,
    session: DatabaseSession,
    data: Annotated[CheckoutPreviewRequest | None, Body()] = None,
) -> CartResponse:
    return cart.read_cart(session, owner)
