"""Safe CLI parsing, bounded one-shot runs, failure logs and clean shutdown."""

import json
import logging
import signal
from datetime import UTC, datetime, timedelta
from threading import Event

import pytest
from order_helpers import saved_order
from sqlalchemy import select

from app.core.config import Settings
from app.core.logging import JsonFormatter
from app.db.session import Database
from app.management import expire_orders as worker
from app.models import Order, OrderStatus, Sku
from app.services.catalog_seed import seed_catalog


@pytest.mark.parametrize("arguments", [["--help"], ["--invalid", "private-value"]])
def test_help_and_invalid_arguments_do_not_load_credentials(
    arguments: list[str], monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def unexpected() -> Settings:
        pytest.fail("Arguments must be processed before settings")

    monkeypatch.setattr(worker, "get_settings", unexpected)
    with pytest.raises(SystemExit) as failure:
        worker.main(arguments)
    assert failure.value.code == (0 if arguments == ["--help"] else 2)
    output = capsys.readouterr()
    assert "private-value" not in output.out + output.err


def test_invalid_settings_never_echo_secrets(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def invalid() -> Settings:
        return Settings(database_url="private-value")

    monkeypatch.setattr(worker, "get_settings", invalid)
    assert worker.main(["--once"]) == 1
    assert "private-value" not in capsys.readouterr().err


@pytest.mark.postgres
def test_one_shot_worker_returns_success_without_due_orders(
    migrated_database: Database, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.INFO, logger="midori.expiration")
    assert worker.run_worker(migrated_database, Settings(), Event(), once=True) == 0
    entries = [
        json.loads(JsonFormatter().format(record))
        for record in caplog.records
        if record.name == "midori.expiration"
    ]
    assert entries[-1]["event"] == "orders_expired" and entries[-1]["count"] == 0


@pytest.mark.postgres
def test_worker_failure_is_safe_and_once_returns_nonzero(
    migrated_database: Database, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.ERROR, logger="midori.expiration")

    def failure(*args: object, **kwargs: object) -> int:
        raise RuntimeError("private-password private-public-id")

    monkeypatch.setattr(worker, "expire_orders", failure)
    assert worker.run_worker(migrated_database, Settings(), Event(), once=True) == 1
    entries = [
        JsonFormatter().format(record)
        for record in caplog.records
        if record.name == "midori.expiration"
    ]
    assert "private-" not in "".join(entries)


@pytest.mark.postgres
def test_stopped_worker_does_not_start_another_transaction(
    migrated_database: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    stop = Event()
    stop.set()

    def unexpected(*args: object, **kwargs: object) -> int:
        pytest.fail("A stopped worker must not start a pass")

    monkeypatch.setattr(worker, "expire_orders", unexpected)
    assert worker.run_worker(migrated_database, Settings(), stop) == 0


@pytest.mark.postgres
def test_main_expires_a_real_order_and_restores_signal_handlers(
    migrated_database: Database,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    with migrated_database.sessions() as session:
        seed_catalog(session, product_count=3)
        sku = session.scalar(select(Sku).order_by(Sku.id).offset(1).limit(1))
        assert sku is not None
    order = saved_order(
        migrated_database, None, [sku], created_at=datetime.now(UTC) - timedelta(days=2)
    )
    settings = Settings(
        database_url=migrated_database.engine.url.render_as_string(hide_password=False)
    )
    handlers = {name: signal.getsignal(name) for name in (signal.SIGINT, signal.SIGTERM)}
    monkeypatch.setattr(worker, "get_settings", lambda: settings)
    monkeypatch.setattr(worker, "dictConfig", lambda config: None)
    assert worker.main(["--once"]) == 0
    assert {name: signal.getsignal(name) for name in handlers} == handlers
    with migrated_database.sessions() as session:
        assert (
            session.scalar(select(Order.status).where(Order.id == order.id)) is OrderStatus.EXPIRED
        )
