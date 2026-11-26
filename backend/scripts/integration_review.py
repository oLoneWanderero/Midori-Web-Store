"""Run the real browser stack against a disposable PostgreSQL cluster."""

import argparse
import json
import os
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from contextlib import ExitStack
from email.message import EmailMessage
from pathlib import Path
from urllib.error import URLError
from urllib.request import urlopen

from alembic import command
from alembic.config import Config
from fastapi import FastAPI
from sqlalchemy import URL

from app.core.config import Settings
from app.core.passwords import hash_password
from app.db.session import Database
from app.main import create_app
from app.models import User, UserRole
from app.services.catalog_seed import seed_catalog
from app.services.email_delivery import get_mail_sender
from scripts.check_postgres import run_process

BACKEND = Path(__file__).resolve().parents[1]
FRONTEND = BACKEND.parent / "frontend"
REVIEW_PASSWORD = "ReviewPass123!"


class ReviewMailSender:
    """Record test mail only inside the disposable runner's temporary directory."""

    def __init__(self, directory: Path) -> None:
        self.directory = directory

    def send(self, message: EmailMessage) -> None:
        payload = {"to": str(message["To"]), "text": message.get_content()}
        destination = self.directory / f"{secrets.token_hex(16)}.json"
        destination.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")


def review_app() -> FastAPI:
    # The review server must never fall back to the developer's .env.
    app = create_app(Settings(_env_file=None))
    mailbox = os.environ.get("MIDORI_INTEGRATION_MAILBOX")
    if mailbox:
        sender = ReviewMailSender(Path(mailbox))
        app.dependency_overrides[get_mail_sender] = lambda: sender
    return app


def free_port() -> int:
    with socket.socket() as reservation:
        reservation.bind(("127.0.0.1", 0))
        return int(reservation.getsockname()[1])


def wait_ready(url: str, process: subprocess.Popen[bytes]) -> None:
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise RuntimeError("Review service exited before becoming ready")
        try:
            with urlopen(url, timeout=1) as response:
                if response.status == 200:
                    return
        except URLError:
            time.sleep(0.2)
    raise RuntimeError("Review service did not become ready")


def stop_service(process: subprocess.Popen[bytes]) -> None:
    if process.poll() is None:
        process.terminate()
        try:
            process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout=10)


def seed(settings: Settings) -> None:
    database = Database.from_settings(settings)
    try:
        config = Config(str(BACKEND / "alembic.ini"))
        with database.engine.connect() as connection:
            config.attributes["connection"] = connection
            command.upgrade(config, "head")
        with database.sessions() as session:
            seed_catalog(session)
        password_hash = hash_password(REVIEW_PASSWORD)
        with database.sessions.begin() as session:
            session.add_all(
                User(
                    name=f"Review {role.value}",
                    email=f"{role.value.lower()}@review.example.com",
                    password_hash=password_hash,
                    role=role,
                )
                for role in UserRole
            )
    finally:
        database.dispose()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--postgres-bin", type=Path, required=True)
    parser.add_argument("--frontend-port", type=int, default=5174)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true", help="Run live frontend API tests and stop")
    mode.add_argument("--stop-file", type=Path, help="Keep services running until this file exists")
    args = parser.parse_args()
    if not 1 <= args.frontend_port <= 65535:
        parser.error("Frontend port must be between 1 and 65535")
    if args.stop_file is not None and args.stop_file.exists():
        parser.error("The stop file must not exist before starting the review")
    suffix = ".exe" if os.name == "nt" else ""
    postgres_bin = args.postgres_bin.resolve()
    initdb, pg_ctl = postgres_bin / f"initdb{suffix}", postgres_bin / f"pg_ctl{suffix}"
    node = shutil.which("node")
    if not initdb.is_file() or not pg_ctl.is_file() or node is None:
        parser.error("PostgreSQL binaries and Node.js must be available")
    with socket.socket() as reservation:
        reservation.bind(("127.0.0.1", args.frontend_port))
    with (
        tempfile.TemporaryDirectory(prefix="midori-integration-") as temporary,
        ExitStack() as stack,
    ):
        directory = Path(temporary)
        data, password_file = directory / "data", directory / "password"
        password = secrets.token_urlsafe(32)
        password_file.write_text(password, encoding="utf-8")
        run_process(
            [
                str(initdb),
                "-D",
                str(data),
                "--username=midori_review",
                "--auth=scram-sha-256",
                f"--pwfile={password_file}",
                "--encoding=UTF8",
                "--locale=C",
            ]
        )
        password_file.unlink()
        database_port, api_port = free_port(), free_port()
        run_process(
            [
                str(pg_ctl),
                "-D",
                str(data),
                "-l",
                str(directory / "postgres.log"),
                "-o",
                f"-h 127.0.0.1 -p {database_port}",
                "-t",
                "20",
                "-w",
                "start",
            ]
        )
        stack.callback(
            run_process, [str(pg_ctl), "-D", str(data), "-m", "fast", "-t", "20", "-w", "stop"]
        )
        database_url = URL.create(
            "postgresql+psycopg",
            username="midori_review",
            password=password,
            host="127.0.0.1",
            port=database_port,
            database="postgres",
        ).render_as_string(hide_password=False)
        origin, api_url = f"http://127.0.0.1:{args.frontend_port}", f"http://127.0.0.1:{api_port}"
        cookie_prefix = f"midori_review_{secrets.token_hex(4)}"
        settings = Settings(
            _env_file=None,
            database_url=database_url,
            csrf_secret_key=secrets.token_urlsafe(48),
            upload_dir=directory / "uploads",
            cors_origins=(origin,),
            environment="test",
            session_cookie_name=f"{cookie_prefix}_session",
            guest_session_cookie_name=f"{cookie_prefix}_guest",
            csrf_cookie_name=f"{cookie_prefix}_csrf",
            # The suite reuses these accounts across scenarios within one login window.
            login_account_limit=100,
            login_ip_limit=1000,
        )
        seed(settings)
        environment = os.environ | {
            "DATABASE_URL": database_url,
            "CSRF_SECRET_KEY": settings.csrf_secret_key.get_secret_value(),
            "UPLOAD_DIR": str(settings.upload_dir),
            "CORS_ORIGINS": json.dumps([origin]),
            "TRUSTED_HOSTS": '["127.0.0.1", "localhost"]',
            "ENVIRONMENT": "test",
            "SESSION_COOKIE_NAME": settings.session_cookie_name,
            "GUEST_SESSION_COOKIE_NAME": settings.guest_session_cookie_name,
            "CSRF_COOKIE_NAME": settings.csrf_cookie_name,
            "LOGIN_ACCOUNT_LIMIT": str(settings.login_account_limit),
            "LOGIN_IP_LIMIT": str(settings.login_ip_limit),
            "VITE_API_BASE_URL": api_url + "/api/v1",
            "VITE_USE_MOCK_API": "false",
            "VITE_CSRF_COOKIE_NAME": settings.csrf_cookie_name,
            "API_PROXY_TARGET": api_url,
            "VITE_INTEGRATION_ORIGIN": origin,
            "VITE_INTEGRATION_GUEST_COOKIE_NAME": settings.guest_session_cookie_name,
            "VITE_INTEGRATION_SESSION_COOKIE_NAME": settings.session_cookie_name,
        }
        mailbox = directory / "mailbox"
        mailbox.mkdir()
        environment["MIDORI_INTEGRATION_MAILBOX"] = str(mailbox)
        log = stack.enter_context((directory / "services.log").open("wb"))
        flags = 0
        if sys.platform == "win32":
            flags = subprocess.CREATE_NO_WINDOW
        api = subprocess.Popen(
            [
                sys.executable,
                "-m",
                "uvicorn",
                "scripts.integration_review:review_app",
                "--factory",
                "--host",
                "127.0.0.1",
                "--port",
                str(api_port),
                "--no-access-log",
            ],
            cwd=BACKEND,
            env=environment,
            stdout=log,
            stderr=log,
            creationflags=flags,
        )
        stack.callback(stop_service, api)
        wait_ready(api_url + "/api/v1/health/ready", api)
        vite = subprocess.Popen(
            [
                node,
                str(FRONTEND / "node_modules/vite/bin/vite.js"),
                "--host",
                "127.0.0.1",
                "--port",
                str(args.frontend_port),
                "--strictPort",
            ],
            cwd=FRONTEND,
            env=environment,
            stdout=log,
            stderr=log,
            creationflags=flags,
        )
        stack.callback(stop_service, vite)
        wait_ready(origin, vite)
        print(f"Disposable review: {origin}; API: {api_url}/docs", flush=True)
        print(
            f"Accounts: customer/staff/admin@review.example.com; password: {REVIEW_PASSWORD}",
            flush=True,
        )
        if args.stop_file is not None:
            print(f"Temporary database only. Create {args.stop_file} to stop.", flush=True)
            while not args.stop_file.exists():
                if api.poll() is not None or vite.poll() is not None:
                    raise RuntimeError("A review service stopped unexpectedly")
                time.sleep(0.25)
            return 0
        if not args.check:
            print(
                "Temporary database only. Enter 'test' for live API checks; Enter to stop.",
                flush=True,
            )
        while True:
            action = "test" if args.check else input().strip()
            if action != "test":
                return 0
            result = subprocess.run(
                [
                    node,
                    str(FRONTEND / "node_modules/vitest/vitest.mjs"),
                    "run",
                    "--config",
                    "vitest.integration.config.ts",
                ],
                cwd=FRONTEND,
                env=environment,
                check=False,
            )
            if args.check:
                return result.returncode
            print(f"Live API checks exited with {result.returncode}. Enter to stop.", flush=True)


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except KeyboardInterrupt, EOFError:
        raise SystemExit(0) from None
