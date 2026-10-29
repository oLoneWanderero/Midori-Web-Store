"""TLS-only SMTP delivery. Never log recipients, credentials, links or message bodies."""

import logging
import smtplib
import ssl
from email.headerregistry import Address
from email.message import EmailMessage
from email.utils import formatdate, make_msgid
from typing import Annotated, Protocol

from fastapi import Depends, Request

from app.core.config import Settings
from app.core.errors import ApiError

logger = logging.getLogger("midori.email")


class MailSender(Protocol):
    def send(self, message: EmailMessage) -> None: ...


class SmtpMailSender:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings

    def send(self, message: EmailMessage) -> None:
        settings = self.settings
        message["From"] = Address("Мидори", addr_spec=settings.smtp_user)
        message["Date"] = formatdate(localtime=False)
        message["Message-ID"] = make_msgid(domain=settings.smtp_user.split("@")[-1])
        with smtplib.SMTP_SSL(
            settings.smtp_host,
            settings.smtp_port,
            timeout=settings.smtp_timeout_seconds,
            context=ssl.create_default_context(),
        ) as client:
            client.login(settings.smtp_user, settings.smtp_password.get_secret_value())
            client.send_message(message, from_addr=settings.smtp_user)


def get_mail_sender(request: Request) -> MailSender:
    settings: Settings = request.app.state.settings
    if not settings.smtp_enabled:
        raise ApiError(503, "MAIL_UNAVAILABLE", "Отправка писем пока недоступна. Попробуйте позже.")
    return SmtpMailSender(settings)


EmailSender = Annotated[MailSender, Depends(get_mail_sender)]


def deliver_email(sender: MailSender, message: EmailMessage) -> None:
    # Runs after the transaction and response. A failed delivery is retried explicitly by the user.
    try:
        sender.send(message)
    except Exception as error:
        logger.error(
            "Email delivery failed",
            extra={"event": "email_delivery_failed", "exception_type": type(error).__name__},
        )
    else:
        logger.info("Email delivered", extra={"event": "email_delivery_completed"})
