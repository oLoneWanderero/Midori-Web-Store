"""Canonical normalization, strict input bounds and owner-safe idempotency."""

from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.core.errors import ApiError
from app.models import Order
from app.schemas.order import CreateOrderRequest
from app.services.cart import CartOwner
from app.services.order_requests import replay_order, request_hash


def body() -> dict[str, object]:
    return dict(
        client_request_id=str(uuid4()),
        customer_name="Анна Соколова",
        phone="+79141234567",
        email="anna@example.com",
        comment=None,
        payment_method="PAY_ON_PICKUP",
        items=[{"sku_id": 2, "quantity": 1}, {"sku_id": 3, "quantity": 2}],
    )


def test_equivalent_json_has_one_hash_and_key_is_excluded() -> None:
    original = body()
    equivalent = {
        **original,
        "client_request_id": str(uuid4()),
        "customer_name": "  Анна Соколова  ",
        "email": " ANNA@EXAMPLE.COM ",
        "phone": "+7 (914) 123-45-67",
        "comment": " ",
        "items": [{"quantity": 2, "sku_id": 3}, {"quantity": 1, "sku_id": 2}],
    }
    assert request_hash(CreateOrderRequest.model_validate(original)) == request_hash(
        CreateOrderRequest.model_validate(equivalent)
    )


def test_multiline_comments_are_preserved_with_canonical_line_endings() -> None:
    original = body()
    first = CreateOrderRequest.model_validate(
        {**original, "comment": " Первая строка\r\nВторая строка "}
    )
    second = CreateOrderRequest.model_validate(
        {**original, "comment": "Первая строка\nВторая строка"}
    )
    assert first.comment == "Первая строка\nВторая строка"
    assert request_hash(first) == request_hash(second)


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("customer_name", "Другое имя"),
        ("phone", "+79141234568"),
        ("email", None),
        ("comment", "Без пакета"),
        ("items", [{"sku_id": 2, "quantity": 2}]),
    ],
)
def test_meaningful_changes_change_hash(field: str, value: object) -> None:
    original = body()
    assert request_hash(CreateOrderRequest.model_validate(original)) != request_hash(
        CreateOrderRequest.model_validate({**original, field: value})
    )


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("client_request_id", "00000000-0000-0000-0000-000000000000"),
        ("customer_name", "Анна\x00"),
        ("customer_name", "a"),
        ("phone", "abc+79141234567"),
        ("phone", "+123"),
        ("email", "invalid"),
        ("comment", "x" * 501),
        ("comment", "Строка\x00"),
        ("payment_method", "CARD"),
        ("items", []),
        ("items", [{"sku_id": 2, "quantity": 1}] * 2),
        ("items", [{"sku_id": True, "quantity": 1}]),
        ("items", [{"sku_id": 1, "quantity": "1"}]),
        ("items", [{"sku_id": 1, "quantity": 100}]),
        ("items", [{"sku_id": 1, "quantity": 1, "price": "1.00"}]),
        ("total", "1.00"),
        ("user_id", 1),
    ],
)
def test_invalid_or_client_owned_fields_are_rejected(field: str, value: object) -> None:
    with pytest.raises(ValidationError):
        CreateOrderRequest.model_validate({**body(), field: value})


def test_replay_checks_owner_before_fingerprint() -> None:
    order = Order(public_id=uuid4(), user_id=10, request_hash="a" * 64)
    assert replay_order(order, CartOwner(user_id=10), "a" * 64).public_id == order.public_id
    with pytest.raises(ApiError) as conflict:
        replay_order(order, CartOwner(user_id=10), "b" * 64)
    assert conflict.value.status_code == 409
    for owner in (CartOwner(user_id=11), CartOwner(guest_token_hash="b" * 64)):
        with pytest.raises(ApiError) as hidden:
            replay_order(order, owner, "b" * 64)
        assert hidden.value.status_code == 404
