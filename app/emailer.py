"""Magic-link delivery: SMTP when configured, console print otherwise."""
from __future__ import annotations

import smtplib
from email.message import EmailMessage

from .config import Settings


def send_magic_link(settings: Settings, to_email: str, link: str) -> str:
    """Send (or print) the sign-in link. Returns the backend used."""
    if settings.smtp_host:
        msg = EmailMessage()
        msg["Subject"] = f"Your {settings.org_name} trip-planner sign-in link"
        msg["From"] = settings.smtp_from
        msg["To"] = to_email
        msg.set_content(
            f"Click to sign in to the Chicago 2027 Trip Planner:\n\n{link}\n\n"
            "The link works once and expires in 30 minutes. "
            "If you didn't request this, you can ignore it."
        )
        with smtplib.SMTP(settings.smtp_host, settings.smtp_port) as s:
            s.starttls()
            if settings.smtp_user:
                s.login(settings.smtp_user, settings.smtp_password)
            s.send_message(msg)
        return "smtp"
    print(f"[trip-planner] magic link for {to_email}: {link}", flush=True)
    return "console"
