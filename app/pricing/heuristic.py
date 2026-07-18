"""Heuristic (formula-based) flight & rental-car estimates.

Calibrated against typical published round-trip fares into Chicago for peak
summer travel. These are planning estimates, not quotes — the UI says so.

Flight model (round trip, per seat):
    fare = (108 + 0.152 * one_way_miles) * season * competition * lead_time
      - season:       early-July window (covers July 4th) runs hot
      - competition:  hub routes with several carriers price lower per mile;
                      small single-carrier stations price much higher
      - lead_time:    the classic U-curve — cheapest ~45-90 days out,
                      brutal in the last two weeks

Car model (per rental):
    total = daily * days * weekly_discount * season * (1 + tax_rate) + facility_fee
      - ORD/MDW airport taxes & concession fees are famously heavy (~33-36%)
"""
from __future__ import annotations

from datetime import date, timedelta

from .. import airports
from ..airports import BUDGET_CARRIERS, CARRIERS

# ---------------------------------------------------------------- flights ---

RT_BASE = 108.0          # covers the fixed cost floor of any round trip
RT_PER_MILE = 0.152      # round-trip $/one-way-mile
NONSTOP_MIN = 189.0      # no nonstop RT to Chicago really sells below this in July
CONNECTING_MIN = 209.0

CLASS_MULT = {
    "hub": 0.86,      # 3+ carriers, heavy competition
    "large": 0.93,
    "medium": 1.04,
    "small": 1.42,    # single-carrier regional stations
    "unknown": 1.15,  # not in curated table -> assume connecting, mid-premium
}

SOUTHWEST_FACTOR = 0.93  # MDW/Southwest tends to undercut ORD legacy fares a bit
BUDGET_FACTOR = 0.62     # Spirit/Frontier base fares (before bag/seat fees)

SCHEDULE_OPEN_DAYS = 331  # airlines publish schedules ~11 months out

# (min_days_out, max_days_out, multiplier, key, advice label)
BUY_WINDOWS = [
    (SCHEDULE_OPEN_DAYS, None, 1.04, "not_open", "Seats not on sale yet"),
    (181, 330, 1.03, "early", "Early — fine, but no rush"),
    (91, 180, 0.97, "good", "Good time to buy"),
    (45, 90, 0.93, "sweet", "Sweet spot — book here"),
    (21, 44, 1.02, "rising", "Prices rising"),
    (7, 20, 1.27, "late", "Late — expensive"),
    (0, 6, 1.58, "last_minute", "Last-minute — ouch"),
]


def seasonal_factor(depart: date) -> tuple[float, bool]:
    """Returns (multiplier, is_july4_week)."""
    m, d = depart.month, depart.day
    if (m == 6 and d >= 20) or (m == 7 and d <= 10):
        return 1.13, True  # peak summer + Independence Day week
    if m in (6, 7, 8):
        return 1.08, False
    return 1.0, False


def leadtime_window(days_out: int) -> tuple[float, str]:
    for mn, mx, mult, key, _ in BUY_WINDOWS:
        if days_out >= mn and (mx is None or days_out <= mx):
            return mult, key
    return 1.58, "last_minute"  # negative days_out shouldn't happen; be safe


def _fare(miles: float, season: float, comp: float, lead: float, floor: float) -> int:
    return int(round(max((RT_BASE + RT_PER_MILE * miles) * season * comp * lead, floor)))


def buy_windows_table(miles: float, season: float, comp: float, depart: date,
                      purchase_date: date, floor: float) -> list[dict]:
    """Calendar-anchored purchase windows with an estimated fare for each."""
    days_out = (depart - purchase_date).days
    rows = []
    for mn, mx, mult, key, label in BUY_WINDOWS:
        start = depart - timedelta(days=mx) if mx is not None else None
        end = depart - timedelta(days=mn)
        rows.append({
            "key": key,
            "label": label,
            "start": start.isoformat() if start else None,
            "end": end.isoformat(),
            "pp": None if key == "not_open" else _fare(miles, season, comp, mult, floor),
            "current": (days_out >= mn and (mx is None or days_out <= mx)),
            "sweet": key == "sweet",
        })
    return rows


class HeuristicPriceSource:
    # ------------------------------------------------------------ flights --
    def flight_quote(self, origin_iata: str, depart: date, ret: date,
                     purchase_date: date) -> dict:
        info = airports.describe(origin_iata)
        if info is None or info["miles"] is None:
            raise ValueError(f"Unknown airport: {origin_iata}")

        # Local to Chicago — no flight needed at all
        if info["iata"] in airports.CHICAGO_AIRPORTS or info["miles"] < 40:
            return {
                "origin": info, "no_flight_needed": True, "primary": None,
                "alternatives": [], "drive": None, "nearest_nonstop": [],
                "buy": None, "season_july4": False,
            }

        miles = float(info["miles"])
        season, july4 = seasonal_factor(depart)
        days_out = (depart - purchase_date).days
        lead_mult, lead_key = leadtime_window(days_out)
        comp = CLASS_MULT.get(info["cls"], CLASS_MULT["unknown"])

        options: list[dict] = []
        if info["ord_carriers"]:
            options.append({
                "kind": "ord_nonstop", "airport": "ORD",
                "title": "Nonstop to O'Hare (ORD)",
                "carriers": [CARRIERS[c] for c in info["ord_carriers"]],
                "pp": _fare(miles, season, comp, lead_mult, NONSTOP_MIN),
                "notes": [],
            })
        if info["mdw_carriers"]:
            options.append({
                "kind": "mdw_nonstop", "airport": "MDW",
                "title": "Southwest nonstop to Midway (MDW)",
                "carriers": [CARRIERS[c] for c in info["mdw_carriers"]],
                "pp": _fare(miles, season, comp * SOUTHWEST_FACTOR, lead_mult, NONSTOP_MIN),
                "notes": ["2 checked bags included"],
            })
        budget = [c for c in info["ord_carriers"] if c in BUDGET_CARRIERS]
        if budget:
            options.append({
                "kind": "budget", "airport": "ORD",
                "title": "Budget-carrier option (ORD)",
                "carriers": [CARRIERS[c] for c in budget],
                "pp": _fare(miles, season, comp * BUDGET_FACTOR, lead_mult, 79.0),
                "notes": ["base fare — bags & seats add roughly $60–120 round trip"],
            })
        nearest = []
        if not options:  # not in curated table -> connecting itinerary
            comp = max(comp, CLASS_MULT["unknown"])
            options.append({
                "kind": "connecting", "airport": "ORD",
                "title": "Connecting flight to O'Hare (ORD)",
                "carriers": ["typically 1 stop via a United or American hub"],
                "pp": _fare(miles, season, comp, lead_mult, CONNECTING_MIN),
                "notes": ["no regular nonstop found from this airport"],
            })
            nearest = airports.nearest_nonstop(info["iata"], n=3, max_miles=200)

        drive = None
        if miles <= airports.DRIVE_SUGGEST_MILES:
            drive = {"miles": int(miles), "hours": round(miles / 58 * 2) / 2}

        primary = options[0]
        return {
            "origin": info,
            "no_flight_needed": False,
            "primary": primary,
            "alternatives": options[1:],
            "drive": drive,
            "nearest_nonstop": nearest,
            "season_july4": july4,
            "buy": {
                "days_out": days_out,
                "current_key": lead_key,
                "schedule_open_date": (depart - timedelta(days=SCHEDULE_OPEN_DAYS)).isoformat(),
                "windows": buy_windows_table(
                    miles, season, comp, depart, purchase_date,
                    NONSTOP_MIN if primary["kind"] != "connecting" else CONNECTING_MIN),
            },
        }

    # --------------------------------------------------------------- cars --
    BRAND_DAILY = {
        "sedan": [("Budget", 52), ("Alamo", 54), ("Avis", 56), ("Enterprise", 58), ("Hertz", 63)],
        "minivan": [("Budget", 84), ("Alamo", 86), ("Avis", 89), ("Enterprise", 93), ("Hertz", 99)],
    }
    TURO_DAILY = {"sedan": 46, "minivan": 78}
    CAR_SEASON = 1.12       # late June / early July peak
    WEEKLY_DISCOUNT = 0.90  # rentals of 7+ days
    ORD_TAX = 0.36          # Chicago airport taxes + concession recovery, roughly
    FACILITY_FEE = 14.75
    TURO_FEES = 0.24        # platform trip fee, roughly
    TURO_AIRPORT_FLAT = 40.0

    def _brand_row(self, brand: str, daily: float, days: int) -> dict:
        disc = self.WEEKLY_DISCOUNT if days >= 7 else 1.0
        subtotal = daily * days * disc * self.CAR_SEASON
        taxes = subtotal * self.ORD_TAX + self.FACILITY_FEE
        total = subtotal + taxes
        return {
            "brand": brand,
            "daily": int(round(daily * disc * self.CAR_SEASON)),
            "subtotal": int(round(subtotal)),
            "taxes": int(round(taxes)),
            "total": int(round(total)),
        }

    def car_quotes(self, days: int) -> dict:
        tables: dict[str, list[dict]] = {}
        turo: dict[str, dict] = {}
        costco: dict[str, int] = {}
        for cls, brands in self.BRAND_DAILY.items():
            rows = [self._brand_row(b, d, days) for b, d in brands]
            rows.sort(key=lambda r: r["total"])
            tables[cls] = rows
            costco[cls] = int(round(rows[0]["total"] * 0.85))  # Costco typically beats counters
            t_daily = self.TURO_DAILY[cls]
            t_sub = t_daily * days * (0.95 if days >= 7 else 1.0) * self.CAR_SEASON
            t_total = t_sub * (1 + self.TURO_FEES) + self.TURO_AIRPORT_FLAT
            turo[cls] = {
                "brand": "Turo (peer-to-peer)",
                "daily": int(round(t_sub / days)),
                "subtotal": int(round(t_sub)),
                "taxes": int(round(t_total - t_sub)),
                "total": int(round(t_total)),
            }
        return {
            "days": days,
            "location": "ORD (Midway typically ~5% less)",
            "tables": tables,
            "turo": turo,
            "costco": {
                "estimates": costco,
                "url": "https://www.costcotravel.com/Rental-Cars",
                "note": ("Costco Travel usually beats the counter rates by 10–25%, includes a free "
                         "additional driver, and cancels free — worth checking before you book."),
            },
            "advice": ("Reserve a car as soon as flights are booked — the big counters are "
                       "pay-at-pickup with free cancellation, so lock a rate early and re-shop it "
                       "(including Costco Travel) a couple of weeks before the trip."),
        }
