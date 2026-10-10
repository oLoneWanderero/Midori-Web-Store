"""Read and edit the account identified exclusively by its session cookie."""

from typing import Any

from fastapi import APIRouter, Depends

from app.api.dependencies import AuthenticatedUser, DatabaseSession, SessionToken, require_user
from app.core.errors import error_response_docs
from app.schemas.auth import CurrentUserResponse
from app.schemas.profile import ProfileUpdateRequest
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
