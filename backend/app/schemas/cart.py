"""Cookie-owned cart requests and live catalog totals."""

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.schemas.product import ProductImageResponse

SkuId = Annotated[int, Field(strict=True, gt=0, le=2**53 - 1)]
CartQuantity = Annotated[int, Field(strict=True, ge=1, le=99)]
Money = Annotated[str, Field(pattern=r"^[0-9]+\.[0-9]{2}$")]


class AddCartItemRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    sku_id: SkuId
    quantity: CartQuantity


class SetCartQuantityRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    quantity: CartQuantity


class CartItemResponse(BaseModel):
    sku_id: SkuId
    product_slug: Annotated[str, Field(max_length=200, pattern=r"^[a-z0-9]+(-[a-z0-9]+)*$")]
    name: Annotated[str, Field(min_length=1, max_length=200)]
    image_url: Annotated[str, Field(min_length=1, max_length=2048)] | None
    quantity: CartQuantity
    unit_price: Money
    line_total: Money
    available: bool

    @field_validator("image_url")
    @classmethod
    def public_image_url(cls, value: str | None) -> str | None:
        return None if value is None else ProductImageResponse.public_image_url(value)


class CartResponse(BaseModel):
    items: list[CartItemResponse]
    total_quantity: Annotated[int, Field(strict=True, ge=0, le=2**53 - 1)]
    total: Money
    currency: Literal["RUB"] = "RUB"


MergeCount = Annotated[int, Field(strict=True, ge=0, le=2**53 - 1)]


class CartMergeSummary(BaseModel):
    """Each guest position has exactly one outcome, regardless of its quantity."""

    guest_item_count: MergeCount = 0
    merged_item_count: MergeCount = 0
    adjusted_item_count: MergeCount = 0
    removed_item_count: MergeCount = 0

    @model_validator(mode="after")
    def complete_outcomes(self) -> CartMergeSummary:
        if (
            self.merged_item_count + self.adjusted_item_count + self.removed_item_count
            != self.guest_item_count
        ):
            raise ValueError("Every guest position must have one merge outcome")
        return self
