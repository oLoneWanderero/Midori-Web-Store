"""Health checks remain safe and useful when PostgreSQL is unavailable."""

import json
import logging
import socket

import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr
from sqlalchemy import URL
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.logging import JsonFormatter
from app.db.session import get_session
from app.main import create_app


def test_liveness_does_not_request_a_database_session() -> None:
    app = create_app(Settings())

    def unexpected_session() -> Session:
        pytest.fail("Liveness must not acquire a database session")

    app.dependency_overrides[get_session] = unexpected_session
    with TestClient(app) as client:
        response = client.get("/api/v1/health/live")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}
    assert response.headers["Cache-Control"] == "no-store"


@pytest.mark.parametrize("environment", ["development", "production"])
def test_readiness_detects_refused_connection_without_disclosure(
    environment: str, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.INFO)
    # Reserve a local port without listening, so no installed database is contacted.
    with socket.socket() as reservation:
        reservation.bind(("127.0.0.1", 0))
        url = URL.create(
            "postgresql+psycopg",
            username="private-user",
            password="private-password",
            host="127.0.0.1",
            port=reservation.getsockname()[1],
            database="private-database",
        )
        settings = Settings(
            environment=environment,
            database_url=SecretStr(url.render_as_string(hide_password=False)),
            db_connect_timeout=1,
        )
        with TestClient(create_app(settings)) as client:
            assert client.get("/api/v1/health/live").status_code == 200
            response = client.get("/api/v1/health/ready")
            assert client.get("/api/v1/health/live").status_code == 200

    assert response.status_code == 503
    assert response.json()["error"] == {
        "code": "UNAVAILABLE",
        "message": "Сервис временно недоступен. Попробуйте ещё раз.",
        "details": {},
    }
    assert response.json()["request_id"] == response.headers["X-Request-ID"]
    assert response.headers["Cache-Control"] == "no-store"
    assert "private-" not in response.text
    entries = [json.loads(JsonFormatter().format(record)) for record in caplog.records]
    errors = [entry for entry in entries if entry["event"] == "database_unavailable"]
    assert len(errors) == 1
    assert errors[0]["exception_type"] == "OperationalError"
    assert errors[0]["request_id"] == response.headers["X-Request-ID"]
    assert "private-" not in json.dumps(entries)


def test_openapi_describes_success_and_unavailability() -> None:
    schema = create_app(Settings()).openapi()
    paths = schema["paths"]
    assert paths["/api/v1/health/live"]["get"]["operationId"] == "health_live"
    readiness = paths["/api/v1/health/ready"]["get"]
    assert readiness["operationId"] == "health_ready"
    for status, model in (("200", "HealthResponse"), ("503", "ErrorResponse")):
        assert readiness["responses"][status]["content"]["application/json"]["schema"] == {
            "$ref": f"#/components/schemas/{model}",
        }
