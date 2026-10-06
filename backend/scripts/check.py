"""Run local backend checks with the current Python interpreter."""

import subprocess
import sys
from pathlib import Path


def main() -> int:
    backend_directory = Path(__file__).resolve().parents[1]
    required_version = (backend_directory / ".python-version").read_text().strip()
    current_version = ".".join(map(str, sys.version_info[:3]))
    if current_version != required_version:
        print(f"Python {required_version} is required; found {current_version}.", flush=True)
        return 1

    commands = [
        ("ruff", "format", "--check", "."),
        ("ruff", "check", "."),
        ("mypy",),
        ("pytest",),
    ]
    for command in commands:
        print(f"Running {' '.join(command)}", flush=True)
        result = subprocess.run(
            [sys.executable, "-m", *command],
            cwd=backend_directory,
            check=False,
        )
        if (
            command == ("pytest",)
            and result.returncode == 5
            and not (backend_directory / "app" / "main.py").exists()
        ):
            print("No backend tests collected: the application is not implemented yet.", flush=True)
            continue
        if result.returncode != 0:
            return result.returncode
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
