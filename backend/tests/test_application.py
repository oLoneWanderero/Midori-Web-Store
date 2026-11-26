import json
import logging
from collections.abc import Callable

import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.core.logging import JsonFormatter
from app.main import create_app


def request_entries(caplog: pytest.LogCaptureFixture) -> list[dict[str, object]]:
    return [
        json.loads(JsonFormatter().format(record))
        for record in caplog.records
        if record.name == "midori.requests"
    ]


def test_development_docs_and_schema() -> None:
    with TestClient(create_app(Settings())) as client:
        docs = client.get("/docs")
        assert docs.status_code == 200
        assert "requestInterceptor: prepareCsrf" in docs.text
        schema = client.get("/openapi.json").json()
        assert schema["info"]["title"] == "Midori API"
        assert set(schema["paths"]) == {
            "/api/v1/health/live",
            "/api/v1/health/ready",
            "/api/v1/auth/csrf",
            "/api/v1/auth/register",
            "/api/v1/auth/email-verification/request",
            "/api/v1/auth/email-verification/confirm",
            "/api/v1/auth/password-reset/request",
            "/api/v1/auth/password-reset/confirm",
            "/api/v1/auth/login",
            "/api/v1/auth/me",
            "/api/v1/auth/logout",
            "/api/v1/auth/logout-all",
            "/api/v1/me",
            "/api/v1/me/orders",
            "/api/v1/me/orders/{order_id}",
            "/api/v1/me/orders/{order_id}/cancel",
            "/api/v1/admin/categories",
            "/api/v1/admin/categories/{category_id}",
            "/api/v1/admin/categories/{category_id}/archive",
            "/api/v1/admin/categories/{category_id}/restore",
            "/api/v1/admin/users",
            "/api/v1/admin/users/{user_id}/role",
            "/api/v1/admin/users/{user_id}/block",
            "/api/v1/admin/users/{user_id}/unblock",
            "/api/v1/staff/orders",
            "/api/v1/staff/orders/{order_id}",
            "/api/v1/staff/orders/{order_id}/start-assembling",
            "/api/v1/staff/orders/{order_id}/mark-ready",
            "/api/v1/staff/orders/{order_id}/complete",
            "/api/v1/staff/orders/{order_id}/cancel",
            "/api/v1/staff/catalog/options",
            "/api/v1/staff/products",
            "/api/v1/staff/products/{product_id}",
            "/api/v1/staff/products/{product_id}/publish",
            "/api/v1/staff/products/{product_id}/archive",
            "/api/v1/staff/products/{product_id}/restore",
            "/api/v1/staff/products/{product_id}/images",
            "/api/v1/staff/products/{product_id}/images/order",
            "/api/v1/staff/products/{product_id}/images/{image_id}",
            "/api/v1/staff/brands",
            "/api/v1/staff/brands/{brand_id}",
            "/api/v1/staff/brands/{brand_id}/archive",
            "/api/v1/staff/brands/{brand_id}/restore",
            "/api/v1/staff/inventory",
            "/api/v1/staff/inventory/{sku_id}",
            "/api/v1/staff/inventory/{sku_id}/movements",
            "/api/v1/staff/inventory/{sku_id}/receive",
            "/api/v1/staff/inventory/{sku_id}/write-off",
            "/api/v1/staff/inventory/{sku_id}/adjust",
            "/uploads/{filename}",
            "/api/v1/categories",
            "/api/v1/products",
            "/api/v1/products/filters",
            "/api/v1/products/{slug}",
            "/api/v1/products/{product_id}/reviews",
            "/api/v1/products/{product_id}/reviews/me",
            "/api/v1/reviews/{review_id}",
            "/api/v1/admin/reviews",
            "/api/v1/admin/reviews/{review_id}",
            "/api/v1/admin/reviews/{review_id}/hide",
            "/api/v1/admin/reviews/{review_id}/restore",
            "/api/v1/cart",
            "/api/v1/cart/items",
            "/api/v1/cart/items/{sku_id}",
            "/api/v1/checkout/preview",
            "/api/v1/orders",
            "/api/v1/orders/public/{public_id}",
        }
        assert client.get("/").status_code == 404


def test_docs_configuration_supports_proxy_prefix_and_custom_cookie() -> None:
    app = create_app(Settings(csrf_cookie_name="custom_csrf"))
    with TestClient(app, root_path="/midori") as client:
        docs = client.get("/docs")
    assert docs.status_code == 200
    assert '"openapiUrl": "/midori/openapi.json"' in docs.text
    assert '"csrfUrl": "/midori/api/v1/auth/csrf"' in docs.text
    assert '"csrfCookieName": "custom_csrf"' in docs.text


def test_docs_configuration_cannot_close_the_script_element() -> None:
    app = create_app(Settings())
    with TestClient(app, root_path="/</script><script>unexpected()</script>") as client:
        docs = client.get("/docs")
    assert "<script>unexpected()" not in docs.text
    assert "\\u003c/script\\u003e" in docs.text


def test_production_disables_docs_and_debug() -> None:
    app = create_app(Settings(environment="production"))
    assert not app.debug
    with TestClient(app) as client:
        for path in ("/docs", "/redoc", "/openapi.json"):
            assert client.get(path).status_code == 404


def test_lifespan_logs_start_and_stop(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.INFO, logger="midori.application")
    with TestClient(create_app(Settings(environment="test"))):
        pass
    events = [json.loads(JsonFormatter().format(record)) for record in caplog.records]
    assert [entry["event"] for entry in events] == [
        "application_started",
        "application_stopped",
    ]
    assert all(entry["environment"] == "test" for entry in events)


def test_request_log_uses_route_template_and_omits_private_data(
    caplog: pytest.LogCaptureFixture,
    mutation_headers: Callable[[TestClient], dict[str, str]],
) -> None:
    app = create_app(Settings())

    @app.post("/orders/{order_id}")
    def sample_order(order_id: str) -> dict[str, str]:
        return {"id": order_id}

    caplog.set_level(logging.INFO, logger="midori.requests")
    with TestClient(app) as client:
        headers = mutation_headers(client)
        caplog.clear()
        client.cookies.set("session", "private-cookie")
        response = client.post(
            "/orders/private-order-token?email=private-email@example.com",
            json={"phone": "private-phone", "password": "private-password"},
            headers={**headers, "Authorization": "Bearer private-auth"},
        )
    assert response.status_code == 200
    entries = request_entries(caplog)
    assert len(entries) == 1
    assert entries[0]["route"] == "/orders/{order_id}"
    assert entries[0]["method"] == "POST"
    assert entries[0]["status"] == 200
    duration = entries[0]["duration_ms"]
    assert isinstance(duration, (float, int)) and duration >= 0
    assert "private-" not in json.dumps(entries)


def test_unmatched_route_is_not_logged(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.INFO, logger="midori.requests")
    with TestClient(create_app(Settings())) as client:
        assert client.get("/private-token?phone=private-phone").status_code == 404
    entries = request_entries(caplog)
    assert entries[0]["route"] is None
    assert entries[0]["status"] == 404
    assert "private-" not in json.dumps(entries)


def test_exception_log_omits_exception_message_and_traceback(
    caplog: pytest.LogCaptureFixture,
) -> None:
    app = create_app(Settings())

    @app.get("/failure/{token}")
    def failure(token: str) -> None:
        raise ValueError(f"private-email@example.com: {token}")

    caplog.set_level(logging.INFO, logger="midori.requests")
    with TestClient(app, raise_server_exceptions=False) as client:
        response = client.get("/failure/private-token")
    assert response.status_code == 500
    assert response.json()["error"]["code"] == "INTERNAL_ERROR"
    entries = request_entries(caplog)
    assert entries[0]["event"] == "request_failed"
    assert entries[0]["exception_type"] == "ValueError"
    assert entries[0]["status"] == 500
    assert "private-" not in json.dumps(entries)


def test_validation_log_omits_invalid_payload(
    caplog: pytest.LogCaptureFixture,
    mutation_headers: Callable[[TestClient], dict[str, str]],
) -> None:
    app = create_app(Settings())

    @app.post("/quantity")
    def quantity(value: int) -> dict[str, int]:
        return {"value": value}

    caplog.set_level(logging.INFO, logger="midori.requests")
    with TestClient(app) as client:
        headers = mutation_headers(client)
        caplog.clear()
        assert client.post("/quantity?value=private-secret", headers=headers).status_code == 422
    entries = request_entries(caplog)
    assert entries[0]["status"] == 422
    assert "private-secret" not in json.dumps(entries)
