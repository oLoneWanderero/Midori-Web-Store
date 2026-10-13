"""Draft inputs keep prices exact and cannot set status or initial stock."""

from typing import Any

import pytest
from pydantic import ValidationError

from app.schemas.catalog import ProductCreate, SkuCreate


def test_decimal_input_schema_matches_string_only_http_contract() -> None:
    properties = SkuCreate.model_json_schema(mode="validation")["properties"]
    for field in ("price", "net_quantity"):
        assert properties[field]["type"] == "string"
        assert "anyOf" not in properties[field]


def draft_input() -> dict[str, Any]:
    return {
        "name": " Товар ",
        "slug": "product",
        "category_id": 1,
        "brand_id": 2,
        "country_of_origin": "JP",
        "sku": {"sku": " MID-001 ", "price": "0.00", "net_quantity": "1", "net_unit": "PCS"},
    }


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("name", " "),
        ("slug", "Invalid--Slug"),
        ("slug", "filters"),
        ("slug", " filters "),
        ("category_id", True),
        ("brand_id", 0),
        ("country_of_origin", "Япония"),
        ("status", "PUBLISHED"),
        ("inventory", {"on_hand": 100}),
        ("characteristics", {"Тип": "Пенка", " Тип ": "Крем"}),
    ],
)
def test_invalid_or_server_owned_product_fields_are_rejected(field: str, value: object) -> None:
    data = draft_input()
    data[field] = value
    with pytest.raises(ValidationError):
        ProductCreate.model_validate(data)


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("sku", " "),
        ("barcode", "   "),
        ("price", "-0.01"),
        ("price", "1.001"),
        ("price", "10000000000.00"),
        ("price", "NaN"),
        ("price", "Infinity"),
        ("price", 0.1),
        ("net_quantity", "0"),
        ("net_quantity", "1.0001"),
        ("net_unit", "BOX"),
        ("is_active", False),
    ],
)
def test_invalid_or_server_owned_sku_fields_are_rejected(field: str, value: object) -> None:
    data = draft_input()
    data["sku"][field] = value
    with pytest.raises(ValidationError):
        ProductCreate.model_validate(data)
