"""Run reservation expiration without a broker or a separate application image."""

import logging
import signal
import sys
from logging.config import dictConfig
from threading import Event
from types import FrameType

from pydantic import ValidationError
from pydantic_settings import SettingsError
from sqlalchemy.exc import SQLAlchemyError

from app.core.config import Settings, get_settings
from app.core.logging import build_logging_config
from app.db.session import Database
from app.management.arguments import SafeArgumentParser
from app.services.order_expiration import expire_orders

logger = logging.getLogger("midori.expiration")


def run_worker(database: Database, settings: Settings, stop: Event, *, once: bool = False) -> int:
    while not stop.is_set():
        try:
            with database.sessions() as session:
                count = expire_orders(
                    session, batch_size=settings.order_expiration_batch_size, stop=stop
                )
            logger.info(
                "Expiration pass completed", extra={"event": "orders_expired", "count": count}
            )
        except (SQLAlchemyError, RuntimeError) as error:
            logger.error(
                "Expiration pass failed",
                extra={"event": "order_expiration_failed", "exception_type": type(error).__name__},
            )
            if once:
                return 1
            stop.wait(settings.order_expiration_interval_seconds)
            continue
        if once:
            return 0
        if count < settings.order_expiration_batch_size:
            stop.wait(settings.order_expiration_interval_seconds)
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = SafeArgumentParser(description="Expire overdue order reservations")
    parser.add_argument("--once", action="store_true", help="Run one bounded pass and exit")
    arguments = parser.parse_args(argv)
    try:
        settings = get_settings()
    except ValidationError, SettingsError:
        print(
            "Invalid expiration configuration. Check database access and settings.", file=sys.stderr
        )
        return 1
    dictConfig(build_logging_config(settings))
    stop = Event()

    def stop_worker(signum: int, frame: FrameType | None) -> None:
        stop.set()

    previous = {name: signal.signal(name, stop_worker) for name in (signal.SIGINT, signal.SIGTERM)}
    database: Database | None = None
    try:
        database = Database.from_settings(settings)
        return run_worker(database, settings, stop, once=arguments.once)
    except SQLAlchemyError, RuntimeError:
        print("Order expiration failed. Check database access and migrations.", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        return 130
    finally:
        if database is not None:
            database.dispose()
        for name, handler in previous.items():
            signal.signal(name, handler)


if __name__ == "__main__":
    raise SystemExit(main())
