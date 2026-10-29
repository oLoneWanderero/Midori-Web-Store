"""Staff catalog inputs and explicit product and brand representations."""

from datetime import datetime
from typing import Annotated

from pydantic import BaseModel, BeforeValidator, ConfigDict, Field

from app.models import NetUnit, ProductStatus
from app.schemas.account_order import AccountOrderQuery, SafeId
from app.schemas.catalog import Name, ProductInput, SkuInput, Slug, trim_text


class StaffPage[T](BaseModel):
    items: list[T]
    total: int
    page: int
    page_size: int


class StaffSearchQuery(AccountOrderQuery):
    q: Annotated[str, Field(max_length=200), BeforeValidator(trim_text)] = ""


class StaffProductQuery(StaffSearchQuery):
    status: ProductStatus | None = None


class StaffProductInput(ProductInput):
    category_id: SafeId
    brand_id: SafeId
    characteristics: dict[Name, Name] = Field(default_factory=dict, max_length=50)
    sku: SkuInput


class StaffSkuResponse(BaseModel):
    id: SafeId
    sku: str
    barcode: str | None
    net_quantity: str
    net_unit: NetUnit
    price: str
    is_active: bool


class StaffImageResponse(BaseModel):
    id: SafeId
    url: str
    alt: str
    position: int
    is_primary: bool


class StaffProductSummary(BaseModel):
    id: SafeId
    name: str
    slug: str
    status: ProductStatus
    category_name: str
    brand_name: str
    sku: str
    price: str
    image_url: str | None
    updated_at: datetime


class StaffProductResponse(BaseModel):
    id: SafeId
    name: str
    slug: str
    description: str
    category_id: SafeId
    brand_id: SafeId
    country_of_origin: str
    manufacturer: str
    ingredients: str
    characteristics: dict[str, str]
    status: ProductStatus
    updated_at: datetime
    sku: StaffSkuResponse
    images: list[StaffImageResponse]


class CatalogOption(BaseModel):
    id: SafeId
    name: str
    is_active: bool


class StaffCatalogOptions(BaseModel):
    categories: list[CatalogOption]
    brands: list[CatalogOption]


class ImageOrderInput(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
    image_ids: Annotated[list[SafeId], Field(min_length=1, max_length=8)]
    primary_image_id: SafeId


class BrandInput(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
    name: Annotated[
        str, Field(strict=True, min_length=1, max_length=100), BeforeValidator(trim_text)
    ]
    slug: Annotated[Slug, Field(max_length=100)]
    description: Annotated[str | None, Field(max_length=5000), BeforeValidator(trim_text)] = None


class BrandResponse(BaseModel):
    id: SafeId
    name: str
    slug: str
    description: str | None
    is_active: bool
    product_count: int
    updated_at: datetime
