"""Cookie authentication endpoints; services commit before credentials are issued."""

from fastapi import APIRouter, Request, Response
from fastapi.responses import JSONResponse

from app.api.dependencies import AuthenticatedUser, DatabaseSession, SessionToken
from app.core.config import Settings
from app.core.csrf import (
    hash_guest_token,
    prepare_csrf,
    rotate_security_context,
    set_security_cookie,
    single_cookie,
)
from app.core.errors import error_response_docs
from app.schemas.auth import CurrentUserResponse, LoginRequest, LoginResponse, RegisterRequest
from app.services import auth as service
from app.services.login_limits import consume_login_attempt

router = APIRouter(prefix="/auth", tags=["Auth"])
LOGIN_LIMIT_ERROR = error_response_docs("Too many login attempts; retry after the indicated delay")
LOGIN_LIMIT_ERROR["headers"]["Retry-After"] = {
    "description": "Seconds to wait before retrying login",
    "schema": {"type": "integer", "minimum": 1},
}


@router.get(
    "/csrf",
    status_code=204,
    response_class=Response,
    summary="Prepare guest and signed CSRF cookies",
    operation_id="auth_csrf",
    description=(
        "Sets a host-only HttpOnly guest cookie and a readable signed CSRF cookie. "
        "Send its value in X-CSRF-Token, together with cookies and an allowed Origin "
        "(or Referer), on every unsafe request. Secure cookies are required in production. "
        "Valid cookies are reused; the response is never cached."
    ),
    responses={403: error_response_docs("The browser source or cookies are invalid")},
)
async def csrf(request: Request) -> Response:
    settings: Settings = request.app.state.settings
    response = Response(status_code=204)
    prepare_csrf(request, response, settings)
    return response


@router.post(
    "/register",
    status_code=204,
    response_class=Response,
    operation_id="auth_register",
    summary="Register a customer without signing in",
    description=(
        "CSRF protection is required. New and already registered addresses receive the same "
        "empty response. Existing credentials and roles are never changed."
    ),
    responses={403: error_response_docs("CSRF protection failed")},
)
def register(data: RegisterRequest, session: DatabaseSession) -> Response:
    service.register(
        session, name=data.name, email=data.email, password=data.password.get_secret_value()
    )
    return Response(status_code=204, headers={"Cache-Control": "no-store"})


@router.post(
    "/login",
    response_model=LoginResponse,
    operation_id="auth_login",
    summary="Create a new user session and rotate CSRF cookies",
    description=(
        "CSRF protection is required. Issues a host-only HttpOnly session cookie after commit; "
        "only its hash is stored. Replaces the current browser session and rotates guest/CSRF. "
        "Atomically merges and consumes the signed guest cart and returns the account cart "
        "with per-position outcomes. Quantities are capped by current stock and 99; "
        "unavailable guest positions are excluded. Stock is not reserved. "
        "Read /auth/me to confirm the account. "
        "Login attempts have shared account and peer-IP quotas, including successful attempts. "
        "An exhausted quota returns 429 with Retry-After in seconds before password verification."
    ),
    responses={
        401: error_response_docs("Invalid email or password"),
        403: error_response_docs("CSRF protection failed or the account is blocked"),
        429: LOGIN_LIMIT_ERROR,
    },
)
def login(
    data: LoginRequest, request: Request, session: DatabaseSession, previous_token: SessionToken
) -> Response:
    settings: Settings = request.app.state.settings
    consume_login_attempt(
        session,
        settings,
        email=data.email,
        client_ip=request.client.host if request.client is not None else "unknown",
    )
    result = service.login(
        session,
        email=data.email,
        password=data.password.get_secret_value(),
        expire_hours=settings.session_expire_hours,
        previous_token=previous_token,
        guest_token_hash=hash_guest_token(
            single_cookie(request, settings.guest_session_cookie_name), settings
        ),
    )
    response = JSONResponse(result.response.model_dump(mode="json"))
    set_security_cookie(
        response,
        settings.session_cookie_name,
        result.token,
        settings,
        http_only=True,
        max_age=settings.session_expire_hours * 3600,
    )
    rotate_security_context(response, settings, result.token)
    return response


@router.get(
    "/me",
    response_model=CurrentUserResponse,
    operation_id="auth_me",
    summary="Read the account identified by the current user session",
    responses={
        401: error_response_docs("The session is absent, revoked or expired"),
        403: error_response_docs("The account is blocked"),
    },
)
def me(user: AuthenticatedUser) -> CurrentUserResponse:
    return CurrentUserResponse.model_validate(user)


def logged_out_response(settings: Settings) -> Response:
    response = Response(status_code=204)
    response.delete_cookie(
        settings.session_cookie_name,
        path="/",
        secure=settings.secure_cookies,
        httponly=True,
        samesite="lax",
    )
    rotate_security_context(response, settings, None)
    return response


@router.post(
    "/logout",
    status_code=204,
    response_class=Response,
    operation_id="auth_logout",
    summary="Revoke the current session and start a fresh guest context",
    description="CSRF protection is required. Repeating logout does not affect other devices.",
    responses={403: error_response_docs("CSRF protection failed")},
)
def logout(request: Request, session: DatabaseSession, token: SessionToken) -> Response:
    settings: Settings = request.app.state.settings
    service.logout(session, token)
    return logged_out_response(settings)


@router.post(
    "/logout-all",
    status_code=204,
    response_class=Response,
    operation_id="auth_logout_all",
    summary="Revoke all sessions belonging to the current account",
    description=(
        "A valid user session and CSRF protection are required; other accounts are unaffected."
    ),
    responses={
        401: error_response_docs("The session is absent, revoked or expired"),
        403: error_response_docs("CSRF protection failed or the account is blocked"),
    },
)
def logout_all(request: Request, session: DatabaseSession, token: SessionToken) -> Response:
    settings: Settings = request.app.state.settings
    service.logout_all(session, token)
    return logged_out_response(settings)
