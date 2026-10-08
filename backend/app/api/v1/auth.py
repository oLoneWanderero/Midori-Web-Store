"""Browser security bootstrap without creating a registered account."""

from fastapi import APIRouter, Request, Response

from app.core.config import Settings
from app.core.csrf import prepare_csrf
from app.core.errors import error_response_docs

router = APIRouter(prefix="/auth", tags=["Auth"])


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
