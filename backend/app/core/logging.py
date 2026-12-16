"""JSON logs with an explicit set of operational fields."""

import json
import logging
from datetime import UTC, datetime
from typing import Any

from app.core.config import Settings

EVENT_FIELDS: dict[str, tuple[str, ...]] = {
    "application_started": ("environment",),
    "application_stopped": ("environment",),
    "request_completed": ("method", "route", "status", "duration_ms", "request_id"),
    "request_failed": ("method", "route", "status", "duration_ms", "exception_type", "request_id"),
    "migration_failed": ("exception_type",),
    "migration_completed": (),
    "admin_bootstrap_failed": ("exception_type",),
    "admin_bootstrap_completed": (),
    "database_unavailable": ("exception_type", "request_id"),
    "orders_expired": ("count",),
    "order_expiration_failed": ("exception_type",),
    "upload_cleanup_failed": ("exception_type",),
    "email_delivery_failed": ("exception_type",),
    "email_delivery_completed": (),
}


class JsonFormatter(logging.Formatter):
    """Never serialize free-form messages, arguments, exceptions or arbitrary extra data."""

    def format(self, record: logging.LogRecord) -> str:
        event: object = getattr(record, "event", None)
        if not isinstance(event, str) or event not in EVENT_FIELDS:
            event = "server_log" if record.name.startswith("uvicorn") else "application_log"

        entry: dict[str, object] = {
            "timestamp": datetime.fromtimestamp(record.created, UTC).isoformat(),
            "level": record.levelname,
            "event": event,
        }
        for field in EVENT_FIELDS.get(event, ()):
            value: object = getattr(record, field, None)
            if value is None or isinstance(value, (str, int, float, bool)):
                entry[field] = value

        return json.dumps(entry, ensure_ascii=False, allow_nan=False)


def build_logging_config(settings: Settings) -> dict[str, Any]:
    return {
        "version": 1,
        "disable_existing_loggers": False,
        "formatters": {"json": {"()": "app.core.logging.JsonFormatter"}},
        "handlers": {
            "console": {
                "class": "logging.StreamHandler",
                "stream": "ext://sys.stdout",
                "formatter": "json",
            },
            "discard": {"class": "logging.NullHandler"},
        },
        "root": {"handlers": ["console"], "level": settings.log_level},
        "loggers": {
            "uvicorn": {"handlers": [], "level": settings.log_level, "propagate": True},
            "uvicorn.error": {"handlers": [], "level": settings.log_level, "propagate": True},
            "uvicorn.access": {"handlers": ["discard"], "propagate": False},
        },
    }
