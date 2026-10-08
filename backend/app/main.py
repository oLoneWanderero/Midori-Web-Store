"""FastAPI application factory."""

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from starlette.concurrency import run_in_threadpool

from app.api.v1 import router as api_router
from app.core.config import Settings, get_settings
from app.core.errors import error_responses, register_error_handlers
from app.core.request_logging import RequestLoggingMiddleware
from app.db.session import Database

logger = logging.getLogger("midori.application")


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings if settings is not None else get_settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        database = Database.from_settings(settings)
        app.state.database = database
        logger.info(
            "Application started",
            extra={"event": "application_started", "environment": settings.environment},
        )
        try:
            yield
        finally:
            await run_in_threadpool(database.dispose)
            logger.info(
                "Application stopped",
                extra={"event": "application_stopped", "environment": settings.environment},
            )

    app = FastAPI(
        title="Midori API",
        version="0.1.0",
        docs_url="/docs" if settings.docs_enabled else None,
        redoc_url=None,
        openapi_url="/openapi.json" if settings.docs_enabled else None,
        debug=False,
        lifespan=lifespan,
        responses=error_responses(),
    )
    app.state.settings = settings
    register_error_handlers(app)
    app.add_middleware(RequestLoggingMiddleware)
    app.include_router(api_router)
    return app
