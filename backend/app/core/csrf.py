"""Signed double-submit tokens bound to a server-minted guest or user session."""

import hashlib
import hmac
import re
import time

from pydantic import AnyHttpUrl, ValidationError
from starlette.requests import Request
from starlette.responses import Response

from app.core.config import Settings
from app.core.errors import ApiError
from app.core.session_tokens import generate_session_token, hash_session_token

CSRF_HEADER = "X-CSRF-Token"
SAFE_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})
GUEST_PATTERN = re.compile(r"v1\.([0-9]{10})\.([A-Za-z0-9_-]{43})\.([a-f0-9]{64})")
CSRF_PATTERN = re.compile(r"v1\.([A-Za-z0-9_-]{43})\.([a-f0-9]{64})")


def csrf_error() -> ApiError:
    return ApiError(403, "CSRF_INVALID", "Защищённая сессия недействительна. Обновите страницу.")


def single_cookie(request: Request, name: str) -> str | None:
    # Request.cookies keeps only the last duplicate. Reject ambiguity instead of trusting it.
    values = []
    for header in request.headers.getlist("cookie"):
        for part in header.split(";"):
            key, separator, value = part.strip().partition("=")
            if separator and key == name:
                values.append(value)
    if len(values) > 1:
        raise csrf_error()
    return values[0] if values else None


def signature(secret: str, purpose: str, *parts: str) -> str:
    # Length prefixes and domain separation prevent ambiguous concatenation and token reuse.
    message = "!".join([purpose, *(f"{len(part)}!{part}" for part in parts)])
    return hmac.new(secret.encode("utf-8"), message.encode("ascii"), hashlib.sha256).hexdigest()


def create_guest_token(settings: Settings) -> str:
    issued_at, nonce = str(int(time.time())), generate_session_token()
    digest = signature(settings.csrf_secret_key.get_secret_value(), "guest-v1", issued_at, nonce)
    return f"v1.{issued_at}.{nonce}.{digest}"


def valid_guest_token(token: str | None, settings: Settings) -> bool:
    match = GUEST_PATTERN.fullmatch(token or "")
    if match is None:
        return False
    issued_at, nonce, digest = match.groups()
    age = int(time.time()) - int(issued_at)
    expected = signature(settings.csrf_secret_key.get_secret_value(), "guest-v1", issued_at, nonce)
    return 0 <= age < settings.guest_session_expire_hours * 3600 and hmac.compare_digest(
        digest, expected
    )


def hash_guest_token(token: str | None, settings: Settings) -> str:
    if not valid_guest_token(token, settings):
        raise csrf_error()
    assert token is not None
    return hashlib.sha256(token.encode("ascii")).hexdigest()


def session_binding(request: Request, guest_token: str, settings: Settings) -> str:
    session_token = single_cookie(request, settings.session_cookie_name)
    if session_token is not None:
        try:
            return "user:" + hash_session_token(session_token)
        except ValueError:
            raise csrf_error() from None
    return "guest:" + hashlib.sha256(guest_token.encode("ascii")).hexdigest()


def create_csrf_token(binding: str, settings: Settings) -> str:
    nonce = generate_session_token()
    digest = signature(settings.csrf_secret_key.get_secret_value(), "csrf-v1", binding, nonce)
    return f"v1.{nonce}.{digest}"


def valid_csrf_token(token: str | None, binding: str, settings: Settings) -> bool:
    match = CSRF_PATTERN.fullmatch(token or "")
    if match is None:
        return False
    nonce, digest = match.groups()
    expected = signature(settings.csrf_secret_key.get_secret_value(), "csrf-v1", binding, nonce)
    return hmac.compare_digest(digest, expected)


def browser_origin(value: str, *, referer: bool) -> str | None:
    # URL parsers repair some malformed input. Do not accept whitespace, backslashes or bare hosts.
    if "://" not in value or any(
        ord(char) <= 32 or ord(char) == 127 or char == "\\" for char in value
    ):
        return None
    try:
        url = AnyHttpUrl(value)
    except ValidationError:
        return None
    if url.username is not None or url.password is not None or url.fragment is not None:
        return None
    if not referer and (url.path not in (None, "/") or url.query is not None):
        return None
    port = "" if url.port == {"http": 80, "https": 443}[url.scheme] else f":{url.port}"
    return f"{url.scheme}://{url.host}{port}"


def verify_browser_source(request: Request, settings: Settings, *, required: bool) -> None:
    origins = request.headers.getlist("origin")
    referers = request.headers.getlist("referer")
    if len(origins) > 1 or len(referers) > 1:
        raise csrf_error()
    source = origins or referers
    if not source:
        if required:
            raise csrf_error()
        return
    origin = browser_origin(source[0], referer=not origins)
    if origin is None or origin not in settings.cors_origins:
        raise csrf_error()


def verify_csrf(request: Request, settings: Settings) -> None:
    verify_browser_source(request, settings, required=True)
    guest_token = single_cookie(request, settings.guest_session_cookie_name)
    if not valid_guest_token(guest_token, settings):
        raise csrf_error()
    assert guest_token is not None
    cookie = single_cookie(request, settings.csrf_cookie_name)
    headers = request.headers.getlist(CSRF_HEADER)
    if (
        cookie is None
        or len(headers) != 1
        or CSRF_PATTERN.fullmatch(cookie) is None
        or CSRF_PATTERN.fullmatch(headers[0]) is None
        or not hmac.compare_digest(cookie, headers[0])
        or not valid_csrf_token(cookie, session_binding(request, guest_token, settings), settings)
    ):
        raise csrf_error()


def set_security_cookie(
    response: Response, name: str, value: str, settings: Settings, *, http_only: bool, max_age: int
) -> None:
    response.set_cookie(
        name,
        value,
        max_age=max_age,
        path="/",
        secure=settings.secure_cookies,
        httponly=http_only,
        samesite="lax",
    )


def prepare_csrf(request: Request, response: Response, settings: Settings) -> None:
    verify_browser_source(request, settings, required=False)
    guest_token = single_cookie(request, settings.guest_session_cookie_name)
    if not valid_guest_token(guest_token, settings):
        guest_token = create_guest_token(settings)
        set_security_cookie(
            response,
            settings.guest_session_cookie_name,
            guest_token,
            settings,
            http_only=True,
            max_age=settings.guest_session_expire_hours * 3600,
        )
    assert guest_token is not None
    binding = session_binding(request, guest_token, settings)
    csrf_token = single_cookie(request, settings.csrf_cookie_name)
    if not valid_csrf_token(csrf_token, binding, settings):
        csrf_token = create_csrf_token(binding, settings)
        # The CSRF cookie must not outlive the guest that is required to validate it.
        issued_at = int(guest_token.split(".")[1])
        remaining = settings.guest_session_expire_hours * 3600 - (int(time.time()) - issued_at)
        set_security_cookie(
            response,
            settings.csrf_cookie_name,
            csrf_token,
            settings,
            http_only=False,
            max_age=remaining,
        )
    response.headers["Cache-Control"] = "no-store"
    response.headers["Vary"] = "Cookie, Origin, Referer"


def rotate_security_context(
    response: Response, settings: Settings, session_token: str | None
) -> None:
    """Issue fresh guest/CSRF cookies bound to the state after a committed login or logout."""
    guest_token = create_guest_token(settings)
    guest_age = settings.guest_session_expire_hours * 3600
    set_security_cookie(
        response,
        settings.guest_session_cookie_name,
        guest_token,
        settings,
        http_only=True,
        max_age=guest_age,
    )
    binding = (
        "user:" + hash_session_token(session_token)
        if session_token is not None
        else "guest:" + hashlib.sha256(guest_token.encode("ascii")).hexdigest()
    )
    csrf_age = min(guest_age, settings.session_expire_hours * 3600) if session_token else guest_age
    set_security_cookie(
        response,
        settings.csrf_cookie_name,
        create_csrf_token(binding, settings),
        settings,
        http_only=False,
        max_age=csrf_age,
    )
    response.headers["Cache-Control"] = "no-store"
    response.headers["Vary"] = "Cookie"
