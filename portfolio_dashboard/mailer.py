"""Sends the report through SMTP (Gmail with an app password by default)."""
from __future__ import annotations

import smtplib
import ssl
from email.message import EmailMessage
from pathlib import Path

from .config import Settings


def send_email(settings: Settings, subject: str, html: str, images: dict[str, bytes] | None = None,
               attachments: dict[str, bytes] | None = None, recipients: list[str] | None = None) -> None:
    if not settings.smtp_password:
        raise RuntimeError("GMAIL_APP_PASSWORD is missing from .env, so the email cannot be sent.")
    to = recipients or settings.recipients
    msg = EmailMessage()
    msg["Subject"] = subject
    msg["From"] = f"Portfolio Dashboard <{settings.sender}>"
    msg["To"] = ", ".join(to)
    msg.set_content("Your email client does not display HTML. Open the attached dashboard.html instead.")
    msg.add_alternative(html, subtype="html")
    html_part = msg.get_payload()[1]
    for cid, data in (images or {}).items():
        html_part.add_related(data, maintype="image", subtype="png", cid=f"<{cid}>", filename=f"{cid}.png")
    for filename, data in (attachments or {}).items():
        msg.add_attachment(data, maintype="text", subtype="html", filename=filename)
    with smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=60) as s:
        s.starttls(context=ssl.create_default_context())
        s.login(settings.sender, settings.smtp_password)
        s.send_message(msg)
