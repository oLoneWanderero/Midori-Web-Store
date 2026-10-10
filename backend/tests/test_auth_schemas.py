"""Account input validation canonicalizes identity without changing passwords."""

import pytest
from pydantic import ValidationError

from app.core.config import Settings
from app.schemas.auth import LoginRequest, RegisterRequest


def test_registration_normalizes_name_and_email_but_preserves_password() -> None:
    data = RegisterRequest(name="  Анна  ", email=" ANNA@EXAMPLE.COM ", password=" пароль123 ")
    assert data.name == "Анна"
    assert data.email == "anna@example.com"
    assert data.password.get_secret_value() == " пароль123 "
    assert "пароль123" not in repr(data) + data.model_dump_json()


def test_idn_email_has_one_ascii_canonical_representation() -> None:
    first = LoginRequest(email="ANNA@ПРИМЕР.РФ", password="password123")
    second = LoginRequest(email="anna@xn--e1afmkfd.xn--p1ai", password="password123")
    assert first.email == second.email == "anna@xn--e1afmkfd.xn--p1ai"


@pytest.mark.parametrize(
    "email",
    [
        "",
        "private-email",
        "a@@example.com",
        "a@example",
        "a@localhost",
        "a b@example.com",
        "User <a@example.com>",
        "a@example.com\nInjected: value",
        "a" * 255 + "@example.com",
        "а@example.com",
        123,
    ],
)
def test_invalid_email_is_rejected_without_disclosure(email: object) -> None:
    with pytest.raises(ValidationError) as caught:
        LoginRequest(email=email, password="private-password")
    assert "private-password" not in str(caught.value)
    assert "input_value" not in str(caught.value)


@pytest.mark.parametrize("name", ["", "  ", "a", "a" * 101, 42])
def test_invalid_names_are_rejected(name: object) -> None:
    with pytest.raises(ValidationError):
        RegisterRequest(name=name, email="a@example.com", password="password123")


@pytest.mark.parametrize("password", ["", "short", "p" * 129])
def test_password_length_is_enforced(password: str) -> None:
    with pytest.raises(ValidationError):
        LoginRequest(email="a@example.com", password=password)


@pytest.mark.parametrize("field", ["role", "is_blocked", "password_hash", "id"])
def test_registration_does_not_accept_privileged_fields(field: str) -> None:
    with pytest.raises(ValidationError):
        RegisterRequest.model_validate(
            {
                "name": "Анна",
                "email": "a@example.com",
                "password": "password123",
                field: "ADMIN",
            }
        )


@pytest.mark.parametrize("hours", [0, 721])
def test_session_ttl_configuration_is_bounded(hours: int) -> None:
    with pytest.raises(ValidationError):
        Settings(session_expire_hours=hours)
