"""Public failures remain consistent, correlated and free of private input."""

import asyncio
import json
import logging
from collections.abc import AsyncIterator, Callable
from typing import Annotated
from uuid import UUID

import pytest
from fastapi import Cookie, Depends, FastAPI, Header, HTTPException, Query
from fastapi.testclient import TestClient
from httpx2 import ASGITransport, AsyncClient
from pydantic import BaseModel, ConfigDict, Field, field_validator
from starlette.responses import StreamingResponse

from app.core.config import Settings
from app.core.errors import ApiError
from app.core.logging import JsonFormatter
from app.core.request_context import request_id_context
from app.main import create_app


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid")
    quantity: Annotated[int, Field(gt=0)]
    password: Annotated[str, Field(min_length=8, max_length=20)]
    attributes: dict[str, int] = Field(default_factory=dict)

    @field_validator("quantity")
    @classmethod
    def reject_quantity(cls, value: int) -> int:
        if value == 13:
            raise ValueError("private-validation-context")
        return value


@pytest.fixture
def app() -> FastAPI:
    return create_app(Settings(environment="test"))


def test_successful_requests_get_distinct_server_ids(app: FastAPI) -> None:
    with TestClient(app) as client:
        first = client.get("/api/v1/health/live", headers={"X-Request-ID": "private-spoofed-id"})
        second = client.get("/api/v1/health/live")
    assert first.json() == second.json() == {"status": "ok"}
    ids = [UUID(response.headers["X-Request-ID"]) for response in (first, second)]
    assert ids[0] != ids[1]
    assert all(value.version == 4 for value in ids)


@pytest.mark.parametrize(
    ("status", "code"),
    [
        (400, "BAD_REQUEST"),
        (401, "AUTH_REQUIRED"),
        (403, "FORBIDDEN"),
        (404, "NOT_FOUND"),
        (405, "METHOD_NOT_ALLOWED"),
        (409, "CONFLICT"),
        (422, "VALIDATION_ERROR"),
        (429, "RATE_LIMITED"),
        (500, "INTERNAL_ERROR"),
        (503, "UNAVAILABLE"),
        (418, "HTTP_ERROR"),
        (502, "INTERNAL_ERROR"),
    ],
)
def test_http_errors_have_safe_json_and_preserve_headers(
    app: FastAPI, status: int, code: str
) -> None:
    @app.get("/reject")
    def reject() -> None:
        raise HTTPException(
            status,
            detail={"secret": "private-http-detail"},
            headers={"Retry-After": "30", "WWW-Authenticate": "Bearer"},
        )

    with TestClient(app) as client:
        response = client.get("/reject")
    body = response.json()
    assert response.status_code == status
    assert set(body) == {"error", "request_id"}
    assert set(body["error"]) == {"code", "message", "details"}
    assert body["error"]["code"] == code
    assert body["error"]["details"] == {}
    assert body["error"]["message"]
    assert body["request_id"] == response.headers["X-Request-ID"]
    assert response.headers["Cache-Control"] == "no-store"
    assert response.headers["Retry-After"] == "30"
    assert response.headers["WWW-Authenticate"] == "Bearer"
    assert "private-" not in response.text


def test_framework_404_405_and_head_use_the_contract(
    app: FastAPI, mutation_headers: Callable[[TestClient], dict[str, str]]
) -> None:
    with TestClient(app) as client:
        missing = client.get("/missing/private-token")
        wrong_method = client.post("/api/v1/health/live", headers=mutation_headers(client))
        head = client.head("/missing")
    assert missing.status_code == 404
    assert missing.json()["error"]["code"] == "NOT_FOUND"
    assert wrong_method.status_code == 405
    assert wrong_method.json()["error"]["code"] == "METHOD_NOT_ALLOWED"
    assert "GET" in wrong_method.headers["Allow"]
    assert head.status_code == 404 and head.content == b""
    assert UUID(head.headers["X-Request-ID"]).version == 4


def test_domain_error_returns_explicit_public_fields(
    app: FastAPI, mutation_headers: Callable[[TestClient], dict[str, str]]
) -> None:
    @app.post("/conflict")
    def conflict() -> None:
        raise ApiError(
            409,
            "STOCK_CONFLICT",
            "Недостаточно товара.",
            details={"fields": {"quantity": "INVALID"}},
            headers={"X-Request-ID": "spoof", "Cache-Control": "public"},
        )

    with TestClient(app) as client:
        response = client.post("/conflict", headers=mutation_headers(client))
    assert response.status_code == 409
    assert response.json() == {
        "error": {
            "code": "STOCK_CONFLICT",
            "message": "Недостаточно товара.",
            "details": {"fields": {"quantity": "INVALID"}},
        },
        "request_id": response.headers["X-Request-ID"],
    }
    assert UUID(response.headers["X-Request-ID"]).version == 4
    assert response.headers["Cache-Control"] == "no-store"


@pytest.mark.parametrize(
    ("payload", "fields"),
    [
        ({}, {"quantity": "REQUIRED", "password": "REQUIRED"}),
        (
            {"quantity": "private-input", "password": "private"},
            {"quantity": "INVALID", "password": "TOO_SHORT"},
        ),
        ({"quantity": 13, "password": "private-password"}, {"quantity": "INVALID"}),
        ({"quantity": 1, "password": "private-password-too-long"}, {"password": "TOO_LONG"}),
        ({"quantity": 1, "password": "private-password", "private-key": "private-value"}, {}),
        (
            {"quantity": 1, "password": "private-password", "attributes": {"private-key": "bad"}},
            {"attributes": "INVALID"},
        ),
    ],
)
def test_validation_only_returns_declared_fields_and_safe_codes(
    app: FastAPI,
    payload: dict[str, object],
    fields: dict[str, str],
    caplog: pytest.LogCaptureFixture,
    mutation_headers: Callable[[TestClient], dict[str, str]],
) -> None:
    @app.post("/input")
    def input_route(value: Input) -> Input:
        return value

    caplog.set_level(logging.INFO)
    with TestClient(app) as client:
        response = client.post("/input", json=payload, headers=mutation_headers(client))
    body = response.json()
    assert response.status_code == 422
    assert body["error"]["code"] == "VALIDATION_ERROR"
    assert body["error"]["details"] == {"fields": fields}
    assert body["request_id"] == response.headers["X-Request-ID"]
    logs = "\n".join(JsonFormatter().format(record) for record in caplog.records)
    assert "private-" not in response.text + logs


def test_query_path_header_cookie_and_dependency_validation(app: FastAPI) -> None:
    def dependency(page: Annotated[int, Query()]) -> int:
        return page

    @app.get("/parameters/{number}")
    def parameters(
        number: int,
        count: Annotated[int, Header()],
        session: Annotated[int, Cookie()],
        page: Annotated[int, Depends(dependency)],
    ) -> int:
        return number + count + session + page

    with TestClient(app) as client:
        response = client.get(
            "/parameters/private-id?page=private-page",
            headers={"count": "private-header", "Cookie": "session=private-cookie"},
        )
    assert response.status_code == 422
    assert response.json()["error"]["details"] == {
        "fields": dict.fromkeys(["number", "count", "session", "page"], "INVALID")
    }
    assert "private-" not in response.text


def test_malformed_json_does_not_echo_body_or_parser_context(
    app: FastAPI, mutation_headers: Callable[[TestClient], dict[str, str]]
) -> None:
    @app.post("/json")
    def json_route(value: Input) -> Input:
        return value

    with TestClient(app) as client:
        response = client.post(
            "/json",
            content='{"password": "private-password",',
            headers={**mutation_headers(client), "Content-Type": "application/json"},
        )
    assert response.status_code == 422
    assert response.json()["error"]["details"] == {"fields": {}}
    assert "private-" not in response.text


@pytest.mark.parametrize("environment", ["development", "production"])
@pytest.mark.parametrize("response_failure", [False, True])
def test_internal_failures_are_safe_and_correlated(
    environment: str, response_failure: bool, caplog: pytest.LogCaptureFixture
) -> None:
    app = create_app(Settings(environment=environment))

    @app.get("/failure/{token}", response_model=int)
    def failure(token: str) -> str:
        if response_failure:
            return "private-invalid-response"
        raise ValueError(f"private-exception: {token}")

    caplog.set_level(logging.INFO)
    with TestClient(app, raise_server_exceptions=False) as client:
        response = client.get("/failure/private-token", headers={"X-Request-ID": "private-id"})
    assert response.status_code == 500
    assert response.json()["error"]["code"] == "INTERNAL_ERROR"
    assert response.json()["error"]["details"] == {}
    request_id = response.headers["X-Request-ID"]
    assert UUID(request_id).version == 4
    assert response.json()["request_id"] == request_id
    entries = [json.loads(JsonFormatter().format(record)) for record in caplog.records]
    failures = [entry for entry in entries if entry["event"] == "request_failed"]
    assert len(failures) == 1
    assert failures[0]["request_id"] == request_id
    assert failures[0]["status"] == 500
    assert failures[0]["exception_type"] == (
        "ResponseValidationError" if response_failure else "ValueError"
    )
    assert "private-" not in response.text + json.dumps(entries)


def test_concurrent_requests_keep_separate_ids_and_reset_context(app: FastAPI) -> None:
    async def run() -> None:
        arrived = 0
        release = asyncio.Event()

        @app.get("/concurrent/{number}")
        async def concurrent(number: int) -> dict[str, str | None]:
            nonlocal arrived
            arrived += 1
            if arrived == 4:
                release.set()
            await asyncio.wait_for(release.wait(), timeout=5)
            return {"id": request_id_context.get()}

        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://localhost"
        ) as client:
            responses = await asyncio.gather(*(client.get(f"/concurrent/{n}") for n in range(4)))
        assert len({response.headers["X-Request-ID"] for response in responses}) == 4
        assert all(response.status_code == 200 for response in responses)
        assert all(
            response.json()["id"] == response.headers["X-Request-ID"] for response in responses
        )
        assert request_id_context.get() is None

    asyncio.run(run())


def test_streaming_failure_does_not_start_a_second_response(app: FastAPI) -> None:
    @app.get("/stream")
    def stream() -> StreamingResponse:
        async def chunks() -> AsyncIterator[bytes]:
            yield b"started"
            raise ValueError("private-stream-error")

        return StreamingResponse(chunks())

    with TestClient(app, raise_server_exceptions=False) as client:
        response = client.get("/stream")
    assert response.status_code == 200
    assert UUID(response.headers["X-Request-ID"]).version == 4
    assert "private-" not in response.text


def test_openapi_documents_public_errors_including_validation(app: FastAPI) -> None:
    @app.post("/schema")
    def schema_route(value: Input) -> Input:
        return value

    schema = app.openapi()
    responses = schema["paths"]["/schema"]["post"]["responses"]
    for status in ("4XX", "422", "500"):
        assert responses[status]["content"]["application/json"]["schema"] == {
            "$ref": "#/components/schemas/ErrorResponse"
        }
        assert responses[status]["headers"]["X-Request-ID"]["schema"]["format"] == "uuid"
    assert "HTTPValidationError" not in schema["components"]["schemas"]
    assert set(schema["components"]["schemas"]["ErrorInfo"]["required"]) == {
        "code",
        "message",
        "details",
    }
