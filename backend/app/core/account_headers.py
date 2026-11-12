"""Keep all account responses, including errors, private to the current cookie owner."""

from starlette.datastructures import MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send


class AccountHeadersMiddleware:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        path = scope.get("path", "")
        private = scope["type"] == "http" and (
            path == "/api/v1/me"
            or path.startswith(
                ("/api/v1/me/", "/api/v1/staff/", "/api/v1/admin/", "/api/v1/reviews/")
            )
            or (
                path.startswith("/api/v1/products/")
                and (
                    path.rstrip("/").endswith("/reviews/me")
                    or (scope.get("method") == "POST" and path.rstrip("/").endswith("/reviews"))
                )
            )
        )

        async def send_private(message: Message) -> None:
            if private and message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                headers["Cache-Control"] = "no-store"
                vary = headers.get("Vary", "")
                if "cookie" not in {name.strip().lower() for name in vary.split(",")}:
                    headers["Vary"] = f"{vary}, Cookie" if vary else "Cookie"
            await send(message)

        await self.app(scope, receive, send_private)
