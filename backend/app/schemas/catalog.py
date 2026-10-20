"""Validated input for atomic product draft creation."""

from decimal import Decimal
from typing import Annotated

from pydantic import BaseModel, BeforeValidator, ConfigDict, Field, field_validator

from app.models.catalog import NetUnit


def trim_text(value: object) -> object:
    return value.strip() if isinstance(value, str) else value


def decimal_input(value: object) -> object:
    if not isinstance(value, str | Decimal):
        raise ValueError("Use a decimal string or Decimal")
    return value


Name = Annotated[str, Field(strict=True, min_length=1, max_length=200), BeforeValidator(trim_text)]
Slug = Annotated[
    str,
    Field(strict=True, max_length=200, pattern=r"^[a-z0-9]+(-[a-z0-9]+)*$"),
    BeforeValidator(trim_text),
]
Money = Annotated[
    Decimal,
    Field(ge=0, max_digits=12, decimal_places=2, allow_inf_nan=False),
    BeforeValidator(decimal_input, json_schema_input_type=str),
]


class SkuInput(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    barcode: Annotated[
        str | None, Field(min_length=1, max_length=64), BeforeValidator(trim_text)
    ] = None
    price: Money
    net_quantity: Annotated[
        Decimal,
        Field(gt=0, max_digits=11, decimal_places=3, allow_inf_nan=False),
        BeforeValidator(decimal_input, json_schema_input_type=str),
    ]
    net_unit: NetUnit


class SkuCreate(SkuInput):
    sku: Annotated[
        str, Field(strict=True, min_length=1, max_length=100), BeforeValidator(trim_text)
    ]


class ProductInput(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    name: Name
    category_id: Annotated[int, Field(strict=True, gt=0, le=2**63 - 1)]
    brand_id: Annotated[int, Field(strict=True, gt=0, le=2**63 - 1)]
    country_of_origin: Annotated[
        str, Field(strict=True, pattern=r"^[A-Z]{2}$"), BeforeValidator(trim_text)
    ]
    description: Annotated[str, Field(strict=True, max_length=5000), BeforeValidator(trim_text)] = (
        ""
    )
    manufacturer: Annotated[str, Field(strict=True, max_length=200), BeforeValidator(trim_text)] = (
        ""
    )
    ingredients: Annotated[str, Field(strict=True, max_length=5000), BeforeValidator(trim_text)] = (
        ""
    )
    characteristics: dict[Name, Name] = Field(default_factory=dict)

    @field_validator("characteristics", mode="before")
    @classmethod
    def unique_labels(cls, value: object) -> object:
        if isinstance(value, dict) and all(isinstance(key, str) for key in value):
            labels = [key.strip() for key in value]
            if len(set(labels)) != len(labels):
                raise ValueError("Characteristic labels must be unique after trimming")
        return value


class ProductCreate(ProductInput):
    """Explicit identifiers for catalog imports and fixtures."""

    slug: Slug
    sku: SkuCreate

    @field_validator("slug")
    @classmethod
    def routable_slug(cls, value: str) -> str:
        if value == "filters":
            raise ValueError("This product slug is reserved for catalog filters")
        return value
