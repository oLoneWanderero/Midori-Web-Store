"""Reject unsafe HTTP requests before reading their body or running an endpoint."""

from starlette.requests import Request
from starlette.types import ASGIApp, Receive, Scope, Send

from app.core.config import Settings
from app.core.csrf import SAFE_METHODS, verify_csrf
from app.core.errors import ApiError, error_response


class CsrfMiddleware:
    def __init__(self, app: ASGIApp, settings: Settings) -> None:
        self.app = app
        self.settings = settings

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http" and scope["method"] not in SAFE_METHODS:
            request = Request(scope)
            try:
                verify_csrf(request, self.settings)
            except ApiError as error:
                response = error_response(request, error.status_code, error.code, error.message)
                await response(scope, receive, send)
                return
        await self.app(scope, receive, send)
