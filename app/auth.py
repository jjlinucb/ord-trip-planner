"""Magic-link auth + signed-cookie sessions, gated to the org email domain."""
from __future__ import annotations

import hashlib
import secrets
import time
from datetime import timedelta, timezone

from itsdangerous import BadSignature, URLSafeTimedSerializer
from sqlalchemy import select
from sqlalchemy.orm import Session

from .config import Settings
from .models import MagicLink, User, utcnow

SESSION_COOKIE = "trip_session"
SESSION_MAX_AGE = 14 * 24 * 3600  # two weeks
LINK_TTL_MINUTES = 30

# naive in-memory throttle: max 5 link requests per email per hour
_recent_requests: dict[str, list[float]] = {}


def _serializer(settings: Settings) -> URLSafeTimedSerializer:
    return URLSafeTimedSerializer(settings.secret_key, salt="trip-session")


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def throttle_ok(email: str) -> bool:
    now = time.time()
    times = [t for t in _recent_requests.get(email, []) if now - t < 3600]
    if len(times) >= 5:
        _recent_requests[email] = times
        return False
    times.append(now)
    _recent_requests[email] = times
    return True


def create_magic_link(db: Session, settings: Settings, email: str) -> str:
    """Create a single-use token and return the full sign-in URL."""
    token = secrets.token_urlsafe(32)
    db.add(MagicLink(
        email=email,
        token_hash=_hash(token),
        expires_at=utcnow() + timedelta(minutes=LINK_TTL_MINUTES),
    ))
    db.commit()
    return f"{settings.base_url}/auth/verify?token={token}"


def verify_magic_link(db: Session, token: str) -> str | None:
    """Consume a token; returns the email if valid, else None."""
    row = db.scalar(select(MagicLink).where(MagicLink.token_hash == _hash(token)))
    if row is None or row.used_at is not None:
        return None
    expires = row.expires_at
    if expires.tzinfo is None:  # sqlite returns naive datetimes
        expires = expires.replace(tzinfo=timezone.utc)
    if expires < utcnow():
        return None
    row.used_at = utcnow()
    db.commit()
    return row.email


def get_or_create_user(db: Session, email: str) -> User:
    user = db.scalar(select(User).where(User.email == email))
    if user is None:
        user = User(email=email)
        db.add(user)
    user.last_login_at = utcnow()
    db.commit()
    return user


def session_cookie_value(settings: Settings, user: User) -> str:
    return _serializer(settings).dumps({"uid": user.id, "email": user.email})


def read_session(settings: Settings, cookie: str | None) -> dict | None:
    if not cookie:
        return None
    try:
        return _serializer(settings).loads(cookie, max_age=SESSION_MAX_AGE)
    except BadSignature:
        return None
