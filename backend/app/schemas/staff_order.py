"""Staff queue, historical details and a fixed set of workflow commands."""

from datetime import datetime
from enum import StrEnum
from typing import Annotated, Literal

from pydantic import BaseModel, Field

from app.models import OrderActorType, OrderStatus, PaymentStatus
from app.schemas.account_order import (
    AccountOrderPageResponse,
    AccountOrderQuery,
    AccountOrderSummaryResponse,
    SafeId,
)
from app.schemas.order import PublicOrderItemResponse


class StaffOrderCommand(StrEnum):
    START_ASSEMBLING = "start-assembling"
    MARK_READY = "mark-ready"
    COMPLETE = "complete"
    CANCEL = "cancel"


class StaffOrderQuery(AccountOrderQuery):
    status: OrderStatus | None = None


class StaffOrderPageResponse(AccountOrderPageResponse):
    pass


class StaffOrderItemResponse(PublicOrderItemResponse):
    sku_id: SafeId
    article: Annotated[str, Field(min_length=1, max_length=100)]


class StaffOrderHistoryResponse(BaseModel):
    id: SafeId
    status: OrderStatus
    created_at: datetime
    actor_type: OrderActorType
    actor_name: Annotated[str | None, Field(max_length=100)]


class StaffOrderResponse(AccountOrderSummaryResponse):
    customer_name: Annotated[str, Field(min_length=2, max_length=100)]
    phone: Annotated[str, Field(pattern=r"^\+[0-9]{10,15}$")]
    email: Annotated[str | None, Field(max_length=254)]
    comment: Annotated[str | None, Field(max_length=500)]
    payment_method: Literal["PAY_ON_PICKUP"]
    fulfillment_method: Literal["PICKUP"]
    items: list[StaffOrderItemResponse]
    history: Annotated[list[StaffOrderHistoryResponse], Field(min_length=1)]
    payment_status: PaymentStatus
    available_actions: list[StaffOrderCommand]
