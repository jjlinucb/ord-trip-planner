"""Airport data: curated nonstop-to-Chicago routes + full US airport lookup.

The curated table below encodes which airports have (typically) nonstop service
to O'Hare (ORD) and/or Midway (MDW), which carriers fly them, and a rough size
class used by the fare heuristic. It is intentionally an *estimate-grade*
dataset — routes shift seasonally — and the UI carries a verify-before-buying
disclaimer. Coordinates/city names come from the `airportsdata` package so any
US airport a user types is still usable (priced as a connecting itinerary).
"""
from __future__ import annotations

import math
from functools import lru_cache

import airportsdata

# Carrier codes -> display names
CARRIERS = {
    "UA": "United",
    "AA": "American",
    "DL": "Delta",
    "WN": "Southwest",
    "AS": "Alaska",
    "B6": "JetBlue",
    "NK": "Spirit",
    "F9": "Frontier",
}
BUDGET_CARRIERS = {"NK", "F9"}

# size class -> fare competitiveness multiplier lives in pricing/heuristic.py
# ord: carriers with (typically) nonstop ORD service; mdw: nonstop MDW (Southwest)
# seasonal: route is summer-seasonal (fine for a late-June trip, worth a note)
CURATED: dict[str, dict] = {
    # --- Northeast ---
    "BOS": {"ord": ["UA", "AA", "B6"], "mdw": ["WN"], "cls": "hub"},
    "LGA": {"ord": ["UA", "AA", "DL"], "mdw": ["WN"], "cls": "hub"},
    "JFK": {"ord": ["B6"], "mdw": [], "cls": "large"},
    "EWR": {"ord": ["UA"], "mdw": [], "cls": "hub"},
    "PHL": {"ord": ["AA", "UA", "F9"], "mdw": ["WN"], "cls": "hub"},
    "PIT": {"ord": ["UA", "AA"], "mdw": ["WN"], "cls": "large"},
    "DCA": {"ord": ["UA", "AA"], "mdw": ["WN"], "cls": "hub"},
    "IAD": {"ord": ["UA"], "mdw": [], "cls": "large"},
    "BWI": {"ord": ["UA", "NK"], "mdw": ["WN"], "cls": "large"},
    "BDL": {"ord": ["UA", "AA"], "mdw": ["WN"], "cls": "large"},
    "PVD": {"ord": ["UA"], "mdw": ["WN"], "cls": "medium"},
    "ALB": {"ord": ["UA", "AA"], "mdw": [], "cls": "medium"},
    "BUF": {"ord": ["UA", "AA"], "mdw": ["WN"], "cls": "medium"},
    "ROC": {"ord": ["UA", "AA"], "mdw": [], "cls": "small"},
    "SYR": {"ord": ["UA", "AA"], "mdw": [], "cls": "small"},
    "PWM": {"ord": ["UA", "AA"], "mdw": [], "cls": "small"},
    "BTV": {"ord": ["UA"], "mdw": [], "cls": "small"},
    # --- Southeast ---
    "ATL": {"ord": ["UA", "DL", "NK", "F9"], "mdw": ["WN"], "cls": "hub"},
    "CLT": {"ord": ["AA", "UA"], "mdw": [], "cls": "large"},
    "RDU": {"ord": ["AA", "UA", "F9"], "mdw": ["WN"], "cls": "large"},
    "GSO": {"ord": ["UA", "AA"], "mdw": [], "cls": "small"},
    "ORF": {"ord": ["UA", "AA"], "mdw": [], "cls": "medium"},
    "RIC": {"ord": ["UA", "AA"], "mdw": [], "cls": "medium"},
    "CHS": {"ord": ["UA", "AA"], "mdw": [], "cls": "medium"},
    "SAV": {"ord": ["UA", "AA"], "mdw": [], "cls": "medium"},
    "JAX": {"ord": ["UA", "AA"], "mdw": [], "cls": "medium"},
    "MCO": {"ord": ["UA", "AA", "NK", "F9"], "mdw": ["WN"], "cls": "hub"},
    "MIA": {"ord": ["AA", "UA"], "mdw": [], "cls": "hub"},
    "FLL": {"ord": ["UA", "NK"], "mdw": ["WN"], "cls": "hub"},
    "TPA": {"ord": ["UA", "AA", "NK"], "mdw": ["WN"], "cls": "hub"},
    "RSW": {"ord": ["UA"], "mdw": ["WN"], "cls": "medium"},
    "PBI": {"ord": ["UA"], "mdw": [], "cls": "medium", "seasonal": True},
    "BNA": {"ord": ["UA", "AA"], "mdw": ["WN"], "cls": "large"},
    "MEM": {"ord": ["UA", "AA"], "mdw": [], "cls": "medium"},
    "SDF": {"ord": ["UA", "AA"], "mdw": ["WN"], "cls": "medium"},
    "LEX": {"ord": ["UA", "AA"], "mdw": [], "cls": "small"},
    "CVG": {"ord": ["UA", "AA"], "mdw": [], "cls": "medium"},
    "BHM": {"ord": ["UA"], "mdw": ["WN"], "cls": "medium"},
    "HSV": {"ord": ["UA", "AA"], "mdw": [], "cls": "small"},
    "MSY": {"ord": ["UA"], "mdw": ["WN"], "cls": "large"},
    "GSP": {"ord": ["UA", "AA"], "mdw": [], "cls": "medium"},
    "TYS": {"ord": ["UA", "AA"], "mdw": [], "cls": "medium"},
    # --- Midwest ---
    "MSP": {"ord": ["UA", "AA", "DL"], "mdw": ["WN"], "cls": "hub"},
    "DTW": {"ord": ["UA", "DL", "NK"], "mdw": ["WN"], "cls": "hub"},
    "CLE": {"ord": ["UA", "AA"], "mdw": ["WN"], "cls": "large"},
    "CMH": {"ord": ["UA", "AA"], "mdw": ["WN"], "cls": "large"},
    "DAY": {"ord": ["UA", "AA"], "mdw": [], "cls": "small"},
    "IND": {"ord": ["UA", "AA"], "mdw": ["WN"], "cls": "large"},
    "STL": {"ord": ["UA", "AA"], "mdw": ["WN"], "cls": "hub"},
    "MCI": {"ord": ["UA", "AA"], "mdw": ["WN"], "cls": "large"},
    "OMA": {"ord": ["UA", "AA"], "mdw": ["WN"], "cls": "large"},
    "DSM": {"ord": ["UA", "AA"], "mdw": [], "cls": "medium"},
    "MSN": {"ord": ["UA", "AA"], "mdw": [], "cls": "small"},
    "MKE": {"ord": ["UA", "AA"], "mdw": [], "cls": "small"},
    "GRR": {"ord": ["UA", "AA"], "mdw": [], "cls": "small"},
    "FWA": {"ord": ["UA", "AA"], "mdw": [], "cls": "small"},
    "CID": {"ord": ["UA", "AA"], "mdw": [], "cls": "small"},
    "FAR": {"ord": ["UA"], "mdw": [], "cls": "small"},
    "FSD": {"ord": ["UA"], "mdw": [], "cls": "small"},
    "ICT": {"ord": ["UA", "AA"], "mdw": [], "cls": "small"},
    "OKC": {"ord": ["UA"], "mdw": ["WN"], "cls": "large"},
    "TUL": {"ord": ["UA", "AA"], "mdw": ["WN"], "cls": "medium"},
    "XNA": {"ord": ["UA", "AA"], "mdw": [], "cls": "small"},
    "LIT": {"ord": ["UA"], "mdw": ["WN"], "cls": "small"},
    # --- South / West ---
    "DEN": {"ord": ["UA", "F9"], "mdw": ["WN"], "cls": "hub"},
    "SLC": {"ord": ["UA", "DL"], "mdw": ["WN"], "cls": "hub"},
    "PHX": {"ord": ["UA", "AA", "NK"], "mdw": ["WN"], "cls": "hub"},
    "TUS": {"ord": ["UA", "AA"], "mdw": [], "cls": "medium"},
    "ABQ": {"ord": ["UA"], "mdw": ["WN"], "cls": "large"},
    "ELP": {"ord": ["UA", "AA"], "mdw": ["WN"], "cls": "large"},
    "DFW": {"ord": ["AA", "UA", "NK"], "mdw": [], "cls": "hub"},
    "DAL": {"ord": [], "mdw": ["WN"], "cls": "large"},
    "IAH": {"ord": ["UA"], "mdw": [], "cls": "hub"},
    "HOU": {"ord": [], "mdw": ["WN"], "cls": "large"},
    "AUS": {"ord": ["UA", "AA"], "mdw": ["WN"], "cls": "hub"},
    "SAT": {"ord": ["UA"], "mdw": ["WN"], "cls": "large"},
    "MAF": {"ord": ["UA"], "mdw": [], "cls": "small"},
    "LAS": {"ord": ["UA", "AA", "NK", "F9"], "mdw": ["WN"], "cls": "hub"},
    "LAX": {"ord": ["UA", "AA", "NK"], "mdw": ["WN"], "cls": "hub"},
    "SAN": {"ord": ["UA", "AA"], "mdw": ["WN"], "cls": "hub"},
    "SNA": {"ord": ["UA", "AA"], "mdw": [], "cls": "large"},
    "ONT": {"ord": ["UA"], "mdw": ["WN"], "cls": "large"},
    "SMF": {"ord": ["UA"], "mdw": ["WN"], "cls": "large"},
    "SJC": {"ord": ["UA"], "mdw": ["WN"], "cls": "large"},
    "SFO": {"ord": ["UA", "AA"], "mdw": [], "cls": "hub"},
    "OAK": {"ord": [], "mdw": ["WN"], "cls": "large"},
    "PDX": {"ord": ["UA", "AS"], "mdw": [], "cls": "large"},
    "SEA": {"ord": ["UA", "AA", "AS"], "mdw": [], "cls": "hub"},
    "BOI": {"ord": ["UA"], "mdw": [], "cls": "medium"},
    "BZN": {"ord": ["UA"], "mdw": [], "cls": "small", "seasonal": True},
    "JAC": {"ord": ["UA", "AA"], "mdw": [], "cls": "small", "seasonal": True},
    "ANC": {"ord": ["UA"], "mdw": [], "cls": "large", "seasonal": True},
    "HNL": {"ord": ["UA"], "mdw": [], "cls": "large"},
}

ORD = "ORD"
MDW = "MDW"
CHICAGO_AIRPORTS = {ORD, MDW}

# Within this driving distance of Chicago we suggest driving instead of flying.
DRIVE_SUGGEST_MILES = 210


@lru_cache
def _db() -> dict[str, dict]:
    return airportsdata.load("IATA")


def get_airport(iata: str) -> dict | None:
    """Return airportsdata record for an IATA code, or None."""
    return _db().get(iata.upper())


def haversine_miles(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 3958.8  # earth radius, statute miles
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = math.radians(lat2 - lat1), math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return r * 2 * math.asin(math.sqrt(a))


@lru_cache
def miles_to_ord(iata: str) -> float | None:
    a, ord_ = get_airport(iata), get_airport(ORD)
    if not a or not ord_:
        return None
    return haversine_miles(a["lat"], a["lon"], ord_["lat"], ord_["lon"])


def airport_label(iata: str) -> str:
    a = get_airport(iata)
    if not a:
        return iata.upper()
    city = a.get("city") or a.get("name", "")
    state = a.get("subd", "")
    return f"{city}, {state}" if state else city


def describe(iata: str) -> dict | None:
    """Everything the app needs to know about one origin airport."""
    iata = iata.upper()
    a = get_airport(iata)
    if not a:
        return None
    curated = CURATED.get(iata)
    miles = miles_to_ord(iata)
    return {
        "iata": iata,
        "name": a.get("name", ""),
        "city": a.get("city", ""),
        "state": a.get("subd", ""),
        "label": airport_label(iata),
        "country": a.get("country", ""),
        "miles": round(miles) if miles is not None else None,
        "curated": curated is not None,
        "ord_carriers": list(curated["ord"]) if curated else [],
        "mdw_carriers": list(curated["mdw"]) if curated else [],
        "cls": curated["cls"] if curated else "unknown",
        "seasonal": bool(curated.get("seasonal")) if curated else False,
    }


def _us_iata_airports() -> list[tuple[str, dict]]:
    return [
        (code, a)
        for code, a in _db().items()
        if a.get("country") == "US" and a.get("iata")
    ]


def search(q: str, limit: int = 12) -> list[dict]:
    """Autocomplete: curated (nonstop) airports rank first, then any US airport."""
    q = q.strip().lower()
    if not q:
        return []
    results: list[dict] = []
    seen: set[str] = set()

    def match(code: str, a: dict) -> bool:
        return (
            code.lower().startswith(q)
            or q in (a.get("city") or "").lower()
            or q in (a.get("name") or "").lower()
        )

    # curated first (these get the "nonstop" badge)
    for code in CURATED:
        a = get_airport(code)
        if a and match(code, a):
            results.append({"iata": code, "label": airport_label(code), "nonstop": True})
            seen.add(code)
    # then the rest of the US
    for code, a in _us_iata_airports():
        if len(results) >= limit:
            break
        if code in seen or code in CHICAGO_AIRPORTS:
            continue
        if match(code, a):
            results.append({"iata": code, "label": airport_label(code), "nonstop": False})
            seen.add(code)
    # exact code match should always float to the top
    results.sort(key=lambda r: (0 if r["iata"].lower() == q else 1, 0 if r["nonstop"] else 1))
    return results[:limit]


def nearest_nonstop(iata: str, n: int = 3, max_miles: float = 200.0) -> list[dict]:
    """Curated airports near a given airport — 'drive to X for a nonstop' hints."""
    a = get_airport(iata)
    if not a:
        return []
    out = []
    for code in CURATED:
        if code == iata.upper():
            continue
        b = get_airport(code)
        if not b:
            continue
        d = haversine_miles(a["lat"], a["lon"], b["lat"], b["lon"])
        if d <= max_miles:
            out.append({"iata": code, "label": airport_label(code), "miles": round(d)})
    out.sort(key=lambda x: x["miles"])
    return out[:n]
