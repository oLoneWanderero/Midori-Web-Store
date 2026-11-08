"""Explicit authentication inputs and the public account representation."""

from typing import Annotated, Literal

from email_validator import EmailNotValidError, validate_email
from pydantic import (
    AfterValidator,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    SecretStr,
)

from app.models.user import UserRole
from app.schemas.cart import CartMergeSummary, CartResponse


def trim_email(value: object) -> object:
    return value.strip().lower() if isinstance(value, str) else value


def trim_name(value: object) -> object:
    return value.strip() if isinstance(value, str) else value


def normalize_email(value: str) -> str:
    try:
        email = validate_email(value, check_deliverability=False, allow_smtputf8=False)
    except EmailNotValidError:
        raise ValueError("Invalid email address") from None
    assert email.ascii_email is not None
    return email.ascii_email.lower()


Email = Annotated[
    str,
    Field(strict=True, min_length=3, max_length=254, json_schema_extra={"format": "email"}),
    BeforeValidator(trim_email),
    AfterValidator(normalize_email),
]
Password = Annotated[SecretStr, Field(min_length=8, max_length=128)]
Name = Annotated[str, Field(strict=True, min_length=2, max_length=100), BeforeValidator(trim_name)]


class LoginRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
    email: Email
    password: Password


class RegisterRequest(LoginRequest):
    name: Name


def require_documents_accepted(value: object) -> object:
    if value is not True:
        raise ValueError("The registration documents must be acknowledged")
    return value


class CustomerRegistrationRequest(RegisterRequest):
    documents_accepted: Annotated[Literal[True], BeforeValidator(require_documents_accepted)]


class EmailRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
    email: Email


class EmailTokenRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
    token: Annotated[SecretStr, Field(min_length=43, max_length=43)]


class PasswordResetRequest(EmailTokenRequest):
    password: Password


class CurrentUserResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: Annotated[int, Field(gt=0)]
    name: str
    email: str
    role: UserRole


class LoginResponse(BaseModel):
    cart: CartResponse
    cart_merge: CartMergeSummary
