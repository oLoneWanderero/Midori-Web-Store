"""Public error envelope shared by all API failures."""

from uuid import UUID

from pydantic import BaseModel, JsonValue


class ErrorInfo(BaseModel):
    code: str
    message: str
    details: dict[str, JsonValue]


class ErrorResponse(BaseModel):
    error: ErrorInfo
    request_id: UUID
