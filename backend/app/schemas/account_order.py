"""Private order representations with an explicit buyer-visible field allowlist."""

from datetime import datetime
from typing import Annotated, Literal

from pydantic import UUID4, BaseModel, ConfigDict, Field

from app.models import OrderStatus
from app.schemas.cart import Money
from app.schemas.order import PublicOrderResponse

SafeId = Annotated[int, Field(strict=True, gt=0, le=2**53 - 1)]


class AccountOrderQuery(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    page: Annotated[int, Field(ge=1, le=2**53 - 1)] = 1
    page_size: Annotated[int, Field(ge=1, le=100)] = 10


class AccountOrderSummaryResponse(BaseModel):
    id: SafeId
    public_id: UUID4
    status: OrderStatus
    created_at: datetime
    reserved_until: datetime | None
    total_quantity: Annotated[int, Field(ge=1, le=99000)]
    total: Money
    currency: Literal["RUB"] = "RUB"


class AccountOrderPageResponse(BaseModel):
    items: list[AccountOrderSummaryResponse]
    total: Annotated[int, Field(ge=0, le=2**53 - 1)]
    page: Annotated[int, Field(ge=1, le=2**53 - 1)]
    page_size: Annotated[int, Field(ge=1, le=100)]


class AccountOrderHistoryResponse(BaseModel):
    status: OrderStatus
    created_at: datetime


class AccountOrderResponse(PublicOrderResponse):
    id: SafeId
    customer_name: Annotated[str, Field(min_length=2, max_length=100)]
    phone: Annotated[str, Field(pattern=r"^\+[0-9]{10,15}$")]
    email: Annotated[str | None, Field(max_length=254)]
    comment: Annotated[str | None, Field(max_length=500)]
    payment_method: Literal["PAY_ON_PICKUP"]
    fulfillment_method: Literal["PICKUP"]
    history: Annotated[list[AccountOrderHistoryResponse], Field(min_length=1)]


class CancelAccountOrderRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
