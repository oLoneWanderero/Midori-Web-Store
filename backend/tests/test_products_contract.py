"""Query validation rejects invalid requests before any database connection."""

import pytest
from fastapi.testclient import TestClient

from app.main import create_app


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
