"""Log request results without recording user-controlled URLs or request content."""

import logging
from time import perf_counter
from uuid import uuid4

from starlette.datastructures import MutableHeaders
from starlette.routing import Route
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.core.request_context import REQUEST_ID_HEADER, request_id_context

logger = logging.getLogger("midori.requests")
HTTP_METHODS = {"GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "TRACE", "CONNECT"}


class RequestLoggingMiddleware:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        started_at = perf_counter()
        request_id = str(uuid4())
        scope.setdefault("state", {})["request_id"] = request_id
        context_token = request_id_context.set(request_id)
        status = 500
        exception_type: str | None = None

        async def capture_status(message: Message) -> None:
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
                MutableHeaders(scope=message)[REQUEST_ID_HEADER] = request_id
            await send(message)

        try:
            await self.app(scope, receive, capture_status)
        except Exception as error:
            exception_type = type(error).__name__
            raise
        finally:
            route = scope.get("route")
            method = scope["method"]
            try:
                logger.log(
                    logging.ERROR if exception_type or status >= 500 else logging.INFO,
                    "HTTP request processed",
                    extra={
                        "event": "request_failed" if exception_type else "request_completed",
                        "method": method if method in HTTP_METHODS else "OTHER",
                        "route": route.path if isinstance(route, Route) else None,
                        "status": status,
                        "duration_ms": round((perf_counter() - started_at) * 1000, 2),
                        "exception_type": exception_type,
                        "request_id": request_id,
                    },
                )
            finally:
                request_id_context.reset(context_token)
