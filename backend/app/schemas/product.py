"""Validated catalog filters and public product summaries."""

from decimal import Decimal
from enum import StrEnum
from typing import Annotated, Self

from pydantic import BaseModel, BeforeValidator, ConfigDict, Field, model_validator

from app.schemas.catalog import trim_text

ReferenceSlug = Annotated[
    str,
    Field(max_length=100, pattern=r"^[a-z0-9]+(-[a-z0-9]+)*$"),
    BeforeValidator(trim_text),
]
PriceFilter = Annotated[str, Field(max_length=13, pattern=r"^[0-9]{1,10}(\.[0-9]{1,2})?$")]


class ProductSort(StrEnum):
    NAME_ASC = "name_asc"
    PRICE_ASC = "price_asc"
    PRICE_DESC = "price_desc"
    NEWEST = "newest"


class ProductQuery(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    category: ReferenceSlug | None = None
    q: Annotated[str, Field(max_length=120), BeforeValidator(trim_text)] = ""
    brand: ReferenceSlug | None = None
    country: Annotated[str, Field(pattern=r"^[A-Z]{2}$")] | None = None
    price_min: PriceFilter | None = None
    price_max: PriceFilter | None = None
    in_stock: bool = False
    sort: ProductSort = ProductSort.NAME_ASC
    page: Annotated[int, Field(ge=1, le=2**53 - 1)] = 1
    page_size: Annotated[int, Field(ge=12, le=12)] = 12

    @model_validator(mode="after")
    def ordered_prices(self) -> Self:
        if (
            self.price_min is not None
            and self.price_max is not None
            and Decimal(self.price_min) > Decimal(self.price_max)
        ):
            raise ValueError("Minimum price must not exceed maximum price")
        return self


class ProductSummaryResponse(BaseModel):
    id: Annotated[int, Field(strict=True, gt=0, le=2**53 - 1)]
    slug: Annotated[str, Field(max_length=200, pattern=r"^[a-z0-9]+(-[a-z0-9]+)*$")]
    name: Annotated[str, Field(min_length=1, max_length=200)]
    brand: Annotated[str, Field(min_length=1, max_length=100)]
    country: Annotated[str, Field(min_length=1, max_length=100)]
    price: Annotated[str, Field(pattern=r"^[0-9]{1,10}\.[0-9]{2}$")]
    image_url: Annotated[str, Field(min_length=1, max_length=2048)]
    available: bool


class ProductPageResponse(BaseModel):
    items: list[ProductSummaryResponse]
    total: Annotated[int, Field(ge=0, le=2**53 - 1)]
    page: Annotated[int, Field(ge=1, le=2**53 - 1)]
    page_size: Annotated[int, Field(ge=12, le=12)] = 12
