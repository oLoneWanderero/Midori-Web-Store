"""Browser policy, host validation and error responses share the same request boundary."""

import json
import logging
from uuid import UUID

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.core.config import Settings
from app.core.errors import ApiError
from app.core.logging import JsonFormatter
from app.main import create_app

ORIGIN = "http://127.0.0.1:5173"


def test_network_settings_use_json_arrays(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("CORS_ORIGINS", json.dumps([ORIGIN, "https://shop.example.com/"]))
    monkeypatch.setenv("TRUSTED_HOSTS", '["api.example.com", "*.shop.example.com", "[::1]"]')
    settings = Settings()
    assert settings.cors_origins == (ORIGIN, "https://shop.example.com")
    assert settings.trusted_hosts == ("api.example.com", "*.shop.example.com", "[::1]")


def test_default_policy_does_not_allow_arbitrary_origins_or_hosts(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("TRUSTED_HOSTS")
    monkeypatch.delenv("CORS_ORIGINS")
    settings = Settings()
    assert settings.cors_origins == ()
    assert settings.trusted_hosts == ("localhost", "127.0.0.1", "[::1]")


@pytest.mark.parametrize(
    "origin",
    [
        "*",
        "null",
        "ftp://example.com",
        "https://*.example.com",
        "https://example.com/path",
        "https://example.com?secret=value",
        "https://example.com#fragment",
        "https://private-user:private-password@example.com",
        "http://localhost:65536",
    ],
)
def test_invalid_origins_are_rejected_without_input_disclosure(origin: str) -> None:
    with pytest.raises(ValidationError) as caught:
        Settings(cors_origins=(origin,))
    assert "private-password" not in str(caught.value)
    assert "input_value" not in str(caught.value)


@pytest.mark.parametrize(
    "host",
    [
        "*",
        "",
        "https://example.com",
        "localhost:8000",
        "example.com/path",
        "user@example.com",
        "foo.*.example.com",
        "-example.com",
        "[invalid]",
    ],
)
def test_invalid_trusted_hosts_are_rejected(host: str) -> None:
    with pytest.raises(ValidationError):
        Settings(trusted_hosts=(host,))


def test_empty_host_allowlist_is_rejected() -> None:
    with pytest.raises(ValidationError):
        Settings(trusted_hosts=())


@pytest.mark.parametrize("origin", [ORIGIN, "http://localhost:5173"])
def test_allowed_origin_can_read_liveness_and_request_id(origin: str) -> None:
    app = create_app(Settings(cors_origins=(ORIGIN, "http://localhost:5173")))
    with TestClient(app) as client:
        response = client.get("/api/v1/health/live", headers={"Origin": origin})
    assert response.status_code == 200
    assert response.headers["Access-Control-Allow-Origin"] == origin
    assert response.headers["Access-Control-Allow-Credentials"] == "true"
    assert response.headers["Access-Control-Expose-Headers"] == "X-Request-ID, Retry-After"
    assert "Origin" in response.headers["Vary"]
    UUID(response.headers["X-Request-ID"])


@pytest.mark.parametrize("origin", ["http://127.0.0.1:5174", "https://foreign.example.com", "null"])
def test_disallowed_origin_is_not_granted_browser_access(origin: str) -> None:
    with TestClient(create_app(Settings(cors_origins=(ORIGIN,)))) as client:
        response = client.get("/api/v1/health/live", headers={"Origin": origin})
    # CORS is a browser response policy, not authentication or a replacement for CSRF.
    assert response.status_code == 200
    assert "Access-Control-Allow-Origin" not in response.headers


def test_allowed_preflight_supports_cookie_requests_csrf_and_idempotency(
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.INFO, logger="midori.requests")
    with TestClient(create_app(Settings(cors_origins=(ORIGIN,)))) as client:
        response = client.options(
            "/api/v1/health/live",
            headers={
                "Origin": ORIGIN,
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "content-type, x-csrf-token, idempotency-key",
            },
        )
    assert response.status_code == 200
    assert response.headers["Access-Control-Allow-Origin"] == ORIGIN
    assert response.headers["Access-Control-Allow-Credentials"] == "true"
    assert "POST" in response.headers["Access-Control-Allow-Methods"]
    allowed_headers = response.headers["Access-Control-Allow-Headers"].lower()
    assert all(
        name in allowed_headers for name in ("content-type", "x-csrf-token", "idempotency-key")
    )
    entries = [json.loads(JsonFormatter().format(record)) for record in caplog.records]
    assert entries[0]["request_id"] == response.headers["X-Request-ID"]
    assert entries[0]["status"] == 200


@pytest.mark.parametrize(
    "overrides",
    [
        {"Origin": "https://foreign.example.com"},
        {"Access-Control-Request-Method": "TRACE"},
        {"Access-Control-Request-Headers": "X-Unknown-Header"},
    ],
)
def test_disallowed_preflight_is_rejected(overrides: dict[str, str]) -> None:
    with TestClient(create_app(Settings(cors_origins=(ORIGIN,)))) as client:
        response = client.options(
            "/api/v1/health/live",
            headers={
                "Origin": ORIGIN,
                "Access-Control-Request-Method": "POST",
                **overrides,
            },
        )
    assert response.status_code == 400
    UUID(response.headers["X-Request-ID"])
    if "Origin" in overrides:
        assert "Access-Control-Allow-Origin" not in response.headers


@pytest.mark.parametrize("status", [404, 422, 500, 503])
def test_browser_can_read_api_errors_including_unhandled_failures(status: int) -> None:
    app = create_app(Settings(cors_origins=(ORIGIN,)))

    @app.get("/probe")
    def probe(value: int = 1) -> None:
        if status == 500:
            raise RuntimeError("private-exception-data")
        raise ApiError(status, "PROBE", "Операция недоступна.")

    path = "/probe?value=private-input" if status == 422 else "/probe"
    with TestClient(app, raise_server_exceptions=False) as client:
        response = client.get(path, headers={"Origin": ORIGIN})
    assert response.status_code == status
    assert response.headers["Access-Control-Allow-Origin"] == ORIGIN
    assert response.json()["request_id"] == response.headers["X-Request-ID"]
    assert response.headers["Cache-Control"] == "no-store"
    assert "private-" not in response.text


@pytest.mark.parametrize("host", ["localhost:8000", "127.0.0.1:8000", "[::1]:8000"])
def test_local_hosts_are_accepted(host: str) -> None:
    app = create_app(Settings(trusted_hosts=("localhost", "127.0.0.1", "[::1]")))
    with TestClient(app) as client:
        response = client.get("/api/v1/health/live", headers={"Host": host})
    assert response.status_code == 200


@pytest.mark.parametrize("host", ["foreign.example.com", "localhost.evil.example.com", "bad/host"])
def test_untrusted_host_never_reaches_endpoint(host: str) -> None:
    app = create_app(Settings(trusted_hosts=("localhost",), cors_origins=(ORIGIN,)))

    @app.get("/probe")
    def probe() -> None:
        pytest.fail("Rejected hosts must not reach an endpoint")

    with TestClient(app) as client:
        response = client.get("/probe", headers={"Host": host, "Origin": ORIGIN})
    assert response.status_code == 400
    assert "Access-Control-Allow-Origin" not in response.headers
    UUID(response.headers["X-Request-ID"])


def test_untrusted_host_is_rejected_before_cors_preflight() -> None:
    app = create_app(Settings(trusted_hosts=("localhost",), cors_origins=(ORIGIN,)))
    with TestClient(app) as client:
        response = client.options(
            "/api/v1/health/live",
            headers={
                "Host": "foreign.example.com",
                "Origin": ORIGIN,
                "Access-Control-Request-Method": "GET",
            },
        )
    assert response.status_code == 400
    assert "Access-Control-Allow-Origin" not in response.headers
    UUID(response.headers["X-Request-ID"])


def test_explicit_host_wildcard_accepts_subdomain_but_not_root() -> None:
    with TestClient(create_app(Settings(trusted_hosts=("*.example.com",)))) as client:
        assert (
            client.get("/api/v1/health/live", headers={"Host": "api.example.com"}).status_code
            == 200
        )
        assert client.get("/api/v1/health/live", headers={"Host": "example.com"}).status_code == 400


def test_requests_without_origin_do_not_receive_cors_grants() -> None:
    with TestClient(create_app(Settings(cors_origins=(ORIGIN,)))) as client:
        response = client.get("/api/v1/health/live")
    assert response.status_code == 200
    assert "Access-Control-Allow-Origin" not in response.headers
