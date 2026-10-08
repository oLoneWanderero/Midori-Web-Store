"""Exercise session-bound CSRF, browser source checks and middleware before side effects."""

import json
import logging
from collections.abc import Iterator
from http.cookies import SimpleCookie
from uuid import UUID

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from httpx2 import Response
from pydantic import ValidationError

from app.core.config import Settings
from app.core.csrf import create_guest_token, valid_guest_token
from app.core.logging import JsonFormatter
from app.core.session_tokens import generate_session_token
from app.main import create_app

ORIGIN = "http://testserver"
BOOTSTRAP = "/api/v1/auth/csrf"
GUEST = "midori_guest_session"
CSRF = "csrf_token"
USER = "midori_session"


@pytest.fixture
def client() -> Iterator[TestClient]:
    app = create_app(Settings())

    @app.api_route("/mutation", methods=["POST", "PUT", "PATCH", "DELETE"])
    async def mutation() -> dict[str, str]:
        return {"status": "accepted"}

    with TestClient(app) as client:
        yield client


def bootstrap(client: TestClient) -> dict[str, str]:
    assert client.get(BOOTSTRAP, headers={"Origin": ORIGIN}).status_code == 204
    return {"Origin": ORIGIN, "X-CSRF-Token": client.cookies[CSRF]}


def assert_csrf_error(response: Response) -> None:
    assert response.status_code == 403
    assert response.json()["error"]["code"] == "CSRF_INVALID"
    assert response.json()["error"]["details"] == {}
    assert response.headers["Cache-Control"] == "no-store"
    assert response.json()["request_id"] == response.headers["X-Request-ID"]
    assert UUID(response.headers["X-Request-ID"]).version == 4
    assert "Set-Cookie" not in response.headers


def test_bootstrap_sets_host_only_cookies_and_does_not_open_a_database_connection(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    def unexpected_database_call(*args: object, **kwargs: object) -> None:
        pytest.fail("Guest bootstrap must not access PostgreSQL")

    assert isinstance(client.app, FastAPI)
    monkeypatch.setattr(client.app.state.database.engine, "connect", unexpected_database_call)
    response = client.get(BOOTSTRAP)
    assert response.status_code == 204 and response.content == b""
    assert response.headers["Cache-Control"] == "no-store"
    assert {"Cookie", "Origin", "Referer"} <= set(response.headers["Vary"].split(", "))
    cookies = SimpleCookie()
    for header in response.headers.get_list("set-cookie"):
        cookies.load(header)
    assert set(cookies) == {GUEST, CSRF}
    for cookie in cookies.values():
        assert cookie["path"] == "/"
        assert cookie["domain"] == ""
        assert cookie["samesite"] == "lax"
        assert not cookie["secure"]
        assert 0 < int(cookie["max-age"]) <= 720 * 3600
    assert cookies[GUEST]["httponly"]
    assert not cookies[CSRF]["httponly"]
    assert valid_guest_token(cookies[GUEST].value, Settings())
    assert cookies[GUEST].value not in cookies[CSRF].value


def test_production_cookies_require_https() -> None:
    app = create_app(Settings(environment="production", cors_origins=("https://testserver",)))
    with TestClient(app, base_url="https://testserver") as client:
        response = client.get(BOOTSTRAP, headers={"Origin": "https://testserver"})
        assert response.status_code == 204
        assert all("Secure" in header for header in response.headers.get_list("set-cookie"))
        cookies = dict(client.cookies)
        repeated = client.get(BOOTSTRAP)
        assert dict(client.cookies) == cookies and "Set-Cookie" not in repeated.headers


def test_bootstrap_reuses_cookies_without_extending_expiration(client: TestClient) -> None:
    bootstrap(client)
    original = dict(client.cookies)
    response = client.get(BOOTSTRAP)
    assert response.status_code == 204
    assert dict(client.cookies) == original
    assert "Set-Cookie" not in response.headers


@pytest.mark.parametrize("bad", [None, "tampered", "v1." + "a" * 43 + "." + "0" * 64])
def test_bootstrap_repairs_csrf_without_replacing_valid_guest(
    client: TestClient, bad: str | None
) -> None:
    bootstrap(client)
    guest = client.cookies[GUEST]
    client.cookies.delete(CSRF)
    if bad is not None:
        client.cookies.set(CSRF, bad, domain="testserver.local", path="/")
    headers = bootstrap(client)
    assert client.cookies[GUEST] == guest
    assert client.post("/mutation", headers=headers).status_code == 200


def test_invalid_guest_is_replaced_and_old_csrf_is_rejected(client: TestClient) -> None:
    headers = bootstrap(client)
    guest = client.cookies[GUEST]
    client.cookies.set(
        GUEST, guest[:-1] + ("a" if guest[-1] != "a" else "b"), domain="testserver.local", path="/"
    )
    assert_csrf_error(client.post("/mutation", headers=headers))
    new_headers = bootstrap(client)
    assert client.cookies[GUEST] != guest
    assert new_headers["X-CSRF-Token"] != headers["X-CSRF-Token"]
    assert_csrf_error(client.post("/mutation", headers=headers))
    assert client.post("/mutation", headers=new_headers).status_code == 200


def test_guest_expiration_is_enforced_server_side_and_bootstrap_recovers(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("app.core.csrf.time.time", lambda: 1800000000.0)
    headers = bootstrap(client)
    guest = client.cookies[GUEST]
    monkeypatch.setattr("app.core.csrf.time.time", lambda: 1800000000.0 + 720 * 3600)
    assert_csrf_error(client.post("/mutation", headers=headers))
    new_headers = bootstrap(client)
    assert client.cookies[GUEST] != guest
    assert client.post("/mutation", headers=new_headers).status_code == 200


def test_future_signed_guest_is_not_accepted(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("app.core.csrf.time.time", lambda: 1800000001.0)
    token = create_guest_token(Settings())
    monkeypatch.setattr("app.core.csrf.time.time", lambda: 1800000000.0)
    assert not valid_guest_token(token, Settings())


@pytest.mark.parametrize("method", ["POST", "PUT", "PATCH", "DELETE"])
def test_all_mutating_methods_require_and_accept_protection(
    client: TestClient, method: str
) -> None:
    assert_csrf_error(client.request(method, "/mutation"))
    headers = bootstrap(client)
    response = client.request(method, "/mutation", headers=headers)
    assert response.status_code == 200 and response.json() == {"status": "accepted"}


@pytest.mark.parametrize("method", ["TRACE", "CONNECT", "CUSTOM"])
def test_unknown_or_unsafe_methods_cannot_bypass_protection(
    client: TestClient, method: str
) -> None:
    assert_csrf_error(client.request(method, "/api/v1/health/live"))


@pytest.mark.parametrize("missing", [GUEST, CSRF, "X-CSRF-Token", "Origin"])
def test_missing_security_parts_reject_a_request(client: TestClient, missing: str) -> None:
    headers = bootstrap(client)
    if missing in headers:
        del headers[missing]
    else:
        client.cookies.delete(missing)
    assert_csrf_error(client.post("/mutation", headers=headers))


@pytest.mark.parametrize("token", ["", "forged", "я", "a" * 10000])
def test_invalid_csrf_header_fails_safely(client: TestClient, token: str) -> None:
    headers = bootstrap(client)
    headers["X-CSRF-Token"] = token
    # Raw ASGI headers allow non-ASCII input, unlike HTTPX's str header encoder.
    raw_headers = [(key.encode(), value.encode("utf-8")) for key, value in headers.items()]
    assert_csrf_error(client.post("/mutation", headers=raw_headers))


def test_equal_forged_cookie_and_header_are_not_sufficient(client: TestClient) -> None:
    headers = bootstrap(client)
    forged = "v1." + generate_session_token() + "." + "0" * 64
    client.cookies.set(CSRF, forged, domain="testserver.local", path="/")
    headers["X-CSRF-Token"] = forged
    assert_csrf_error(client.post("/mutation", headers=headers))


def test_valid_csrf_from_another_browser_cannot_be_injected(client: TestClient) -> None:
    bootstrap(client)
    with TestClient(create_app(Settings())) as other:
        stolen = bootstrap(other)["X-CSRF-Token"]
    client.cookies.set(CSRF, stolen, domain="testserver.local", path="/")
    assert_csrf_error(client.post("/mutation", headers={"Origin": ORIGIN, "X-CSRF-Token": stolen}))


def test_csrf_tracks_user_session_cookie_changes_without_revealing_it(client: TestClient) -> None:
    guest_headers = bootstrap(client)
    first = generate_session_token()
    client.cookies.set(USER, first, domain="testserver.local", path="/")
    assert_csrf_error(client.post("/mutation", headers=guest_headers))
    user_headers = bootstrap(client)
    assert first not in user_headers["X-CSRF-Token"]
    assert client.post("/mutation", headers=user_headers).status_code == 200
    client.cookies.set(USER, generate_session_token(), domain="testserver.local", path="/")
    assert_csrf_error(client.post("/mutation", headers=user_headers))
    second_headers = bootstrap(client)
    client.cookies.delete(USER)
    assert_csrf_error(client.post("/mutation", headers=second_headers))
    assert client.post("/mutation", headers=bootstrap(client)).status_code == 200


def test_malformed_user_session_is_not_a_guest_fallback(client: TestClient) -> None:
    headers = bootstrap(client)
    client.cookies.set(USER, "invalid", domain="testserver.local", path="/")
    assert_csrf_error(client.post("/mutation", headers=headers))
    assert_csrf_error(client.get(BOOTSTRAP))


def test_signing_key_change_invalidates_existing_cookies(client: TestClient) -> None:
    headers = bootstrap(client)
    with TestClient(
        create_app(Settings(csrf_secret_key="another-test-signing-key-at-least-32"))
    ) as other:
        other.cookies.update(dict(client.cookies))
        assert_csrf_error(other.post("/mutation", headers=headers))


@pytest.mark.parametrize(
    "origin",
    [
        "null",
        "",
        "https://evil.example",
        "http://testserver.evil.example",
        "http://testserver:5173",
        "https://testserver",
        "http://testserver/path",
        "http://testserver?secret=value",
        "http://testserver#fragment",
        "http://user:password@testserver",
        "http://testserver\\evil",
        "http://testserver, http://evil.example",
        " http://testserver",
        "http://testserver:65536",
        "testserver",
        "ftp://testserver",
    ],
)
def test_bad_origin_is_rejected_even_with_valid_referer_and_token(
    client: TestClient, origin: str
) -> None:
    headers = {**bootstrap(client), "Origin": origin, "Referer": ORIGIN + "/catalog"}
    assert_csrf_error(client.post("/mutation", headers=headers))


@pytest.mark.parametrize("source", ["http://testserver", "HTTP://TESTSERVER:80"])
def test_origin_normalization_preserves_scheme_host_and_port(
    client: TestClient, source: str
) -> None:
    headers = {**bootstrap(client), "Origin": source}
    assert client.post("/mutation", headers=headers).status_code == 200


def test_referer_fallback_ignores_path_and_query(client: TestClient) -> None:
    headers = bootstrap(client)
    del headers["Origin"]
    headers["Referer"] = ORIGIN + "/checkout?private=value"
    assert client.post("/mutation", headers=headers).status_code == 200
    headers["Referer"] = "http://testserver.evil.example/checkout"
    assert_csrf_error(client.post("/mutation", headers=headers))


@pytest.mark.parametrize("header", ["Origin", "Referer", "X-CSRF-Token"])
def test_duplicate_security_headers_are_rejected(client: TestClient, header: str) -> None:
    headers = bootstrap(client)
    if header == "Referer":
        headers[header] = ORIGIN + "/catalog"
    duplicated = [*headers.items(), (header, headers[header])]
    assert_csrf_error(client.post("/mutation", headers=duplicated))


@pytest.mark.parametrize("name", [GUEST, CSRF, USER])
def test_duplicate_security_cookies_are_rejected(client: TestClient, name: str) -> None:
    headers = bootstrap(client)
    client.cookies.set(USER, generate_session_token(), domain="testserver.local", path="/")
    headers = bootstrap(client)
    cookie = "; ".join(f"{key}={value}" for key, value in client.cookies.items())
    headers["Cookie"] = cookie + f"; {name}={client.cookies[name]}"
    assert_csrf_error(client.post("/mutation", headers=headers))
    assert_csrf_error(client.get(BOOTSTRAP, headers={"Cookie": headers["Cookie"]}))


@pytest.mark.parametrize(
    "header", [{"Origin": "https://evil.example"}, {"Referer": "https://evil.example/path"}]
)
def test_foreign_bootstrap_does_not_issue_or_replace_cookies(
    client: TestClient, header: dict[str, str]
) -> None:
    assert_csrf_error(client.get(BOOTSTRAP, headers=header))
    assert not dict(client.cookies)
    bootstrap(client)
    original = dict(client.cookies)
    assert_csrf_error(client.get(BOOTSTRAP, headers=header))
    assert dict(client.cookies) == original


def test_rejected_request_never_reads_body_or_runs_route(monkeypatch: pytest.MonkeyPatch) -> None:
    app = create_app(Settings())

    @app.post("/side-effect")
    async def side_effect(body: dict[str, str]) -> None:
        pytest.fail("CSRF failures must not execute the route")

    async def unexpected_body_read(*args: object, **kwargs: object) -> None:
        pytest.fail("CSRF failures must not read or validate the body")

    monkeypatch.setattr("starlette.requests.Request.body", unexpected_body_read)
    with TestClient(app) as client:
        assert_csrf_error(client.post("/side-effect", content="private-malformed-json"))


def test_safe_requests_and_preflight_do_not_need_or_create_cookies(client: TestClient) -> None:
    assert client.get("/api/v1/health/live").status_code == 200
    assert client.head("/missing").status_code == 404
    response = client.options(
        "/mutation",
        headers={
            "Origin": ORIGIN,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "X-CSRF-Token, Content-Type",
        },
    )
    assert response.status_code == 200
    assert not dict(client.cookies)


def test_errors_keep_cors_and_never_log_tokens_or_sources(
    client: TestClient, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.INFO)
    headers = bootstrap(client)
    sensitive = [*client.cookies.values(), headers["X-CSRF-Token"], "private-referer"]
    headers["Referer"] = ORIGIN + "/private-referer?secret=private-value"
    headers["X-CSRF-Token"] = "forged-private-token"
    sensitive.append("forged-private-token")
    response = client.post("/mutation", headers=headers, json={"password": "private-password"})
    assert_csrf_error(response)
    assert response.headers["Access-Control-Allow-Origin"] == ORIGIN
    assert response.headers["Access-Control-Allow-Credentials"] == "true"
    output = response.text + "\n".join(JsonFormatter().format(record) for record in caplog.records)
    assert all(value not in output for value in sensitive)
    assert "private-" not in output
    requests = [record for record in caplog.records if record.name == "midori.requests"]
    assert json.loads(JsonFormatter().format(requests[-1]))["status"] == 403


def test_openapi_describes_bootstrap_and_safe_error() -> None:
    schema = create_app(Settings()).openapi()
    route = schema["paths"][BOOTSTRAP]["get"]
    assert route["operationId"] == "auth_csrf"
    assert "content" not in route["responses"]["204"]
    assert route["responses"]["403"]["content"]["application/json"]["schema"] == {
        "$ref": "#/components/schemas/ErrorResponse"
    }


@pytest.mark.parametrize("secret", [None, "", "short-private-secret"])
def test_missing_or_short_signing_key_prevents_start_safely(
    secret: str | None, monkeypatch: pytest.MonkeyPatch
) -> None:
    if secret is None:
        monkeypatch.delenv("CSRF_SECRET_KEY")
    else:
        monkeypatch.setenv("CSRF_SECRET_KEY", secret)
    with pytest.raises(ValidationError) as caught:
        Settings()
    assert "short-private-secret" not in str(caught.value)
    assert "input_value" not in str(caught.value)


@pytest.mark.parametrize(
    "configuration",
    [
        {"csrf_cookie_name": "same", "session_cookie_name": "same"},
        {"guest_session_cookie_name": "same", "csrf_cookie_name": "same"},
        {"csrf_cookie_name": "bad;name"},
        {"csrf_cookie_name": "__Host-csrf"},
        {"guest_session_expire_hours": 0},
        {"guest_session_expire_hours": 8761},
    ],
)
def test_invalid_security_configuration_is_rejected(configuration: dict[str, object]) -> None:
    with pytest.raises(ValidationError):
        Settings(**configuration)  # type: ignore[arg-type]  # Exercise invalid runtime input.
