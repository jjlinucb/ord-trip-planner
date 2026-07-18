"""Chicago 2027 Trip Planner — FastAPI app."""
from __future__ import annotations

import csv
import io
from contextlib import asynccontextmanager
from datetime import date, datetime
from pathlib import Path

from fastapi import Depends, FastAPI, Form, Query, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates
from sqlalchemy import select
from sqlalchemy.orm import Session

from . import airports, auth, conference
from .config import Settings, get_settings
from .db import Base, make_engine, make_session_factory
from .emailer import send_magic_link
from .estimator import compute_estimate, party_from_form
from .models import Estimate, User

APP_DIR = Path(__file__).resolve().parent


class RequiresLogin(Exception):
    pass


# ------------------------------------------------------------- app factory --

def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or get_settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        engine = make_engine(settings.database_url)
        Base.metadata.create_all(engine)
        app.state.engine = engine
        app.state.sessions = make_session_factory(engine)
        yield
        engine.dispose()

    app = FastAPI(title="Chicago 2027 Trip Planner", lifespan=lifespan)
    app.state.settings = settings
    app.mount("/static", StaticFiles(directory=APP_DIR / "static"), name="static")

    templates = Jinja2Templates(directory=APP_DIR / "templates")
    templates.env.filters["usd"] = lambda v: f"${v:,.0f}"
    templates.env.filters["d"] = lambda s: (
        datetime.fromisoformat(s).strftime("%a, %b %-d, %Y") if s else ""
    )
    templates.env.filters["dshort"] = lambda s: (
        datetime.fromisoformat(s).strftime("%b %-d, %Y") if s else ""
    )
    app.state.templates = templates

    register_routes(app)

    @app.exception_handler(RequiresLogin)
    async def _login_redirect(request: Request, exc: RequiresLogin):
        return RedirectResponse("/login", status_code=303)

    return app


# ------------------------------------------------------------ dependencies --

def get_db(request: Request):
    db: Session = request.app.state.sessions()
    try:
        yield db
    finally:
        db.close()


def current_user(request: Request, db: Session = Depends(get_db)) -> User:
    settings: Settings = request.app.state.settings
    data = auth.read_session(settings, request.cookies.get(auth.SESSION_COOKIE))
    if not data:
        raise RequiresLogin()
    user = db.get(User, data.get("uid"))
    if user is None:
        raise RequiresLogin()
    return user


def is_admin(settings: Settings, user: User) -> bool:
    return user.email.lower() in settings.admin_set


# ------------------------------------------------------------------ routes --

def register_routes(app: FastAPI) -> None:  # noqa: C901 — route table, deliberately flat
    def render(request: Request, name: str, user: User | None = None, **ctx) -> HTMLResponse:
        settings: Settings = request.app.state.settings
        base = {
            "request": request,
            "settings": settings,
            "conf": conference,
            "user": user,
            "user_is_admin": bool(user and is_admin(settings, user)),
        }
        base.update(ctx)
        return request.app.state.templates.TemplateResponse(request, name, base)

    # ---- auth ----

    @app.get("/login", response_class=HTMLResponse)
    def login_page(request: Request):
        return render(request, "login.html")

    @app.post("/auth/request-link", response_class=HTMLResponse)
    def request_link(request: Request, email: str = Form(...), db: Session = Depends(get_db)):
        settings: Settings = request.app.state.settings
        email = email.strip().lower()
        if not settings.email_allowed(email):
            return render(request, "login.html",
                          error=f"Sign-in is limited to @{settings.allowed_domain} addresses.")
        if not auth.throttle_ok(email):
            return render(request, "login.html",
                          error="Too many link requests — try again in a bit.")
        link = auth.create_magic_link(db, settings, email)
        backend = send_magic_link(settings, email, link)
        return render(request, "login.html", sent_to=email,
                      dev_link=link if (settings.dev_mode and backend == "console") else None)

    @app.get("/auth/verify")
    def verify(request: Request, token: str, db: Session = Depends(get_db)):
        settings: Settings = request.app.state.settings
        email = auth.verify_magic_link(db, token)
        if email is None:
            return render(request, "login.html",
                          error="That sign-in link is invalid or expired — request a fresh one.")
        user = auth.get_or_create_user(db, email)
        resp = RedirectResponse("/", status_code=303)
        resp.set_cookie(
            auth.SESSION_COOKIE,
            auth.session_cookie_value(settings, user),
            max_age=auth.SESSION_MAX_AGE,
            httponly=True,
            samesite="lax",
        )
        return resp

    @app.post("/auth/logout")
    def logout():
        resp = RedirectResponse("/login", status_code=303)
        resp.delete_cookie(auth.SESSION_COOKIE)
        return resp

    # ---- pages ----

    @app.get("/", response_class=HTMLResponse)
    def index(request: Request, user: User = Depends(current_user),
              db: Session = Depends(get_db)):
        past = db.scalars(
            select(Estimate).where(Estimate.user_id == user.id)
            .order_by(Estimate.created_at.desc()).limit(8)
        ).all()
        return render(request, "index.html", user=user, past=past)

    @app.get("/api/airports")
    def airport_search(q: str = Query(""), user: User = Depends(current_user)):
        return JSONResponse(airports.search(q))

    @app.post("/estimate")
    def make_estimate(
        request: Request,
        user: User = Depends(current_user),
        db: Session = Depends(get_db),
        origin_iata: str = Form(""),
        party: str = Form("single"),
        adults: int = Form(2),
        children: int = Form(0),
        infants: int = Form(0),
        custom_dates: str = Form(""),
        depart_date: str = Form(""),
        return_date: str = Form(""),
        return_choice: str = Form(conference.DEFAULT_RETURN_CHOICE),
        need_car: str = Form(""),
        car_class: str = Form("auto"),
    ):
        settings: Settings = request.app.state.settings

        def fail(msg: str):
            past = db.scalars(
                select(Estimate).where(Estimate.user_id == user.id)
                .order_by(Estimate.created_at.desc()).limit(8)
            ).all()
            return render(request, "index.html", user=user, past=past, error=msg)

        origin_iata = origin_iata.strip().upper()
        if not origin_iata or airports.get_airport(origin_iata) is None:
            return fail("Pick your home airport from the list (type a city or airport code).")

        p = party_from_form(party, max(1, adults), max(0, children), max(0, infants))
        if p["people"] > 12:
            return fail("That's a big group — cap is 12 people per estimate.")

        try:
            if custom_dates:
                depart = date.fromisoformat(depart_date)
                ret = date.fromisoformat(return_date)
                choice = "custom"
            else:
                depart = conference.DEFAULT_DEPART
                choice = return_choice if return_choice in conference.RETURN_OPTIONS \
                    else conference.DEFAULT_RETURN_CHOICE
                ret = conference.RETURN_OPTIONS[choice]["date"]
            payload = compute_estimate(
                settings,
                origin_iata=origin_iata,
                depart=depart,
                ret=ret,
                return_choice=choice,
                party=p,
                need_car=bool(need_car),
                car_class=car_class,
            )
        except ValueError as e:
            return fail(str(e))

        est = Estimate(
            user_id=user.id,
            origin_iata=origin_iata,
            origin_label=payload["origin"]["label"],
            depart_date=depart,
            return_date=ret,
            return_choice=choice,
            adults=p["adults"],
            children=p["children"],
            infants=p["infants"],
            party_label=p["label"],
            need_car=1 if need_car else 0,
            car_class=(payload["car"] or {}).get("chosen_class", "none") if need_car else "none",
            flights_total=payload["totals"]["flights"],
            car_total=payload["totals"]["car"],
            grand_total=payload["totals"]["grand"],
            payload=payload,
        )
        db.add(est)
        db.commit()
        return RedirectResponse(f"/e/{est.id}", status_code=303)

    @app.get("/e/{estimate_id}", response_class=HTMLResponse)
    def show_estimate(request: Request, estimate_id: int,
                      user: User = Depends(current_user), db: Session = Depends(get_db)):
        est = db.get(Estimate, estimate_id)
        if est is None:
            return render(request, "index.html", user=user, past=[],
                          error="That estimate doesn't exist.")
        # any signed-in org member can view a shared link
        return render(request, "result.html", user=user, est=est, p=est.payload)

    # ---- admin ----

    @app.get("/admin", response_class=HTMLResponse)
    def admin(request: Request, user: User = Depends(current_user),
              db: Session = Depends(get_db)):
        settings: Settings = request.app.state.settings
        if not is_admin(settings, user):
            return render(request, "index.html", user=user, past=[],
                          error="Admin access only.")
        rows = db.scalars(
            select(Estimate).order_by(Estimate.created_at.desc()).limit(500)
        ).all()
        users = {u.id: u.email for u in db.scalars(select(User)).all()}
        by_airport: dict[str, int] = {}
        party_counts: dict[str, int] = {}
        for r in rows:
            key = f"{r.origin_iata} — {r.origin_label}"
            by_airport[key] = by_airport.get(key, 0) + 1
            party_counts[r.party_label] = party_counts.get(r.party_label, 0) + 1
        stats = {
            "estimates": len(rows),
            "users": len({r.user_id for r in rows}),
            "avg_total": (sum(r.grand_total for r in rows) / len(rows)) if rows else 0,
            "top_airports": sorted(by_airport.items(), key=lambda kv: -kv[1])[:8],
            "party_counts": sorted(party_counts.items(), key=lambda kv: -kv[1]),
        }
        return render(request, "admin.html", user=user, rows=rows, users=users, stats=stats)

    @app.get("/admin/export.csv")
    def admin_csv(request: Request, user: User = Depends(current_user),
                  db: Session = Depends(get_db)):
        settings: Settings = request.app.state.settings
        if not is_admin(settings, user):
            raise RequiresLogin()
        rows = db.scalars(select(Estimate).order_by(Estimate.created_at)).all()
        users = {u.id: u.email for u in db.scalars(select(User)).all()}
        buf = io.StringIO()
        w = csv.writer(buf)
        w.writerow(["id", "created_utc", "email", "origin", "depart", "return",
                    "adults", "children", "infants", "need_car", "car_class",
                    "flights_total", "car_total", "grand_total"])
        for r in rows:
            w.writerow([r.id, r.created_at, users.get(r.user_id, "?"), r.origin_iata,
                        r.depart_date, r.return_date, r.adults, r.children, r.infants,
                        r.need_car, r.car_class, r.flights_total, r.car_total, r.grand_total])
        buf.seek(0)
        return StreamingResponse(
            iter([buf.getvalue()]), media_type="text/csv",
            headers={"Content-Disposition": "attachment; filename=chicago2027-estimates.csv"},
        )

    @app.get("/healthz")
    def healthz():
        return {"ok": True}


app = create_app()
