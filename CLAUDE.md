# CLAUDE.md — ord-trip-planner

Internal trip-cost estimator for the Acts 2 Network "Chicago 2027" conference
(Jun 30 – Jul 7, 2027; fly in Jun 29, fly out Jul 7 eve or Jul 8).

## Stack & commands
- Python 3.11 venv at `.venv` (system python3 is 3.9 — don't use it)
- FastAPI + SQLAlchemy 2.0 + Jinja2; SQLite by default, Postgres via `TRIP_DATABASE_URL`
- Run: `.venv/bin/uvicorn app.main:app --port 8127`
- Test: `.venv/bin/python -m pytest tests/ -q` (22 tests; keep green)

## Architecture rules
- **Pricing is swappable**: everything price-related goes through `PriceSource`
  (`app/pricing/__init__.py`). The heuristic source is the default; a SerpApi stub exists.
  Never hardcode prices in routes/templates — extend the payload from `estimator.py`.
- **Estimates are snapshots**: `Estimate.payload` (JSON) is rendered as-is so old results
  stay stable when the model is retuned. Template changes must tolerate old payloads.
- **Auth**: magic links only (sha256-hashed, single-use, 30-min TTL), signed-cookie
  sessions, domain-gated to `TRIP_ALLOWED_DOMAIN`. Dev mode surfaces links on-page.
- Route data lives in `app/airports.py` (`CURATED`) — it's estimate-grade, hand-maintained.
  Carriers: UA/AA/DL/WN/AS/B6/NK/F9. `cls` drives the fare competition multiplier.

## Conventions
- Server-rendered Jinja + vanilla JS (`app/static/app.js`) — no frontend build step; keep it that way.
- Money renders through the `usd` Jinja filter; dates through `d` / `dshort`.
- Tests set config via `Settings(...)` passed to `create_app()` — no env mutation.

## Static build (live site)
- `static_site/` is a client-side port, live in two places:
  - https://jjlinucb.github.io/ord-trip-planner/ — public; auto-deployed by
    `.github/workflows/pages.yml` on push to `main` touching `static_site/`.
  - https://humble-fjord-b5ze.here.now/ — restricted to @acts2.network via here.now
    access control (no app-level auth there); needs a manual republish (below).
- **Two pages, one site** (cross-linked in the header; both share `style.css` + `airports-data.js`):
  - `index.html` + `app.js` — the Chicago 2027 planner (curated nonstop carriers + Chicago cars).
  - `general.html` + `general.js` — general any-US-route flight estimator: pick from/to airports,
    any dates, round-trip or one-way, **flights only** (no car). `general.js` shares the base fare
    calibration with `heuristic.py`/`app.js` but generalizes it — haversine between the two
    airports, competition from BOTH airports' size class (`routeComp`, tuned so `routeComp(x,'hub')
    == CLASS_MULT[x]`), guessed nonstop-vs-connecting, one-way = round-trip × `ONEWAY_FACTOR` (0.6),
    plus extra holiday seasonal windows. It is intentionally NOT byte-parity with the Chicago engine.
- **The JS engine in `static_site/app.js` mirrors `app/pricing/heuristic.py` — any
  pricing change must land in BOTH.** Parity check: SFO family2 standard dates should
  give identical numbers in both versions.
- Airport data bundle is generated: `.venv/bin/python scripts/build_static_data.py`
  after editing `CURATED`.
- Republish: `~/.agents/skills/here-now/scripts/publish.sh static_site --slug humble-fjord-b5ze`

## Gotchas
- The browser-pane a11y tree doesn't expose this app's form inputs; drive it with
  JS-dispatched events when testing interactively.
- `[hidden] { display:none !important }` in style.css exists because grid/flex display
  rules otherwise beat the `hidden` attribute.
- Jinja escapes apostrophes: assert on `O&#39;Hare` in HTML tests.
