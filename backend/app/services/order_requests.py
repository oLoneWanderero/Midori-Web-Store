"""Stable request identity independent of JSON formatting and live catalog prices."""

import hashlib
import json

from app.core.errors import ApiError
from app.models import Order
from app.schemas.order import CreateOrderRequest, CreateOrderResponse
from app.services.cart import CartOwner


def request_hash(data: CreateOrderRequest) -> str:
    body = data.model_dump(mode="json", exclude={"client_request_id"})
    encoded = json.dumps(body, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(("preorder-v1\n" + encoded).encode("utf-8")).hexdigest()


def replay_order(order: Order, owner: CartOwner, fingerprint: str) -> CreateOrderResponse:
    if order.user_id != owner.user_id or order.guest_token_hash != owner.guest_token_hash:
        raise ApiError(404, "ORDER_NOT_FOUND", "Заказ не найден.")
    if order.request_hash != fingerprint:
        raise ApiError(409, "IDEMPOTENCY_CONFLICT", "Содержимое повторного запроса изменилось.")
    return CreateOrderResponse(public_id=order.public_id)
