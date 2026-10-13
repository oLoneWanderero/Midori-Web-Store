"""Strict cart inputs reject owner, price and quantity coercion."""

import pytest
from pydantic import ValidationError

from app.schemas.cart import AddCartItemRequest, CartMergeSummary, SetCartQuantityRequest


@pytest.mark.parametrize("value", [0, -1, 100, True, False, 1.0, "1", None])
def test_cart_quantity_must_be_a_strict_bounded_integer(value: object) -> None:
    with pytest.raises(ValidationError):
        SetCartQuantityRequest.model_validate({"quantity": value})
    with pytest.raises(ValidationError):
        AddCartItemRequest.model_validate({"sku_id": 1, "quantity": value})


@pytest.mark.parametrize("value", [0, -1, 2**53, True, 1.0, "1", None])
def test_sku_id_must_be_a_positive_safe_integer(value: object) -> None:
    with pytest.raises(ValidationError):
        AddCartItemRequest.model_validate({"sku_id": value, "quantity": 1})


@pytest.mark.parametrize("field", ["user_id", "cart_id", "guest_token_hash", "unit_price", "total"])
def test_cart_inputs_never_accept_an_owner_or_price(field: str) -> None:
    with pytest.raises(ValidationError):
        AddCartItemRequest.model_validate({"sku_id": 1, "quantity": 1, field: "private-value"})
    with pytest.raises(ValidationError):
        SetCartQuantityRequest.model_validate({"quantity": 1, field: "private-value"})


@pytest.mark.parametrize("value", [-1, True, 1.0, "1", 2**53, None])
def test_merge_counts_are_nonnegative_safe_integers(value: object) -> None:
    with pytest.raises(ValidationError):
        CartMergeSummary.model_validate({"guest_item_count": value, "merged_item_count": value})


@pytest.mark.parametrize("counts", [(1, 0, 0, 0), (1, 1, 1, 0), (0, 0, 0, 1)])
def test_each_guest_position_has_exactly_one_merge_outcome(
    counts: tuple[int, int, int, int],
) -> None:
    guest, merged, adjusted, removed = counts
    with pytest.raises(ValidationError):
        CartMergeSummary(
            guest_item_count=guest,
            merged_item_count=merged,
            adjusted_item_count=adjusted,
            removed_item_count=removed,
        )


def test_merge_report_accepts_large_cart_position_counts() -> None:
    assert CartMergeSummary(guest_item_count=1000, merged_item_count=1000).guest_item_count == 1000
