# Chicago 2027 Trip Planner

Internal tool for Acts 2 Network: ~1,800 people converging on Chicago (O'Hare) for the
June 30 – July 7, 2027 conference. Each person enters their home airport, dates, and party,
and gets a full trip cost estimate: nonstop flights to ORD/MDW, when to buy tickets,
rental-car comparison (Alamo / Enterprise / Budget / Avis / Hertz + Turo + Costco Travel
link-out), and a printable total.

**Estimates, not bookings.** Prices come from a calibrated heuristic model — free, no API
keys — and every page says "verify before you buy." The price source is swappable (see below).

## Quickstart

```bash
python3.11 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/uvicorn app.main:app --port 8127
# open http://localhost:8127
```

Sign in with any `@acts2.network` address. With no SMTP configured, **dev mode** shows the
magic link right on the page (and prints it to the console).

Run tests: `.venv/bin/python -m pytest tests/ -q`

## How it works

```
app/
├── main.py          FastAPI routes (pages, auth, estimate API, admin, CSV export)
├── auth.py          magic-link tokens (sha256, single-use, 30-min TTL) + signed-cookie sessions
├── emailer.py       SMTP magic-link delivery; console fallback in dev
├── airports.py      curated nonstop-to-Chicago route table (~85 airports, carriers, size class)
│                    + full US airport lookup via `airportsdata` (any airport → connecting quote)
├── estimator.py     composes flights + car + totals into a saved JSON payload
├── pricing/
│   ├── __init__.py  PriceSource protocol + factory (TRIP_PRICE_SOURCE)
│   ├── heuristic.py fare model: distance + season + competition + lead-time U-curve;
│   │                car model: brand daily rates × weekly discount × ~36% ORD taxes
│   └── serpapi_source.py  stub for live Google Flights prices via SerpApi
├── models.py        User / MagicLink / Estimate (payload snapshot keeps old results stable)
└── templates/ static/   server-rendered Jinja2 + vanilla JS (airport autocomplete etc.)
```

### Swapping in live prices later

Implement `PriceSource` (two methods, dict shapes documented in `heuristic.py`) against
SerpApi/Amadeus/Duffel, then set `TRIP_PRICE_SOURCE=serpapi` + the key in `.env`.
Nothing else changes — forms, results, admin, and saved estimates all read the same payload.

## Configuration

All via env / `.env`, prefixed `TRIP_` — see `.env.example`. Highlights:

| var | default | notes |
|---|---|---|
| `TRIP_DATABASE_URL` | sqlite file | set `postgresql+psycopg://localhost/ord_trip_planner` for Postgres |
| `TRIP_DEV_MODE` | `true` | shows magic links on-screen; **set `false` in production** |
| `TRIP_ALLOWED_DOMAIN` | `acts2.network` | who can sign in |
| `TRIP_ADMIN_EMAILS` | john.lin2@… | comma-separated; sees /admin + CSV export |
| `TRIP_SMTP_*` | unset | configure to actually email links |
| `TRIP_BASE_URL` | localhost:8127 | must match the deployed URL (used in magic links) |

### Postgres

```bash
brew install postgresql@16 && brew services start postgresql@16
createdb ord_trip_planner
echo 'TRIP_DATABASE_URL=postgresql+psycopg://localhost/ord_trip_planner' >> .env
```
`psycopg` is already in requirements; tables are created on startup.

## Live deployment (static build)

The estimator also exists as a **fully client-side static build** in `static_site/` —
same pricing engine ported to JS (keep the two in sync), same UI, with localStorage
history instead of server-saved estimates. It has **two cross-linked pages**:

- **`index.html`** — the Chicago 2027 planner (curated nonstop carriers + Chicago rental cars).
- **`general.html`** — a general any-US-route flight estimator: pick both airports, any dates,
  round-trip or one-way, flights only. Uses the same modeled fare calibration, generalized to
  arbitrary origin/destination pairs (`general.js`).

Both are live in two places:

- **GitHub Pages (public):** https://jjlinucb.github.io/ord-trip-planner/ — open to
  anyone with the link. Deploys automatically via GitHub Actions
  (`.github/workflows/pages.yml`) on every push to `main` that touches `static_site/`.
- **here.now (org-gated):** https://humble-fjord-b5ze.here.now/ — visitors verify their
  email (Google or magic link) and only `@acts2.network` addresses are allowed, enforced
  server-side before any content is served. Republish with
  `~/.agents/skills/here-now/scripts/publish.sh static_site --slug humble-fjord-b5ze`.
  Account API key lives in `~/.herenow/credentials`; local publish state in `.herenow/`
  (both gitignored, never commit).
- **Update flow:** edit `static_site/` (regenerate data with
  `.venv/bin/python scripts/build_static_data.py` if routes changed), push to `main`
  for Pages, and run the publish script for here.now.

What the static build doesn't have: the admin dashboard/CSV and cross-device saved
estimates — those need the FastAPI app below on a real host.

## Deploying the full FastAPI app for real users

Any small host works (Fly.io, Render, a VPS). Checklist before 1,800 people touch it:

- [ ] `TRIP_DEV_MODE=false` and working SMTP (or links leak on-screen)
- [ ] `TRIP_BASE_URL=https://…` and HTTPS-only; add `secure=True` to the session cookie
- [ ] Postgres instead of sqlite
- [ ] Real migrations (alembic) if the schema evolves past `create_all`
- [ ] CSRF tokens on forms (low risk for an internal tool, but cheap to add)
- [ ] Rate-limit `/auth/request-link` at the proxy too (in-app throttle is in-memory)

## Honest limitations

- The nonstop route table is curated by hand (routes shift seasonally) and fares/car rates
  are modeled, not scraped — good for planning ±20%, not for gotcha-free precision.
- Costco Travel is a link-out by design: it's membership-gated and anti-bot, so we show a
  typical-savings estimate and send people there to check.
- Southwest fares aren't published to normal APIs either; the MDW row is modeled.
