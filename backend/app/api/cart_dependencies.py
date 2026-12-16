"""Cookie-owned cart access shared by cart and checkout routes."""

from typing import Annotated

from fastapi import Depends, Request, Response

from app.api.dependencies import DatabaseSession, SessionToken
from app.core.config import Settings
from app.core.csrf import SAFE_METHODS, csrf_error, hash_guest_token, single_cookie
from app.services import cart
from app.services.auth import current_user


def get_cart_owner(
    request: Request, response: Response, token: SessionToken, session: DatabaseSession
) -> cart.CartOwner | None:
    response.headers["Cache-Control"] = "no-store"
    response.headers["Vary"] = "Cookie"
    if token is not None:
        # Recheck revocation after waiting for another account operation.
        user = current_user(session, token, lock=request.method not in SAFE_METHODS)
        return cart.CartOwner(user_id=user.id)

    settings: Settings = request.app.state.settings
    guest_token = single_cookie(request, settings.guest_session_cookie_name)
    if guest_token is None and request.method in SAFE_METHODS:
        return None
    return cart.CartOwner(guest_token_hash=hash_guest_token(guest_token, settings))


CartOwner = Annotated[cart.CartOwner | None, Depends(get_cart_owner)]


def require_cart_owner(owner: CartOwner) -> cart.CartOwner:
    if owner is None:
        raise csrf_error()
    return owner


RequiredCartOwner = Annotated[cart.CartOwner, Depends(require_cart_owner)]
