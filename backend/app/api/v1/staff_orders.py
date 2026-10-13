"""Role-protected queue and explicit staff workflow endpoints."""

from typing import Annotated

from fastapi import APIRouter, Body, Depends, Query, Request

from app.api.dependencies import DatabaseSession, SessionToken, require_roles
from app.core.errors import error_response_docs
from app.models import UserRole
from app.schemas.account_order import CancelAccountOrderRequest
from app.schemas.staff_order import (
    StaffOrderCommand,
    StaffOrderPageResponse,
    StaffOrderQuery,
    StaffOrderResponse,
)
from app.services import staff_orders
from app.services.account_orders import parse_order_id

router = APIRouter(
    prefix="/staff/orders",
    tags=["Staff orders"],
    dependencies=[Depends(require_roles(UserRole.STAFF, UserRole.ADMIN))],
    responses={
        401: error_response_docs("The session is absent, revoked or expired"),
        403: error_response_docs("Staff access or CSRF protection failed"),
        404: error_response_docs("The order is unavailable"),
        409: error_response_docs("The state or reservation deadline prevents the command"),
    },
)


@router.get(
    "",
    response_model=StaffOrderPageResponse,
    operation_id="staff_orders_list",
    summary="List the staff order queue",
)
def list_orders(
    filters: Annotated[StaffOrderQuery, Query()], session: DatabaseSession
) -> StaffOrderPageResponse:
    return staff_orders.list_staff_orders(session, filters)


@router.get(
    "/{order_id}",
    response_model=StaffOrderResponse,
    operation_id="staff_order_get",
    summary="Read historical order details and available actions",
)
def get_order(order_id: str, session: DatabaseSession) -> StaffOrderResponse:
    return staff_orders.read_staff_order(session, parse_order_id(order_id))


def command(
    order_id: str,
    action: StaffOrderCommand,
    token: SessionToken,
    session: DatabaseSession,
    request: Request,
) -> StaffOrderResponse:
    return staff_orders.command_order(
        session, token, parse_order_id(order_id), action, request.app.state.settings
    )


@router.post(
    "/{order_id}/start-assembling",
    response_model=StaffOrderResponse,
    operation_id="staff_order_start_assembling",
    summary="Start assembling a NEW preorder",
)
def start_assembling(
    order_id: str,
    token: SessionToken,
    session: DatabaseSession,
    request: Request,
    data: Annotated[CancelAccountOrderRequest | None, Body()] = None,
) -> StaffOrderResponse:
    return command(order_id, StaffOrderCommand.START_ASSEMBLING, token, session, request)


@router.post(
    "/{order_id}/mark-ready",
    response_model=StaffOrderResponse,
    operation_id="staff_order_mark_ready",
    summary="Mark an ASSEMBLING preorder ready and renew its reservation",
)
def mark_ready(
    order_id: str,
    token: SessionToken,
    session: DatabaseSession,
    request: Request,
    data: Annotated[CancelAccountOrderRequest | None, Body()] = None,
) -> StaffOrderResponse:
    return command(order_id, StaffOrderCommand.MARK_READY, token, session, request)


@router.post(
    "/{order_id}/complete",
    response_model=StaffOrderResponse,
    operation_id="staff_order_complete",
    summary="Issue a READY preorder and record payment and stock sales atomically",
)
def complete(
    order_id: str,
    token: SessionToken,
    session: DatabaseSession,
    request: Request,
    data: Annotated[CancelAccountOrderRequest | None, Body()] = None,
) -> StaffOrderResponse:
    return command(order_id, StaffOrderCommand.COMPLETE, token, session, request)


@router.post(
    "/{order_id}/cancel",
    response_model=StaffOrderResponse,
    operation_id="staff_order_cancel",
    summary="Cancel an active preorder and release only its reservation",
)
def cancel(
    order_id: str,
    token: SessionToken,
    session: DatabaseSession,
    request: Request,
    data: Annotated[CancelAccountOrderRequest | None, Body()] = None,
) -> StaffOrderResponse:
    return command(order_id, StaffOrderCommand.CANCEL, token, session, request)
