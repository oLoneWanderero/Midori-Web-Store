"""Read and edit the account identified exclusively by its session cookie."""

from typing import Any

from fastapi import APIRouter, Depends, Request, Response

from app.api.dependencies import AuthenticatedUser, DatabaseSession, SessionToken, require_user
from app.api.v1.auth import LOGIN_LIMIT_ERROR, logged_out_response
from app.core.errors import error_response_docs
from app.schemas.auth import CurrentUserResponse
from app.schemas.profile import ProfileDeleteRequest, ProfileUpdateRequest
from app.services.account_deletion import delete_account
from app.services.login_limits import consume_login_attempt
from app.services.profile import update_profile

router = APIRouter(prefix="/me", tags=["Profile"], dependencies=[Depends(require_user)])
ACCESS_ERRORS: dict[int | str, dict[str, Any]] = {
    401: error_response_docs("The session is absent, revoked or expired"),
    403: error_response_docs("The account is blocked"),
}


@router.get(
    "",
    response_model=CurrentUserResponse,
    operation_id="profile_get",
    summary="Read the current user's profile",
    responses=ACCESS_ERRORS,
)
def get_profile(user: AuthenticatedUser) -> CurrentUserResponse:
    return CurrentUserResponse.model_validate(user)


@router.patch(
    "",
    response_model=CurrentUserResponse,
    operation_id="profile_update",
    summary="Update the current user's name and email",
    description=(
        "Requires a valid user session and CSRF protection. Supply name, email or both; "
        "omitted fields remain unchanged. Empty updates, null and extra fields are rejected. "
        "Email is normalized as on registration. An occupied email returns 409 only to "
        "authenticated users. A failed update changes neither field. Credentials, role, "
        "block status and session expiry cannot be changed here."
    ),
    responses={
        **ACCESS_ERRORS,
        403: error_response_docs("CSRF protection failed or the account is blocked"),
        409: error_response_docs("The requested email is unavailable; the profile is unchanged"),
    },
)
def patch_profile(
    data: ProfileUpdateRequest, token: SessionToken, session: DatabaseSession
) -> CurrentUserResponse:
    user = update_profile(
        session,
        token,
        name=data.name,
        email=data.email,
    )
    return CurrentUserResponse.model_validate(user)


@router.delete(
    "",
    status_code=204,
    response_class=Response,
    operation_id="profile_delete",
    summary="Permanently remove the current account after verifying its password",
    description=(
        "Requires a valid session, CSRF protection and the current password. Anonymizes the "
        "account and deletes all its authored reviews, cart, sessions and email links atomically. "
        "This includes hidden and rating-only reviews of archived products. Foreign reviews "
        "moderated by this account retain their hiding decisions. Orders and audit snapshots "
        "remain with the store. The email can be registered again, without access to old "
        "reviews or history. The last active administrator cannot be deleted. "
        "Password verification shares the account and peer-IP login quotas."
    ),
    responses={
        **ACCESS_ERRORS,
        400: error_response_docs("The current password is incorrect"),
        409: error_response_docs("The last administrator or a concurrently changed account"),
        429: LOGIN_LIMIT_ERROR,
    },
)
def remove_profile(
    data: ProfileDeleteRequest,
    request: Request,
    user: AuthenticatedUser,
    token: SessionToken,
    session: DatabaseSession,
) -> Response:
    settings = request.app.state.settings
    consume_login_attempt(
        session,
        settings,
        email=user.email,
        client_ip=request.client.host if request.client else "unknown",
    )
    delete_account(session, token, password=data.password.get_secret_value())
    return logged_out_response(settings)
