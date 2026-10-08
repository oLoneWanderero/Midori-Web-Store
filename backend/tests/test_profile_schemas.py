"""Profile validation uses the same identity rules as registration and login."""

import pytest
from pydantic import ValidationError

from app.schemas.profile import ProfileUpdateRequest


@pytest.mark.parametrize(
    ("payload", "expected"),
    [
        ({"name": "  Анна  "}, {"name": "Анна"}),
        ({"email": " ANNA@EXAMPLE.COM "}, {"email": "anna@example.com"}),
        ({"email": "ANNA@ПРИМЕР.РФ"}, {"email": "anna@xn--e1afmkfd.xn--p1ai"}),
    ],
)
def test_partial_updates_normalize_only_supplied_fields(
    payload: dict[str, str], expected: dict[str, str]
) -> None:
    assert ProfileUpdateRequest.model_validate(payload).model_dump(exclude_unset=True) == expected


@pytest.mark.parametrize(
    "payload",
    [
        {},
        {"name": None},
        {"email": None},
        {"name": " "},
        {"name": "a"},
        {"name": "a" * 101},
        {"name": 123},
        {"email": "private-email"},
        {"email": "User <anna@example.com>"},
        {"email": "а@example.com"},
        {"email": 123},
        {"name": "Анна", "role": "ADMIN"},
        {"name": "Анна", "is_blocked": False},
        {"name": "Анна", "password": "private-password"},
        {"name": "Анна", "password_hash": "private-hash"},
        {"name": "Анна", "id": 123},
        {"name": "Анна", "phone": "private-phone"},
    ],
)
def test_empty_null_invalid_and_privileged_updates_are_rejected(
    payload: dict[str, object],
) -> None:
    with pytest.raises(ValidationError) as caught:
        ProfileUpdateRequest.model_validate(payload)
    assert "private-" not in str(caught.value)


def test_openapi_fields_are_optional_strings_without_null_values() -> None:
    schema = ProfileUpdateRequest.model_json_schema()
    assert "required" not in schema
    assert schema["additionalProperties"] is False
    assert schema["minProperties"] == 1
    assert all(field["type"] == "string" for field in schema["properties"].values())
