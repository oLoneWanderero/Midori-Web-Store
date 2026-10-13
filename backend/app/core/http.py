"""Apply browser access policy outside the application's error handlers."""

from fastapi import FastAPI
from starlette.middleware.cors import CORSMiddleware
from starlette.middleware.trustedhost import TrustedHostMiddleware
from starlette.types import ASGIApp

from app.core.account_headers import AccountHeadersMiddleware
from app.core.config import Settings
from app.core.csrf import CSRF_HEADER
from app.core.csrf_middleware import CsrfMiddleware
from app.core.order_tracking_headers import OrderTrackingHeadersMiddleware
from app.core.request_context import REQUEST_ID_HEADER
from app.core.request_logging import RequestLoggingMiddleware


class Application(FastAPI):
    def build_middleware_stack(self) -> ASGIApp:
        settings: Settings = self.state.settings
        # CORS must wrap ServerErrorMiddleware so browser clients can also read 500 responses.
        browser_app = CORSMiddleware(
            CsrfMiddleware(super().build_middleware_stack(), settings),
            allow_origins=settings.cors_origins,
            allow_credentials=True,
            allow_methods=("GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"),
            allow_headers=("Content-Type", CSRF_HEADER, "Idempotency-Key", REQUEST_ID_HEADER),
            expose_headers=(REQUEST_ID_HEADER, "Retry-After"),
        )
        trusted_app = TrustedHostMiddleware(
            browser_app,
            allowed_hosts=settings.trusted_hosts,
            www_redirect=False,
        )
        return RequestLoggingMiddleware(
            AccountHeadersMiddleware(OrderTrackingHeadersMiddleware(trusted_app))
        )
