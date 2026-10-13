"""Bound streamed request bodies before any multipart parser creates temporary files."""

from typing import Any

import pytest
from starlette.types import Message

from app.core.config import Settings
from app.core.upload_limit import UploadLimitMiddleware


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"


@pytest.mark.anyio
@pytest.mark.parametrize("declared", [True, False])
async def test_oversized_upload_is_rejected_before_endpoint_or_parser(declared: bool) -> None:
    messages: list[Message] = []
    called = False

    async def app(*args: Any) -> None:
        nonlocal called
        called = True

    settings = Settings(max_upload_size=1)
    middleware = UploadLimitMiddleware(app, settings)
    scope: dict[str, Any] = {
        "type": "http",
        "method": "POST",
        "path": "/api/v1/staff/products/1/images",
        "headers": [],
        "query_string": b"",
    }
    if declared:
        scope["headers"] = [(b"content-length", str(middleware.limit + 1).encode())]

    async def receive() -> Message:
        return {"type": "http.request", "body": b"x" * (middleware.limit + 1), "more_body": False}

    async def send(message: Message) -> None:
        messages.append(message)

    await middleware(scope, receive, send)
    assert not called
    assert messages[0]["status"] == 413
    assert b"UPLOAD_TOO_LARGE" in messages[1]["body"]


@pytest.mark.anyio
async def test_bounded_chunks_are_replayed_unchanged() -> None:
    received = bytearray()
    pieces = iter([b"first", b"second", b"third"])

    async def app(scope: Any, receive: Any, send: Any) -> None:
        while True:
            message = await receive()
            received.extend(message["body"])
            if not message["more_body"]:
                break

    async def receive() -> Message:
        piece = next(pieces)
        return {"type": "http.request", "body": piece, "more_body": piece != b"third"}

    async def send(message: Message) -> None:
        pass

    middleware = UploadLimitMiddleware(app, Settings())
    await middleware(
        {
            "type": "http",
            "method": "POST",
            "path": "/api/v1/staff/products/1/images",
            "headers": [],
        },
        receive,
        send,
    )
    assert received == b"firstsecondthird"
