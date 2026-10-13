"""Cookie-owned preorder creation and anonymous tracking."""

from fastapi import APIRouter, Request, Response

from app.api.cart_dependencies import RequiredCartOwner
from app.api.dependencies import DatabaseSession
from app.core.errors import error_response_docs
from app.schemas.order import CreateOrderRequest, CreateOrderResponse, PublicOrderResponse
from app.services import order_lookup_limits, order_tracking, orders

router = APIRouter(prefix="/orders", tags=["Orders"])


@router.post(
    "",
    response_model=CreateOrderResponse,
    status_code=201,
    operation_id="create_order",
    summary="Create a preorder with stock reservation",
    description=(
        "Requires CSRF and a valid signed guest or account session. The unique UUIDv4 "
        "client_request_id identifies a canonical request, not a cart. Same owner and "
        "content returns the original order with 200, even after the cart was cleared. "
        "Changed content returns 409; another owner receives 404. A new order must "
        "match the saved cart exactly. Current catalog prices and availability are "
        "checked under locks. Reservation, snapshots and cart clearing commit atomically. "
        "Payment is made at pickup; no online payment is created."
    ),
    responses={
        200: {"model": CreateOrderResponse, "description": "Previously committed order"},
        401: error_response_docs("The account session is expired or revoked"),
        403: error_response_docs("CSRF protection failed or account is blocked"),
        404: error_response_docs("The request key is unavailable to this owner"),
        409: error_response_docs("Cart, availability or idempotency conflict"),
    },
)
def create(
    data: CreateOrderRequest,
    owner: RequiredCartOwner,
    session: DatabaseSession,
    request: Request,
    response: Response,
) -> CreateOrderResponse:
    result = orders.create_order(session, owner, data, request.app.state.settings)
    response.status_code = 201 if result.created else 200
    return result.response


@router.get(
    "/public/{public_id}",
    response_model=PublicOrderResponse,
    operation_id="get_public_order",
    summary="Track a preorder by its random public link",
    description=(
        "Anonymous access by UUIDv4. Returns historical item names, quantities, prices, "
        "totals, status and reservation deadline only. Contacts, owner identifiers, "
        "internal IDs and staff history are never included. Malformed and unknown "
        "identifiers both return ORDER_NOT_FOUND. Status changes are persisted by "
        "server operations; the deadline alone does not change status."
    ),
    responses={
        404: error_response_docs("The public order is unavailable"),
        429: error_response_docs("The peer lookup quota is exhausted"),
    },
)
def public(public_id: str, session: DatabaseSession, request: Request) -> PublicOrderResponse:
    order_lookup_limits.consume_lookup(
        session, request.app.state.settings, request.client.host if request.client else "unknown"
    )
    return order_tracking.read_public_order(session, public_id)
