import json
import logging
import sys
from datetime import datetime

import pytest

from app.core.config import Settings
from app.core.logging import JsonFormatter, build_logging_config


@pytest.mark.parametrize("logger_name", ["uvicorn.error", "uvicorn.access", "some.library"])
def test_formatter_discards_free_form_data(logger_name: str) -> None:
    try:
        raise ValueError("private-exception")
    except ValueError:
        record = logging.LogRecord(
            logger_name,
            logging.ERROR,
            "private-file",
            1,
            "Request: %s",
            ("private-url",),
            sys.exc_info(),
        )
    record.stack_info = "private-stack"
    record.exc_text = "private-traceback"
    record.__dict__["email"] = "private-email"
    output = JsonFormatter().format(record)
    entry = json.loads(output)
    assert "private-" not in output
    assert entry["level"] == "ERROR"
    offset = datetime.fromisoformat(entry["timestamp"]).utcoffset()
    assert offset is not None and offset.total_seconds() == 0
    assert set(entry) == {"timestamp", "level", "event"}


def test_unknown_event_is_not_echoed() -> None:
    record = logging.makeLogRecord(
        {"name": "midori.application", "event": "private-secret", "msg": "private-message"}
    )
    entry = json.loads(JsonFormatter().format(record))
    assert entry["event"] == "application_log"
    assert "private-" not in json.dumps(entry)


def test_only_event_fields_are_serialized() -> None:
    record = logging.makeLogRecord(
        {
            "event": "application_started",
            "environment": "test",
            "email": "private-email",
            "headers": {"Authorization": "private-token"},
        }
    )
    entry = json.loads(JsonFormatter().format(record))
    assert entry["environment"] == "test"
    assert "private-" not in json.dumps(entry)


def test_server_access_logger_is_disabled() -> None:
    config = build_logging_config(Settings(log_level="WARNING"))
    assert config["root"]["level"] == "WARNING"
    assert config["handlers"]["console"]["formatter"] == "json"
    assert config["loggers"]["uvicorn.access"]["handlers"] == ["discard"]
    assert config["loggers"]["uvicorn.access"]["propagate"] is False
