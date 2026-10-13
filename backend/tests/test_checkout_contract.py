"""The checkout preview contract reuses the cart DTO and accepts no order inputs."""

from app.core.config import Settings
from app.main import create_app


def test_preview_contract_requires_no_body_and_returns_the_cart_schema() -> None:
    schema = create_app(Settings()).openapi()
    route = schema["paths"]["/api/v1/checkout/preview"]["post"]
    assert route["operationId"] == "checkout_preview"
    assert route["responses"]["200"]["content"]["application/json"]["schema"] == {
        "$ref": "#/components/schemas/CartResponse"
    }
    assert {"401", "403", "422", "500"} <= route["responses"].keys()
    assert route["requestBody"].get("required", False) is False
    request_schema = schema["components"]["schemas"]["CheckoutPreviewRequest"]
    assert request_schema["properties"] == {} and request_schema["additionalProperties"] is False
