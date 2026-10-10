"""Start the API with the validated settings and safe logging configuration."""

import sys

import uvicorn
from pydantic import ValidationError
from pydantic_settings import SettingsError

from app.core.config import get_settings
from app.core.logging import build_logging_config


def main() -> int:
    try:
        settings = get_settings()
    except ValidationError as error:
        # ValidationError.errors() includes input by default; never print its full contents.
        fields = sorted({str(item["loc"][0]) for item in error.errors(include_input=False)})
        print(f"Invalid configuration fields: {', '.join(fields)}", file=sys.stderr)
        return 1
    except SettingsError:
        print(
            "Invalid configuration. Check JSON arrays in CORS_ORIGINS and TRUSTED_HOSTS.",
            file=sys.stderr,
        )
        return 1

    uvicorn.run(
        "app.main:create_app",
        factory=True,
        host=str(settings.host),
        port=settings.port,
        log_config=build_logging_config(settings),
        access_log=False,
        proxy_headers=False,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
