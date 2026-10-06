"""Validated settings loaded from the process environment and local .env."""

from functools import lru_cache
from ipaddress import IPv4Address
from pathlib import Path
from typing import Literal

from pydantic import Field, IPvAnyAddress, SecretStr, field_validator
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
    db_pool_size: int = Field(default=5, ge=1, le=50)
    db_max_overflow: int = Field(default=5, ge=0, le=50)
    db_pool_timeout: int = Field(default=10, ge=1, le=120)
    db_connect_timeout: int = Field(default=5, ge=1, le=60)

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
