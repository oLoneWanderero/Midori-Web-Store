"""Validated settings loaded from the process environment and local .env."""

import re
from functools import lru_cache
from ipaddress import IPv4Address, IPv6Address
from pathlib import Path
from typing import Literal

from pydantic import AnyHttpUrl, Field, IPvAnyAddress, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy.engine import make_url
from sqlalchemy.exc import ArgumentError

ENV_FILE = Path(__file__).resolve().parents[3] / ".env"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=ENV_FILE,
        env_file_encoding="utf-8",
        extra="ignore",
        frozen=True,
        hide_input_in_errors=True,
    )

    environment: Literal["development", "test", "production"] = "development"
    host: IPvAnyAddress = Field(default=IPv4Address("127.0.0.1"), validation_alias="APP_HOST")
    port: int = Field(default=8000, ge=1, le=65535, validation_alias="APP_PORT")
    log_level: Literal["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"] = "INFO"
    database_url: SecretStr
    csrf_secret_key: SecretStr = Field(min_length=32, max_length=512)
    session_cookie_name: str = "midori_session"
    session_expire_hours: int = Field(default=24, ge=1, le=720)
    login_account_limit: int = Field(default=5, ge=1, le=1000)
    login_ip_limit: int = Field(default=30, ge=1, le=10000)
    login_window_seconds: int = Field(default=900, ge=1, le=86400)
    guest_session_cookie_name: str = "midori_guest_session"
    guest_session_expire_hours: int = Field(default=720, ge=1, le=8760)
    order_initial_reservation_hours: int = Field(default=24, ge=1, le=8760)
    order_pickup_reservation_hours: int = Field(default=48, ge=1, le=8760)
    order_expiration_interval_seconds: int = Field(default=60, ge=1, le=3600)
    order_expiration_batch_size: int = Field(default=100, ge=1, le=1000)
    order_lookup_limit: int = Field(default=60, ge=1, le=10000)
    order_lookup_window_seconds: int = Field(default=60, ge=1, le=86400)
    upload_dir: Path = ENV_FILE.parent / "uploads"
    max_upload_size: int = Field(default=5 * 1024 * 1024, ge=1, le=20 * 1024 * 1024)
    max_upload_pixels: int = Field(default=16_000_000, ge=1, le=32_000_000)
    csrf_cookie_name: str = "csrf_token"
    db_pool_size: int = Field(default=5, ge=1, le=50)
    db_max_overflow: int = Field(default=5, ge=0, le=50)
    db_pool_timeout: int = Field(default=10, ge=1, le=120)
    db_connect_timeout: int = Field(default=5, ge=1, le=60)
    cors_origins: tuple[str, ...] = ()
    trusted_hosts: tuple[str, ...] = Field(
        default=("localhost", "127.0.0.1", "[::1]"), min_length=1
    )

    @field_validator("session_cookie_name", "guest_session_cookie_name", "csrf_cookie_name")
    @classmethod
    def validate_cookie_name(cls, value: str) -> str:
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", value):
            raise ValueError(
                "Cookie names must contain only letters, digits, hyphens or underscores"
            )
        # Prefixes have browser-enforced semantics; the readable CSRF cookie uses Path=/.
        if value.startswith("__"):
            raise ValueError("Reserved cookie prefixes are not supported")
        return value

    @field_validator("upload_dir")
    @classmethod
    def resolve_upload_dir(cls, value: Path) -> Path:
        return (value if value.is_absolute() else ENV_FILE.parent / value).resolve()

    @model_validator(mode="after")
    def validate_distinct_cookie_names(self) -> Settings:
        if (
            len({self.session_cookie_name, self.guest_session_cookie_name, self.csrf_cookie_name})
            != 3
        ):
            raise ValueError("Session, guest and CSRF cookie names must differ")
        return self

    @property
    def secure_cookies(self) -> bool:
        return self.environment == "production"

    @field_validator("cors_origins")
    @classmethod
    def validate_cors_origins(cls, origins: tuple[str, ...]) -> tuple[str, ...]:
        normalized = []
        for origin in origins:
            url = AnyHttpUrl(origin)
            if (
                not url.host
                or "*" in url.host
                or url.username is not None
                or url.password is not None
                or url.path not in (None, "/")
                or url.query is not None
                or url.fragment is not None
            ):
                raise ValueError("CORS origins must contain only HTTP(S) scheme, host and port")
            normalized.append(str(url).removesuffix("/"))
        return tuple(dict.fromkeys(normalized))

    @field_validator("trusted_hosts")
    @classmethod
    def validate_trusted_hosts(cls, hosts: tuple[str, ...]) -> tuple[str, ...]:
        normalized = []
        for host in hosts:
            if host.startswith("[") and host.endswith("]"):
                IPv6Address(host[1:-1])
            else:
                domain = host.removeprefix("*.")
                labels = domain.split(".")
                if len(domain) > 253 or not all(
                    re.fullmatch(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?", label)
                    for label in labels
                ):
                    raise ValueError("Trusted hosts must be hostnames without scheme, port or path")
            normalized.append(host.lower())
        return tuple(dict.fromkeys(normalized))

    @field_validator("database_url")
    @classmethod
    def validate_database_url(cls, value: SecretStr) -> SecretStr:
        try:
            url = make_url(value.get_secret_value())
            valid_port = url.port is None or 1 <= url.port <= 65535
        except ArgumentError, ValueError:
            raise ValueError("Invalid PostgreSQL connection URL") from None
        if (
            url.drivername != "postgresql+psycopg"
            or not url.host
            or not url.username
            or not url.password
            or not url.database
            or not valid_port
        ):
            raise ValueError("Use postgresql+psycopg with host, database, user and password")
        return value

    @property
    def docs_enabled(self) -> bool:
        return self.environment != "production"


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()
