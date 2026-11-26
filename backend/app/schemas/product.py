"""Validated catalog filters and public product summaries."""

from decimal import Decimal
from enum import StrEnum
from typing import Annotated, Self
from urllib.parse import urlsplit

from pydantic import BaseModel, BeforeValidator, ConfigDict, Field, field_validator, model_validator

from app.models.catalog import NetUnit
from app.schemas.catalog import trim_text

ReferenceSlug = Annotated[
    str,
    Field(max_length=100, pattern=r"^[a-z0-9]+(-[a-z0-9]+)*$"),
    BeforeValidator(trim_text),
]
PriceFilter = Annotated[str, Field(max_length=13, pattern=r"^[0-9]{1,10}(\.[0-9]{1,2})?$")]
RatingFilter = Annotated[
    str,
    Field(
        max_length=3,
        pattern=r"^(?:[1-4](?:\.[0-9])?|5(?:\.0)?)$",
        description="Inclusive minimum raw rating, from 1 to 5 in steps of 0.1.",
        examples=["1", "4.5", "5.0"],
    ),
]


class ProductSort(StrEnum):
    NAME_ASC = "name_asc"
    PRICE_ASC = "price_asc"
    PRICE_DESC = "price_desc"
    NEWEST = "newest"
    RATING_DESC = "rating_desc"
    RATING_ASC = "rating_asc"


class ProductQuery(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    category: ReferenceSlug | None = None
    q: Annotated[str, Field(max_length=120), BeforeValidator(trim_text)] = ""
    brand: ReferenceSlug | None = None
    country: Annotated[str, Field(pattern=r"^[A-Z]{2}$")] | None = None
    price_min: PriceFilter | None = None
    price_max: PriceFilter | None = None
    rating_min: RatingFilter | None = None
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


class ProductRatingResponse(BaseModel):
    rating_average: Annotated[
        float | None,
        Field(
            strict=True,
            ge=1,
            le=5,
            multiple_of=0.1,
            allow_inf_nan=False,
            description="Mean rating rounded half up to one decimal; null when unrated.",
            examples=[4.3, None],
        ),
    ]
    rating_count: Annotated[
        int,
        Field(
            strict=True,
            ge=0,
            le=2**53 - 1,
            description="Count of eligible non-hidden ratings, including those without text.",
            examples=[0, 4],
        ),
    ]

    @model_validator(mode="after")
    def consistent_rating(self) -> Self:
        if self.rating_count == 0 and self.rating_average is not None:
            raise ValueError("An unrated product must have a null average")
        if self.rating_count > 0 and self.rating_average is None:
            raise ValueError("A rated product must have an average")
        return self


class ProductSummaryResponse(ProductRatingResponse):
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


class FilterOptionResponse(BaseModel):
    value: Annotated[str, Field(min_length=1, max_length=100)]
    label: Annotated[str, Field(min_length=1, max_length=100)]


class ProductPriceRangeResponse(BaseModel):
    min: Annotated[str, Field(pattern=r"^[0-9]{1,10}\.[0-9]{2}$")]
    max: Annotated[str, Field(pattern=r"^[0-9]{1,10}\.[0-9]{2}$")]


class ProductFiltersResponse(BaseModel):
    brands: list[FilterOptionResponse]
    countries: list[FilterOptionResponse]
    price_range: ProductPriceRangeResponse | None


class ProductCategoryResponse(BaseModel):
    slug: Annotated[str, Field(max_length=100, pattern=r"^[a-z0-9]+(-[a-z0-9]+)*$")]
    name: Annotated[str, Field(min_length=1, max_length=100)]


class ProductImageResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: Annotated[int, Field(strict=True, gt=0, le=2**53 - 1)]
    url: Annotated[str, Field(min_length=1, max_length=2048)]
    alt: Annotated[str, Field(max_length=300)]
    is_primary: bool

    @field_validator("url")
    @classmethod
    def public_image_url(cls, value: str) -> str:
        if any(character.isspace() for character in value) or "\\" in value:
            raise ValueError("Invalid public image URL")
        if value.startswith("/") and not value.startswith("//"):
            return value
        parsed = urlsplit(value)
        if (
            parsed.scheme == "https"
            and parsed.hostname
            and not parsed.username
            and not parsed.password
        ):
            return value
        raise ValueError("Invalid public image URL")


class ProductSkuResponse(BaseModel):
    id: Annotated[int, Field(strict=True, gt=0, le=2**53 - 1)]
    sku: Annotated[str, Field(min_length=1, max_length=100)]
    net_quantity: Annotated[str, Field(pattern=r"^[0-9]{1,8}\.[0-9]{3}$")]
    net_unit: NetUnit
    price: Annotated[str, Field(pattern=r"^[0-9]{1,10}\.[0-9]{2}$")]
    available: bool
    max_quantity: Annotated[int, Field(strict=True, ge=0, le=99)]
    is_active: bool


class ProductCharacteristicResponse(BaseModel):
    label: Annotated[str, Field(min_length=1, max_length=200)]
    value: Annotated[str, Field(min_length=1, max_length=200)]


class ProductDetailResponse(ProductRatingResponse):
    id: Annotated[int, Field(strict=True, gt=0, le=2**53 - 1)]
    slug: Annotated[str, Field(max_length=200, pattern=r"^[a-z0-9]+(-[a-z0-9]+)*$")]
    name: Annotated[str, Field(min_length=1, max_length=200)]
    brand: Annotated[str, Field(min_length=1, max_length=100)]
    country: Annotated[str, Field(min_length=1, max_length=100)]
    manufacturer: Annotated[str, Field(max_length=200)]
    description: Annotated[str, Field(max_length=5000)]
    ingredients: Annotated[str, Field(max_length=5000)]
    category: ProductCategoryResponse
    images: list[ProductImageResponse]
    sku: ProductSkuResponse
    characteristics: list[ProductCharacteristicResponse]
