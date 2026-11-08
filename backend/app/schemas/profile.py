"""Partial updates accept only the owner's name and email."""

from typing import Self

from pydantic import BaseModel, ConfigDict, field_validator, model_validator
from pydantic.json_schema import SkipJsonSchema

from app.schemas.auth import Email, Name, Password


class ProfileDeleteRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
    password: Password


class ProfileUpdateRequest(BaseModel):
    model_config = ConfigDict(
        extra="forbid", hide_input_in_errors=True, json_schema_extra={"minProperties": 1}
    )
    # Omitted fields remain unchanged; explicit null is rejected by the validator.
    name: Name | SkipJsonSchema[None] = None
    email: Email | SkipJsonSchema[None] = None

    @field_validator("name", "email", mode="before")
    @classmethod
    def reject_null(cls, value: object) -> object:
        if value is None:
            raise ValueError("Profile fields cannot be null")
        return value

    @model_validator(mode="after")
    def require_changes(self) -> Self:
        if not self.model_fields_set:
            raise ValueError("Provide at least one profile field")
        return self
