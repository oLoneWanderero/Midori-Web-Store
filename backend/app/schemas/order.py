"""Canonical preorder inputs and explicitly limited public order data."""

import re
from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import UUID4, BaseModel, BeforeValidator, ConfigDict, Field, model_validator

from app.models.order import OrderStatus
from app.schemas.auth import Email, Name
from app.schemas.cart import AddCartItemRequest, CartQuantity, Money


def clean_text(value: object) -> object:
    if not isinstance(value, str):
        return value
    if any(ord(char) < 32 or ord(char) == 127 for char in value):
        raise ValueError("Control characters are not allowed")
    return value.strip()


def optional_text(value: object) -> object:
    result = clean_text(value)
    return None if result == "" else result


def normalize_comment(value: object) -> object:
    if not isinstance(value, str):
        return value
    if any((ord(char) < 32 and char not in "\r\n\t") or ord(char) == 127 for char in value):
        raise ValueError("Invalid comment characters")
    return value.replace("\r\n", "\n").replace("\r", "\n").strip() or None


def normalize_phone(value: object) -> object:
    if not isinstance(value, str):
        return value
    if not re.fullmatch(r"\+?[0-9 ()-]+", value.strip()):
        raise ValueError("Invalid phone number")
    digits = re.sub(r"[ ()+-]", "", value)
    if not 10 <= len(digits) <= 15:
        raise ValueError("Invalid phone number")
    return "+" + digits


class CreateOrderRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    client_request_id: UUID4
    customer_name: Annotated[Name, BeforeValidator(clean_text)]
    phone: Annotated[
        str, Field(strict=True, pattern=r"^\+[0-9]{10,15}$"), BeforeValidator(normalize_phone)
    ]
    email: Annotated[Email | None, BeforeValidator(optional_text)] = None
    comment: Annotated[
        str | None, Field(strict=True, max_length=500), BeforeValidator(normalize_comment)
    ] = None
    payment_method: Literal["PAY_ON_PICKUP"]
    items: Annotated[list[AddCartItemRequest], Field(min_length=1, max_length=1000)]

    @model_validator(mode="after")
    def unique_sorted_items(self) -> CreateOrderRequest:
        if len({item.sku_id for item in self.items}) != len(self.items):
            raise ValueError("Each SKU must occur once")
        self.items.sort(key=lambda item: item.sku_id)
        return self


class CreateOrderResponse(BaseModel):
    public_id: UUID4


class PublicOrderItemResponse(BaseModel):
    name: Annotated[str, Field(min_length=1, max_length=200)]
    quantity: CartQuantity
    unit_price: Money
    line_total: Money


class PublicOrderResponse(BaseModel):
    public_id: UUID
    status: OrderStatus
    created_at: datetime
    reserved_until: datetime | None
    items: list[PublicOrderItemResponse]
    total_quantity: Annotated[int, Field(ge=1, le=99000)]
    total: Money
    currency: Literal["RUB"] = "RUB"
