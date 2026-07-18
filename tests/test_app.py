"""End-to-end app tests: auth flow, estimates, admin gating."""
import re

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app


@pytest.fixture()
def client(tmp_path):
    settings = Settings(
        database_url=f"sqlite:///{tmp_path / 'test.db'}",
        secret_key="test-secret",
        dev_mode=True,
        allowed_domain="acts2.network",
        admin_emails="john.lin2@acts2.network",
        base_url="http://testserver",
    )
    app = create_app(settings)
    with TestClient(app) as c:
        yield c


def sign_in(client: TestClient, email: str) -> None:
    r = client.post("/auth/request-link", data={"email": email})
    assert r.status_code == 200
    m = re.search(r'href="([^"]*?/auth/verify\?token=[^"]+)"', r.text)
    assert m, "dev-mode magic link not shown on page"
    r = client.get(m.group(1), follow_redirects=False)
    assert r.status_code == 303
    assert r.headers["location"] == "/"


def test_login_required(client):
    r = client.get("/", follow_redirects=False)
    assert r.status_code == 303
    assert r.headers["location"] == "/login"


def test_wrong_domain_rejected(client):
    r = client.post("/auth/request-link", data={"email": "someone@gmail.com"})
    assert "limited to @acts2.network" in r.text


def test_magic_link_roundtrip_and_single_use(client):
    r = client.post("/auth/request-link", data={"email": "pat@acts2.network"})
    m = re.search(r'href="([^"]*?/auth/verify\?token=[^"]+)"', r.text)
    link = m.group(1)
    assert client.get(link, follow_redirects=False).status_code == 303
    # second use must fail
    r2 = client.get(link)
    assert "invalid or expired" in r2.text


def test_estimate_flow(client):
    sign_in(client, "pat@acts2.network")
    r = client.post("/estimate", data={
        "origin_iata": "SFO",
        "party": "family2",
        "return_choice": "jul8",
        "need_car": "1",
        "car_class": "auto",
    }, follow_redirects=False)
    assert r.status_code == 303
    page = client.get(r.headers["location"]).text
    assert "San Francisco" in page
    assert "O&#39;Hare (ORD)" in page  # Jinja escapes the apostrophe
    assert "Costco Travel" in page
    assert "Turo" in page
    assert "When to buy" in page
    # family of 4 books 4 seats
    assert "4 seats" in page


def test_estimate_rejects_unknown_airport(client):
    sign_in(client, "pat@acts2.network")
    r = client.post("/estimate", data={"origin_iata": "XXXX", "party": "single"})
    assert "Pick your home airport" in r.text


def test_airport_search_api(client):
    sign_in(client, "pat@acts2.network")
    data = client.get("/api/airports", params={"q": "san fr"}).json()
    assert any(a["iata"] == "SFO" and a["nonstop"] for a in data)


def test_admin_gated_and_working(client):
    sign_in(client, "pat@acts2.network")
    assert "Admin access only" in client.get("/admin").text

    sign_in(client, "john.lin2@acts2.network")
    r = client.get("/admin")
    assert "Organizer dashboard" in r.text
    csv_r = client.get("/admin/export.csv")
    assert csv_r.status_code == 200
    assert csv_r.text.startswith("id,created_utc,email")
