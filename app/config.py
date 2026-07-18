"""App configuration, loaded from environment / .env file (TRIP_ prefix)."""
from __future__ import annotations

import secrets
from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

BASE_DIR = Path(__file__).resolve().parent.parent


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=str(BASE_DIR / ".env"), env_prefix="TRIP_", extra="ignore"
    )

    # sqlite by default for zero-setup dev; set to postgresql+psycopg://... for Postgres
    database_url: str = f"sqlite:///{BASE_DIR / 'trip.db'}"
    secret_key: str = ""  # auto-generated and persisted to .secret_key if empty
    dev_mode: bool = True  # shows magic links on-screen instead of requiring SMTP
    base_url: str = "http://localhost:8127"

    org_name: str = "Acts 2 Network"
    allowed_domain: str = "acts2.network"
    extra_allowed_emails: str = ""  # comma-separated exceptions (e.g. a contractor)
    admin_emails: str = "john.lin2@acts2.network"

    # pricing backend: "heuristic" now; "serpapi" once a key is added (see app/pricing/)
    price_source: str = "heuristic"
    serpapi_key: str = ""

    # optional SMTP for real magic-link emails; console fallback when unset
    smtp_host: str = ""
    smtp_port: int = 587
    smtp_user: str = ""
    smtp_password: str = ""
    smtp_from: str = "trips@acts2.network"

    @property
    def admin_set(self) -> set[str]:
        return {e.strip().lower() for e in self.admin_emails.split(",") if e.strip()}

    @property
    def extra_allowed_set(self) -> set[str]:
        return {e.strip().lower() for e in self.extra_allowed_emails.split(",") if e.strip()}

    def email_allowed(self, email: str) -> bool:
        email = email.strip().lower()
        return email.endswith("@" + self.allowed_domain) or email in self.extra_allowed_set


def _persistent_secret() -> str:
    """Generate a secret once and reuse it so sessions survive restarts."""
    path = BASE_DIR / ".secret_key"
    if path.exists():
        return path.read_text().strip()
    key = secrets.token_urlsafe(48)
    path.write_text(key)
    return key


@lru_cache
def get_settings() -> Settings:
    s = Settings()
    if not s.secret_key:
        s.secret_key = _persistent_secret()
    return s
