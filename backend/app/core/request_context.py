"""Server-generated request identifiers for responses and operational logs."""

from contextvars import ContextVar
from uuid import uuid4

from starlette.requests import Request

REQUEST_ID_HEADER = "X-Request-ID"
request_id_context: ContextVar[str | None] = ContextVar("request_id", default=None)


def get_request_id(request: Request) -> str:
    value: object = getattr(request.state, "request_id", None)
    if not isinstance(value, str):
        value = str(uuid4())
        request.state.request_id = value
    return value
