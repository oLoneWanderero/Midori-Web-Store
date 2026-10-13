"""Bounded warehouse commands with no client-controlled reservation or actor."""

from datetime import datetime
from typing import Annotated

from pydantic import BaseModel, BeforeValidator, ConfigDict, Field

from app.models import StockMovementType
from app.schemas.account_order import SafeId
from app.schemas.catalog import trim_text

StockQuantity = Annotated[int, Field(strict=True, ge=1, le=2**31 - 1)]
StockReason = Annotated[
    str, Field(strict=True, min_length=1, max_length=500), BeforeValidator(trim_text)
]


class ReceiveStockInput(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
    quantity: StockQuantity
    comment: StockReason


class WriteOffStockInput(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
    quantity: StockQuantity
    reason: StockReason


class AdjustStockInput(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
    actual_on_hand: Annotated[int, Field(strict=True, ge=0, le=2**31 - 1)]
    reason: StockReason


class StaffInventoryResponse(BaseModel):
    sku_id: SafeId
    product_id: SafeId
    product_name: str
    product_slug: str
    image_url: str | None
    article: str
    is_active: bool
    on_hand: int
    reserved: int
    available: int
    updated_at: datetime


class StockMovementResponse(BaseModel):
    id: SafeId
    sku_id: SafeId
    type: StockMovementType
    quantity: int
    employee_name: str
    order_id: SafeId | None
    reason: str
    created_at: datetime
