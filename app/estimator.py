"""Compose one full trip estimate (flights + car + totals) into a payload dict.

The payload is stored on the Estimate row as JSON and rendered by the result
template, so past estimates stay stable even if the pricing model is retuned.
"""
from __future__ import annotations

from datetime import date

from . import airports
from .config import Settings
from .pricing import get_price_source

PARTY_PRESETS = {
    "single": {"adults": 1, "children": 0, "infants": 0, "label": "Single"},
    "couple": {"adults": 2, "children": 0, "infants": 0, "label": "Couple"},
    "family2": {"adults": 2, "children": 2, "infants": 0, "label": "Family — 2 kids"},
    "family3": {"adults": 2, "children": 3, "infants": 0, "label": "Family — 3 kids"},
}

CAR_CLASS_LABELS = {"sedan": "5-seater", "minivan": "Minivan"}


def party_from_form(party: str, adults: int, children: int, infants: int) -> dict:
    if party in PARTY_PRESETS:
        p = dict(PARTY_PRESETS[party])
    else:
        label_bits = [f"{adults} adult{'s' if adults != 1 else ''}"]
        if children:
            label_bits.append(f"{children} kid{'s' if children != 1 else ''}")
        if infants:
            label_bits.append(f"{infants} infant{'s' if infants != 1 else ''}")
        p = {"adults": adults, "children": children, "infants": infants,
             "label": ", ".join(label_bits)}
    p["seats"] = p["adults"] + p["children"]  # under-2s ride on a lap for free
    p["people"] = p["adults"] + p["children"] + p["infants"]
    return p


def recommended_car_class(party: dict) -> str:
    return "minivan" if party["people"] >= 5 else "sedan"


def compute_estimate(settings: Settings, *, origin_iata: str, depart: date, ret: date,
                     return_choice: str, party: dict, need_car: bool,
                     car_class: str, purchase_date: date | None = None) -> dict:
    if ret <= depart:
        raise ValueError("Return date must be after the departure date.")
    purchase_date = purchase_date or date.today()
    source = get_price_source(settings)

    flights = source.flight_quote(origin_iata, depart, ret, purchase_date)

    flights_total = 0
    if not flights["no_flight_needed"]:
        flights_total = flights["primary"]["pp"] * party["seats"]

    car = None
    car_total = 0
    chosen_class = None
    if need_car:
        days = max(1, (ret - depart).days)
        car = source.car_quotes(days)
        chosen_class = car_class if car_class in ("sedan", "minivan") else recommended_car_class(party)
        cheapest = car["tables"][chosen_class][0]
        car["chosen_class"] = chosen_class
        car["chosen_class_label"] = CAR_CLASS_LABELS[chosen_class]
        car["recommended_class"] = recommended_car_class(party)
        car["chosen_brand"] = cheapest["brand"]
        car["chosen_total"] = cheapest["total"]
        car_total = cheapest["total"]

    grand = flights_total + car_total
    return {
        "origin": flights["origin"],
        "dates": {
            "depart": depart.isoformat(),
            "ret": ret.isoformat(),
            "return_choice": return_choice,
            "purchase_date": purchase_date.isoformat(),
            "nights": (ret - depart).days,
        },
        "party": party,
        "flights": flights,
        "car": car,
        "totals": {
            "flights": flights_total,
            "car": car_total,
            "grand": grand,
            "per_person": int(round(grand / party["people"])) if party["people"] else 0,
        },
    }
