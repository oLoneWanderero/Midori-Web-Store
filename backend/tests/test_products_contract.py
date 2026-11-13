"""Query validation rejects invalid requests before any database connection."""

from decimal import Decimal

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.main import create_app
from app.schemas.product import ProductQuery, ProductRatingResponse


@pytest.mark.parametrize(
    "params",
    [
        {"page": "0"},
        {"page": "-1"},
        {"page": "1.5"},
        {"page": str(2**53)},
        {"page_size": "0"},
        {"page_size": "11"},
        {"page_size": "13"},
        {"sort": "unknown-sort"},
        {"q": "private-query-" * 10},
        {"category": "../private-category"},
        {"category": "a" * 101},
        {"brand": "Private-Brand"},
        {"country": "jp"},
        {"country": "JPN"},
        {"in_stock": "private-value"},
        {"price_min": "-1"},
        {"price_min": "1.001"},
        {"price_max": "10000000000"},
        {"price_max": "NaN"},
        {"price_max": "Infinity"},
        {"price_max": "1e3"},
        {"price_max": "1,50"},
        {"price_min": "10.01", "price_max": "10.00"},
        {"rating_min": ""},
        {"rating_min": "0"},
        {"rating_min": "0.9"},
        {"rating_min": "-1"},
        {"rating_min": "+4"},
        {"rating_min": "5.1"},
        {"rating_min": "6"},
        {"rating_min": "4.50"},
        {"rating_min": "4.25"},
        {"rating_min": "4."},
        {"rating_min": "01"},
        {"rating_min": "4,5"},
        {"rating_min": "4e0"},
        {"rating_min": "NaN"},
        {"rating_min": "Infinity"},
        {"rating_min": "true"},
        {"rating_min": "false"},
        {"rating_min": " 4"},
        {"rating_min": "4 "},
        {"rating_min": "٤"},
        {"rating_min": "4\n"},
        {"rating_min": "private-value"},
        {"private-field": "private-value"},
    ],
)
def test_invalid_product_queries_return_safe_422(params: dict[str, str]) -> None:
    with TestClient(create_app(), raise_server_exceptions=False) as client:
        response = client.get("/api/v1/products", params=params)
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"
    assert response.json()["request_id"] == response.headers["X-Request-ID"]
    assert response.headers["Cache-Control"] == "no-store"
    assert "private-" not in response.text


def test_openapi_exposes_product_filters_and_exact_string_prices() -> None:
    schema = create_app().openapi()
    operation = schema["paths"]["/api/v1/products"]["get"]
    assert operation["operationId"] == "products_list"
    assert "security" not in operation
    assert {parameter["name"] for parameter in operation["parameters"]} == {
        "category",
        "q",
        "brand",
        "country",
        "price_min",
        "price_max",
        "rating_min",
        "in_stock",
        "sort",
        "page",
        "page_size",
    }
    price = schema["components"]["schemas"]["ProductSummaryResponse"]["properties"]["price"]
    assert price["type"] == "string"
    assert price["pattern"] == r"^[0-9]{1,10}\.[0-9]{2}$"
    assert operation["responses"]["200"]["content"]["application/json"]["schema"] == {
        "$ref": "#/components/schemas/ProductPageResponse"
    }
    minimum = next(param for param in operation["parameters"] if param["name"] == "rating_min")
    assert minimum["required"] is False
    threshold = next(option for option in minimum["schema"]["anyOf"] if option["type"] == "string")
    assert threshold["maxLength"] == 3
    assert threshold["pattern"] == r"^(?:[1-4](?:\.[0-9])?|5(?:\.0)?)$"
    assert set(schema["components"]["schemas"]["ProductSort"]["enum"]) == {
        "name_asc",
        "price_asc",
        "price_desc",
        "newest",
        "rating_asc",
        "rating_desc",
    }


@pytest.mark.parametrize("value", ["1", "1.0", "1.1", "2.5", "3", "3.9", "4.5", "4.9", "5", "5.0"])
def test_minimum_rating_accepts_bounded_decimal_strings_without_float_conversion(
    value: str,
) -> None:
    query = ProductQuery(rating_min=value)
    assert query.rating_min == value
    assert Decimal("1") <= Decimal(query.rating_min) <= Decimal("5")


@pytest.mark.parametrize(
    "slug", ["Private_slug", "private--slug", "-private", "private-", "товар", "a" * 201]
)
def test_invalid_product_slug_returns_safe_validation_error_without_reading_database(
    slug: str,
) -> None:
    with TestClient(create_app(), raise_server_exceptions=False) as client:
        response = client.get(f"/api/v1/products/{slug}")
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"
    assert response.json()["error"]["details"] == {
        "fields": {"slug": "INVALID" if len(slug) <= 200 else "TOO_LONG"}
    }
    assert slug not in response.text


def test_openapi_describes_public_filters_and_details_without_inventory_secrets() -> None:
    schema = create_app().openapi()
    paths = schema["paths"]
    for path, operation_id, response_model in (
        ("/api/v1/products/filters", "products_filters", "ProductFiltersResponse"),
        ("/api/v1/products/{slug}", "products_detail", "ProductDetailResponse"),
    ):
        operation = paths[path]["get"]
        assert operation["operationId"] == operation_id
        assert not operation.get("security")
        assert operation["responses"]["200"]["content"]["application/json"]["schema"] == {
            "$ref": f"#/components/schemas/{response_model}"
        }
    assert not paths["/api/v1/products/filters"]["get"].get("parameters")
    parameter = paths["/api/v1/products/{slug}"]["get"]["parameters"][0]
    assert parameter["in"] == "path" and parameter["required"]
    assert parameter["schema"]["maxLength"] == 200
    components = schema["components"]["schemas"]
    assert set(components["ProductFiltersResponse"]["properties"]) == {
        "brands",
        "countries",
        "price_range",
    }
    assert set(components["ProductDetailResponse"]["properties"]) == {
        "id",
        "slug",
        "name",
        "brand",
        "country",
        "manufacturer",
        "description",
        "ingredients",
        "category",
        "images",
        "sku",
        "characteristics",
        "rating_average",
        "rating_count",
    }
    assert set(components["ProductSkuResponse"]["properties"]) == {
        "id",
        "sku",
        "net_quantity",
        "net_unit",
        "price",
        "available",
        "is_active",
        "max_quantity",
    }
    assert set(components["ProductImageResponse"]["properties"]) == {
        "id",
        "url",
        "alt",
        "is_primary",
    }


def test_openapi_exposes_required_numeric_rating_fields_in_both_public_product_models() -> None:
    components = create_app().openapi()["components"]["schemas"]
    for name in ("ProductSummaryResponse", "ProductDetailResponse"):
        model = components[name]
        assert {"rating_average", "rating_count"} <= set(model["required"])
        average = model["properties"]["rating_average"]
        assert {"type": "null"} in average["anyOf"]
        number = next(option for option in average["anyOf"] if option["type"] == "number")
        assert number["minimum"] == 1 and number["maximum"] == 5
        assert number["multipleOf"] == 0.1
        count = model["properties"]["rating_count"]
        assert count["type"] == "integer"
        assert count["minimum"] == 0 and count["maximum"] == 2**53 - 1
    for name in ("ProductFiltersResponse", "ProductSkuResponse"):
        assert not {"rating_average", "rating_count"} & set(components[name]["properties"])


@pytest.mark.parametrize(
    ("average", "count"),
    [(None, 0), (1, 1), (5, 1), (4.3, 4), (Decimal("4.3"), 4), (4, 2**53 - 1)],
)
def test_rating_response_serializes_a_valid_pair_as_numbers(
    average: float | Decimal | None, count: int
) -> None:
    response = ProductRatingResponse.model_validate(
        {"rating_average": average, "rating_count": count}
    ).model_dump(mode="json")
    assert response == {
        "rating_average": float(average) if average is not None else None,
        "rating_count": count,
    }
    if average is not None:
        assert type(response["rating_average"]) in (int, float)
    assert type(response["rating_count"]) is int


@pytest.mark.parametrize(
    "fields",
    [
        {"rating_count": 0},
        {"rating_average": None},
        {"rating_average": None, "rating_count": 1},
        {"rating_average": 4, "rating_count": 0},
        {"rating_average": 0, "rating_count": 1},
        {"rating_average": 6, "rating_count": 1},
        {"rating_average": 4.25, "rating_count": 4},
        {"rating_average": "4.3", "rating_count": 4},
        {"rating_average": True, "rating_count": 1},
        {"rating_average": float("nan"), "rating_count": 1},
        {"rating_average": float("inf"), "rating_count": 1},
        {"rating_average": None, "rating_count": -1},
        {"rating_average": 4, "rating_count": 1.5},
        {"rating_average": 4, "rating_count": True},
        {"rating_average": 4, "rating_count": "1"},
        {"rating_average": 4, "rating_count": 2**53},
    ],
)
def test_rating_response_rejects_missing_invalid_or_inconsistent_values(
    fields: dict[str, object],
) -> None:
    with pytest.raises(ValidationError):
        ProductRatingResponse.model_validate(fields)
