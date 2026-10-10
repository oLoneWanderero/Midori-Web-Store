"""Cookie authentication and explicit role allowlists for API routes."""

from collections.abc import Callable
from typing import Annotated

from fastapi import Depends, Request, Response
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.csrf import single_cookie
from app.core.errors import ApiError
from app.db.session import get_session
from app.models import User, UserRole
from app.services.auth import auth_required, current_user

DatabaseSession = Annotated[Session, Depends(get_session)]


def get_session_token(request: Request) -> str | None:
    settings: Settings = request.app.state.settings
    return single_cookie(request, settings.session_cookie_name)


SessionToken = Annotated[str | None, Depends(get_session_token)]


def get_optional_user(
    token: SessionToken, session: DatabaseSession, response: Response
) -> User | None:
    response.headers["Cache-Control"] = "no-store"
    response.headers["Vary"] = "Cookie"
    # Only an absent cookie means a guest. Invalid sessions must not silently become guests.
    return None if token is None else current_user(session, token)


OptionalUser = Annotated[User | None, Depends(get_optional_user)]


def require_user(user: OptionalUser) -> User:
    if user is None:
        raise auth_required()
    return user


AuthenticatedUser = Annotated[User, Depends(require_user)]


def require_roles(*roles: UserRole) -> Callable[[User], User]:
    if not roles or any(not isinstance(role, UserRole) for role in roles):
        raise ValueError("An access dependency needs at least one valid UserRole")
    allowed_roles = frozenset(roles)

    def check_role(user: AuthenticatedUser) -> User:
        if user.role not in allowed_roles:
            raise ApiError(403, "FORBIDDEN", "Недостаточно прав для выполнения операции.")
        return user

    return check_role


CustomerUser = Annotated[User, Depends(require_roles(UserRole.CUSTOMER))]
StaffUser = Annotated[User, Depends(require_roles(UserRole.STAFF, UserRole.ADMIN))]
AdminUser = Annotated[User, Depends(require_roles(UserRole.ADMIN))]
