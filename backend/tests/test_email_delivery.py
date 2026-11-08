"""SMTP connection security, configuration and safe operational failures."""

import logging
import smtplib
import ssl
from email.message import EmailMessage
from unittest.mock import patch

import pytest
from pydantic import SecretStr, ValidationError

from app.core.config import Settings
from app.core.logging import JsonFormatter
from app.services.email_delivery import SmtpMailSender, deliver_email


def test_smtp_uses_verified_tls_full_username_and_the_app_password() -> None:
    settings = Settings(
        smtp_enabled=True,
        smtp_user="midori@example.com",
        smtp_password=SecretStr("private-app-password"),
    )
    message = EmailMessage()
    message["To"] = "recipient@example.com"
    message["Subject"] = "Test"
    message.set_content("test message")
    with patch("app.services.email_delivery.smtplib.SMTP_SSL") as smtp:
        SmtpMailSender(settings).send(message)
        assert smtp.call_args.args == ("smtp.yandex.ru", 465)
        context = smtp.call_args.kwargs["context"]
        assert context.check_hostname and context.verify_mode == ssl.CERT_REQUIRED
        smtp.return_value.__enter__.return_value.login.assert_called_once_with(
            "midori@example.com", "private-app-password"
        )
        assert str(message["From"]) == "Мидори <midori@example.com>"


def test_delivery_failures_never_expose_credentials_recipients_or_links(
    caplog: pytest.LogCaptureFixture,
) -> None:
    class BrokenSender:
        def send(self, message: EmailMessage) -> None:
            raise smtplib.SMTPAuthenticationError(
                535, b"private-app-password recipient@example.com secret-link-token"
            )

    with caplog.at_level(logging.INFO):
        deliver_email(BrokenSender(), EmailMessage())
    logs = "\n".join(JsonFormatter().format(record) for record in caplog.records)
    assert "email_delivery_failed" in logs and "SMTPAuthenticationError" in logs
    assert all(
        value not in logs
        for value in ("private-app-password", "recipient@example.com", "secret-link-token")
    )


@pytest.mark.parametrize(
    "value",
    [
        "http://example.com/path",
        "https://user:secret@example.com",
        "https://example.com?token=secret",
        "https://example.com#token=secret",
    ],
)
def test_email_links_use_a_configured_origin_only(value: str) -> None:
    with pytest.raises(ValidationError):
        Settings(public_site_url=value)


def test_enabled_smtp_requires_credentials_and_production_requires_https() -> None:
    with pytest.raises(ValidationError):
        Settings(smtp_enabled=True)
    with pytest.raises(ValidationError):
        Settings(
            environment="production",
            smtp_enabled=True,
            smtp_user="midori@example.com",
            smtp_password=SecretStr("private-app-password"),
        )
