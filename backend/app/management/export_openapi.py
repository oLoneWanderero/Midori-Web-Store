"""Export the implemented API contract without environment files or a database connection."""

import argparse
import json
from pathlib import Path

from pydantic import SecretStr

from app.core.config import Settings
from app.main import create_app

OPENAPI_FILE = Path(__file__).resolve().parents[2] / "openapi.json"


def schema_json() -> str:
    # Schema generation never enters lifespan. An unused URL and fixed defaults avoid
    # loading developer credentials or validating unrelated deployment settings.
    settings = Settings.model_construct(environment="test", database_url=SecretStr(""))
    schema = create_app(settings).openapi()
    return json.dumps(schema, ensure_ascii=False, indent=2, sort_keys=True) + "\n"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Export the current OpenAPI contract")
    parser.add_argument("--output", type=Path, default=OPENAPI_FILE)
    parser.add_argument("--check", action="store_true", help="Fail if the saved contract is stale")
    args = parser.parse_args(argv)
    expected = schema_json()
    if args.check:
        if not args.output.is_file() or args.output.read_text(encoding="utf-8") != expected:
            print(
                "OpenAPI snapshot is missing or outdated. "
                "Run python -m app.management.export_openapi."
            )
            return 1
        print("OpenAPI snapshot is current.")
        return 0

    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(expected, encoding="utf-8", newline="\n")
    print("OpenAPI snapshot exported.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
