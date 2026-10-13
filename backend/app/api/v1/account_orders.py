"""Authenticated reads and cancellation of the current account's own orders."""

from typing import Annotated

from fastapi import APIRouter, Body, Depends, Query

from app.api.dependencies import AuthenticatedUser, DatabaseSession, SessionToken, require_user
from app.core.errors import error_response_docs
from app.schemas.account_order import (
    AccountOrderPageResponse,
    AccountOrderQuery,
    AccountOrderResponse,
    CancelAccountOrderRequest,
)
from app.services import account_orders

router = APIRouter(
    prefix="/me/orders",
    tags=["Account orders"],
    dependencies=[Depends(require_user)],
    responses={
        401: error_response_docs("The session is absent, revoked or expired"),
        403: error_response_docs("The account is blocked or CSRF failed"),
    },
)


@router.get(
    "",
    response_model=AccountOrderPageResponse,
    operation_id="account_orders_list",
    summary="List the current account's orders",
    description=(
        "Orders are owned only by the account from the session cookie. "
        "Newest first, with id descending as a stable tie breaker. Page size is 1–100, "
        "default 10. Empty or out-of-range pages retain the correct total and requested page. "
        "One SQL snapshot contains both the page and total. Contacts, items and staff data "
        "are omitted from summaries. Guest orders are not assigned by matching contacts."
    ),
)
def list_orders(
    filters: Annotated[AccountOrderQuery, Query()],
    user: AuthenticatedUser,
    session: DatabaseSession,
) -> AccountOrderPageResponse:
    return account_orders.list_account_orders(session, user.id, filters)


@router.get(
    "/{order_id}",
    response_model=AccountOrderResponse,
    operation_id="account_order_get",
    summary="Read an order owned by the current account",
    description=(
        "Returns saved contacts, item prices, totals and status history in one SQL snapshot. "
        "History contains only status and time; staff names and internal references are omitted. "
        "Malformed, unknown and foreign order IDs return the same safe 404."
    ),
    responses={404: error_response_docs("The order is unavailable to the current account")},
)
def get_order(
    order_id: str, user: AuthenticatedUser, session: DatabaseSession
) -> AccountOrderResponse:
    return account_orders.read_account_order(
        session, user.id, account_orders.parse_order_id(order_id)
    )


@router.post(
    "/{order_id}/cancel",
    response_model=AccountOrderResponse,
    operation_id="account_order_cancel",
    summary="Cancel an owned preorder and release its reservation",
    description=(
        "Requires CSRF and a valid account session, rechecked after the account lock. "
        "Accepts no body, null or an empty object. Only NEW, ASSEMBLING and READY "
        "with a future reservation deadline can be cancelled. Order and inventory locks "
        "serialize concurrent commands. Reservation release, CANCELLED and its history "
        "commit atomically before success. Physical stock, cart and snapshots remain unchanged. "
        "Repeated cancellation or a final/expired state returns ORDER_STATE_CONFLICT. "
        "Automatic expiration is handled separately."
    ),
    responses={
        404: error_response_docs("The order is unavailable to the current account"),
        409: error_response_docs("The state or reservation deadline prevents cancellation"),
    },
)
def cancel_order(
    order_id: str,
    token: SessionToken,
    session: DatabaseSession,
    data: Annotated[CancelAccountOrderRequest | None, Body()] = None,
) -> AccountOrderResponse:
    return account_orders.cancel_account_order(
        session, token, account_orders.parse_order_id(order_id)
    )
