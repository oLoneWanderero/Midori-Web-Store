"""Independent process liveness and PostgreSQL readiness checks."""

import logging
from typing import Annotated

from fastapi import APIRouter, Depends, Response, status
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.db.session import get_session
from app.schemas.health import HealthResponse

logger = logging.getLogger("midori.health")
router = APIRouter(prefix="/health", tags=["Health"])


@router.get(
    "/live",
    response_model=HealthResponse,
    summary="Check that the API process responds",
    operation_id="health_live",
)
async def live(response: Response) -> HealthResponse:
    response.headers["Cache-Control"] = "no-store"
    return HealthResponse(status="ok")


@router.get(
    "/ready",
    response_model=HealthResponse,
    summary="Check that PostgreSQL is reachable",
    operation_id="health_ready",
    responses={
        status.HTTP_503_SERVICE_UNAVAILABLE: {
            "model": HealthResponse,
            "description": "The database connection is unavailable",
        },
    },
)
def ready(
    response: Response,
    session: Annotated[Session, Depends(get_session)],
) -> HealthResponse:
    response.headers["Cache-Control"] = "no-store"
    try:
        session.scalar(text("SELECT 1"))
    except SQLAlchemyError as error:
        logger.warning(
            "Database readiness check failed",
            extra={"event": "database_unavailable", "exception_type": type(error).__name__},
        )
        response.status_code = status.HTTP_503_SERVICE_UNAVAILABLE
        return HealthResponse(status="unavailable")
    return HealthResponse(status="ok")
