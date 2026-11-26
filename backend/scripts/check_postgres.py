"""Run backend checks against a disposable local PostgreSQL cluster."""

import argparse
import os
import secrets
import socket
import subprocess
import sys
import tempfile
from pathlib import Path

from sqlalchemy import URL


def run_process(command: list[str], *, timeout: int = 30) -> None:
    creation_flags = 0
    if sys.platform == "win32":
        creation_flags = subprocess.CREATE_NO_WINDOW
    result = subprocess.run(
        command,
        # A background postgres process can inherit pipes and keep communicate() waiting on Windows.
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        creationflags=creation_flags,
        timeout=timeout,
        check=False,
    )
    if result.returncode:
        raise RuntimeError(f"{Path(command[0]).stem} exited with code {result.returncode}")


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Check backend using an isolated PostgreSQL cluster"
    )
    parser.add_argument("--postgres-bin", type=Path, required=True)
    parser.add_argument(
        "--catalog-plans",
        action="store_true",
        help="Measure catalog and rating queries on dedicated fixtures instead of running tests",
    )
    args = parser.parse_args()
    executable_suffix = ".exe" if os.name == "nt" else ""
    postgres_bin = args.postgres_bin.resolve()
    initdb = postgres_bin / f"initdb{executable_suffix}"
    pg_ctl = postgres_bin / f"pg_ctl{executable_suffix}"
    if not initdb.is_file() or not pg_ctl.is_file():
        parser.error("--postgres-bin must contain initdb and pg_ctl")

    with socket.socket() as reservation:
        reservation.bind(("127.0.0.1", 0))
        port = reservation.getsockname()[1]

    backend_directory = Path(__file__).resolve().parents[1]
    password = secrets.token_urlsafe(32)
    # TemporaryDirectory owns this exact path; no user database directory is accepted or removed.
    with tempfile.TemporaryDirectory(prefix="midori-postgres-") as temporary:
        directory = Path(temporary)
        data = directory / "data"
        password_file = directory / "password"
        password_file.write_text(password, encoding="utf-8")
        run_process(
            [
                str(initdb),
                "-D",
                str(data),
                "--username=midori_test",
                "--auth=scram-sha-256",
                f"--pwfile={password_file}",
                "--encoding=UTF8",
                "--locale=C",
            ]
        )
        password_file.unlink()
        stop_command = [str(pg_ctl), "-D", str(data), "-m", "fast", "-t", "20", "-w", "stop"]
        try:
            run_process(
                [
                    str(pg_ctl),
                    "-D",
                    str(data),
                    "-l",
                    str(directory / "postgres.log"),
                    "-o",
                    f"-h 127.0.0.1 -p {port}",
                    "-t",
                    "20",
                    "-w",
                    "start",
                ]
            )
            environment = os.environ.copy()
            environment["TEST_DATABASE_URL"] = URL.create(
                "postgresql+psycopg",
                username="midori_test",
                password=password,
                host="127.0.0.1",
                port=port,
                database="postgres",
            ).render_as_string(hide_password=False)
            script = "catalog_plans.py" if args.catalog_plans else "check.py"
            print(f"Running {script} with an isolated PostgreSQL server", flush=True)
            command = (
                [sys.executable, "-m", "scripts.catalog_plans"]
                if args.catalog_plans
                else [sys.executable, str(backend_directory / "scripts" / script)]
            )
            result = subprocess.run(
                command,
                cwd=backend_directory,
                env=environment,
                check=False,
            )
        finally:
            if (data / "postmaster.pid").exists():
                run_process(stop_command)
        return result.returncode


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, RuntimeError, subprocess.TimeoutExpired) as error:
        print(f"PostgreSQL checks could not complete ({type(error).__name__}).", file=sys.stderr)
        raise SystemExit(1) from None
