"""Review input validation and Swagger expose exactly the implemented operations."""

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.main import create_app
from app.schemas.product_review import ReviewCreateRequest


@pytest.mark.parametrize("rating", [1, 2, 3, 4, 5])
def test_create_accepts_only_the_five_integer_ratings(rating: int) -> None:
    assert ReviewCreateRequest.model_validate({"rating": rating}).rating == rating


@pytest.mark.parametrize("rating", [0, 6, -1, True, False, "5", 4.0, 4.5, None, [], {}])
def test_create_rejects_invalid_rating_types_and_values(rating: object) -> None:
    with pytest.raises(ValidationError):
        ReviewCreateRequest.model_validate({"rating": rating})


@pytest.mark.parametrize(
    ("comment", "expected"),
    [
        (None, None),
        ("", None),
        (" \t\r\n\u2003", None),
        ("  Один\r\nдва\rтри  ", "Один\nдва\nтри"),
        ("  " + "🍵" * 2000 + " \r\n", "🍵" * 2000),
        ("a\r\n" * 1000, "a\n" * 999 + "a"),
        ("<script>alert(1)</script> **чай**", "<script>alert(1)</script> **чай**"),
    ],
    ids=["null", "empty", "whitespace", "line-endings", "emoji-limit", "long-crlf", "plain-html"],
)
def test_create_normalizes_plain_text_before_counting_code_points(
    comment: object, expected: str | None
) -> None:
    assert ReviewCreateRequest.model_validate({"rating": 5, "comment": comment}).comment == expected


@pytest.mark.parametrize(
    "comment",
    [False, 123, [], {}, "🍵" * 2001, "a\x00b", "\ud800", "\udfff"],
    ids=[
        "boolean",
        "number",
        "array",
        "object",
        "too-long",
        "nul",
        "high-surrogate",
        "low-surrogate",
    ],
)
def test_create_rejects_non_text_oversized_or_unstorable_comment(comment: object) -> None:
    with pytest.raises(ValidationError):
        ReviewCreateRequest.model_validate({"rating": 5, "comment": comment})


def test_create_requires_rating_and_defaults_comment_to_null() -> None:
    with pytest.raises(ValidationError):
        ReviewCreateRequest.model_validate({"comment": "чай"})
    assert ReviewCreateRequest.model_validate({"rating": 5}).comment is None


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


def test_openapi_declares_implemented_operations_and_separate_response_fields() -> None:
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
        assert set(paths[path]) == (
            {"get", "post"} if path == "/api/v1/products/{product_id}/reviews" else {"get"}
        )
        operation = paths[path]["get"]
        assert operation["operationId"] == operation_id
        assert {item["name"] for item in operation["parameters"]} == parameters
        assert "requestBody" not in operation
        assert "200" in operation["responses"] and "422" in operation["responses"]
    models = schema["components"]["schemas"]
    create = paths["/api/v1/products/{product_id}/reviews"]["post"]
    assert create["operationId"] == "product_reviews_create"
    assert {param["name"] for param in create["parameters"]} == {"product_id"}
    assert create["requestBody"]["content"]["application/json"]["schema"]["$ref"].endswith(
        "/ReviewCreateRequest"
    )
    assert create["responses"]["201"]["content"]["application/json"]["schema"]["$ref"].endswith(
        "/OwnReviewResponse"
    )
    assert {"201", "401", "403", "404", "409", "422"} <= set(create["responses"])
    request = models["ReviewCreateRequest"]
    assert set(request["properties"]) == {"rating", "comment"}
    assert request["required"] == ["rating"]
    assert request["additionalProperties"] is False
    assert request["properties"]["rating"]["type"] == "integer"
    assert request["properties"]["rating"]["minimum"] == 1
    assert request["properties"]["rating"]["maximum"] == 5
    assert {"type": "string", "maxLength": 2000} in request["properties"]["comment"]["anyOf"]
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
