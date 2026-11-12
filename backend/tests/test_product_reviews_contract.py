"""Review parameter validation and Swagger expose exactly the implemented read contract."""

import pytest
from fastapi.testclient import TestClient

from app.main import create_app


@pytest.mark.parametrize(
    "product_id", ["0", "-1", "1.0", "1e1", "true", "9007199254740992", "private-value"]
)
def test_invalid_public_product_ids_fail_before_database_access(product_id: str) -> None:
    with TestClient(create_app(), raise_server_exceptions=False) as client:
        response = client.get(f"/api/v1/products/{product_id}/reviews")
    assert response.status_code == 422, response.text
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"
    assert "private-" not in response.text


@pytest.mark.parametrize(
    "params",
    [
        {"page": "0"},
        {"page": "-1"},
        {"page": "1.0"},
        {"page": "1e1"},
        {"page": "true"},
        {"page": "9007199254740992"},
        {"page_size": "0"},
        {"page_size": "101"},
        {"page_size": "1.0"},
        {"page_size": "true"},
        {"page_size": "1e1"},
        {"user_id": "99"},
        {"is_hidden": "true"},
        {"private-field": "private-value"},
    ],
)
def test_invalid_public_query_parameters_fail_safely_without_database(
    params: dict[str, str],
) -> None:
    with TestClient(create_app(), raise_server_exceptions=False) as client:
        response = client.get("/api/v1/products/1/reviews", params=params)
    assert response.status_code == 422, response.text
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"
    assert response.json()["request_id"] == response.headers["X-Request-ID"]
    assert response.headers["Cache-Control"] == "no-store"
    assert "private-" not in response.text


def test_openapi_declares_only_read_operations_and_separate_response_fields() -> None:
    schema = create_app().openapi()
    paths = schema["paths"]
    cases = [
        (
            "/api/v1/products/{product_id}/reviews",
            "product_reviews_list",
            {"product_id", "page", "page_size"},
        ),
        ("/api/v1/products/{product_id}/reviews/me", "product_reviews_own", {"product_id"}),
        (
            "/api/v1/admin/reviews",
            "admin_reviews_list",
            {"page", "page_size", "product_id", "is_hidden"},
        ),
        ("/api/v1/admin/reviews/{review_id}", "admin_reviews_detail", {"review_id"}),
    ]
    for path, operation_id, parameters in cases:
        assert set(paths[path]) == {"get"}
        operation = paths[path]["get"]
        assert operation["operationId"] == operation_id
        assert {item["name"] for item in operation["parameters"]} == parameters
        assert "requestBody" not in operation
        assert "200" in operation["responses"] and "422" in operation["responses"]
    models = schema["components"]["schemas"]
    assert set(models["PublicReviewResponse"]["properties"]) == {
        "id",
        "rating",
        "comment",
        "author_name",
        "created_at",
        "updated_at",
    }
    assert set(models["OwnReviewResponse"]["properties"]) == {
        "id",
        "rating",
        "comment",
        "author_name",
        "created_at",
        "updated_at",
        "product_id",
        "version",
        "is_hidden",
        "hidden_reason",
    }
    assert set(models["AdminReviewResponse"]["properties"]) == {
        "id",
        "rating",
        "comment",
        "author_name",
        "created_at",
        "updated_at",
        "product_id",
        "version",
        "is_hidden",
        "hidden_reason",
        "author_id",
        "product_name",
        "product_slug",
        "hidden_at",
        "hidden_by",
    }
