"""Bound upload bodies before multipart parsing, including chunked requests."""

import re
from tempfile import SpooledTemporaryFile

from starlette.requests import Request
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.core.config import Settings
from app.core.errors import error_response


class UploadLimitMiddleware:
    def __init__(self, app: ASGIApp, settings: Settings) -> None:
        self.app = app
        self.limit = 8 * settings.max_upload_size + 128 * 1024

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if not (
            scope["type"] == "http"
            and scope["method"] == "POST"
            and re.fullmatch(r"/api/v1/staff/products/[^/]+/images", scope["path"])
        ):
            await self.app(scope, receive, send)
            return
        request = Request(scope)
        length = request.headers.get("content-length")
        if length is not None and (not length.isascii() or not length.isdecimal()):
            await error_response(request, 400, "BAD_REQUEST", "Некорректный запрос.")(
                scope, receive, send
            )
            return
        if length is not None and (len(length) > 12 or int(length) > self.limit):
            await self.reject(request, receive, send)
            return
        # Spool before parsing: an interrupted request cannot leave partial multipart files.
        with SpooledTemporaryFile(max_size=1024 * 1024) as body:
            size = 0
            while True:
                message = await receive()
                if message["type"] == "http.disconnect":
                    return
                chunk = message.get("body", b"")
                size += len(chunk)
                if size > self.limit:
                    await self.reject(request, receive, send)
                    return
                body.write(chunk)
                if not message.get("more_body", False):
                    break
            body.seek(0)

            async def replay() -> Message:
                chunk = body.read(64 * 1024)
                return {"type": "http.request", "body": chunk, "more_body": body.tell() < size}

            await self.app(scope, replay, send)

    async def reject(self, request: Request, receive: Receive, send: Send) -> None:
        await error_response(request, 413, "UPLOAD_TOO_LARGE", "Превышен размер загрузки.")(
            request.scope, receive, send
        )
