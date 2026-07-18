"""Sanity tests for the heuristic pricing model."""
from datetime import date

import pytest

from app import airports
from app.estimator import party_from_form, recommended_car_class
from app.pricing.heuristic import HeuristicPriceSource

DEPART = date(2027, 6, 29)
RET = date(2027, 7, 8)
BUY = date(2026, 7, 18)

src = HeuristicPriceSource()


def quote(iata: str) -> dict:
    return src.flight_quote(iata, DEPART, RET, BUY)


def test_distances_sane():
    assert 1780 <= airports.miles_to_ord("SFO") <= 1900
    assert 550 <= airports.miles_to_ord("ATL") <= 660
    assert airports.miles_to_ord("MKE") < 100


def test_fare_grows_with_distance_within_class():
    hub_close = quote("MSP")["primary"]["pp"]   # ~330 mi hub
    hub_far = quote("SFO")["primary"]["pp"]     # ~1850 mi hub
    assert hub_far > hub_close


def test_small_airport_premium():
    ict = quote("ICT")["primary"]["pp"]         # small, ~590 mi
    atl = quote("ATL")["primary"]["pp"]         # hub, ~600 mi
    assert ict > atl


def test_fare_floor_applies():
    assert quote("MSP")["primary"]["pp"] >= 189


def test_unknown_airport_gets_connecting_quote():
    q = quote("EUG")  # Eugene, OR — not in curated table
    assert q["primary"]["kind"] == "connecting"
    assert q["primary"]["pp"] > 0


def test_bad_airport_raises():
    with pytest.raises(ValueError):
        quote("ZZZ")


def test_chicago_local_needs_no_flight():
    q = quote("MDW")
    assert q["no_flight_needed"] is True


def test_drive_suggestion_for_nearby():
    q = quote("MKE")
    assert q["drive"] is not None and q["drive"]["miles"] < 150


def test_southwest_alternative_present_and_cheaper():
    q = quote("LAX")  # has both ORD legacy + MDW Southwest; far enough to clear the fare floor
    kinds = {o["kind"]: o for o in [q["primary"], *q["alternatives"]]}
    assert "mdw_nonstop" in kinds
    assert kinds["mdw_nonstop"]["pp"] < kinds["ord_nonstop"]["pp"]
    # short routes may both sit on the floor — allow equality there
    q_stl = quote("STL")
    kinds_stl = {o["kind"]: o for o in [q_stl["primary"], *q_stl["alternatives"]]}
    assert kinds_stl["mdw_nonstop"]["pp"] <= kinds_stl["ord_nonstop"]["pp"]


def test_buy_windows_cover_today_and_sweet_spot():
    q = quote("SFO")
    windows = q["buy"]["windows"]
    assert sum(1 for w in windows if w["current"]) == 1
    sweet = next(w for w in windows if w["sweet"])
    priced = [w["pp"] for w in windows if w["pp"]]
    assert sweet["pp"] == min(priced)  # sweet spot must be the cheapest window


def test_july4_seasonality_flagged():
    assert quote("SFO")["season_july4"] is True


def test_car_quotes_weekly_discount_and_ordering():
    nine = src.car_quotes(9)
    assert nine["days"] == 9
    for cls in ("sedan", "minivan"):
        rows = nine["tables"][cls]
        assert len(rows) == 5  # Alamo, Enterprise, Budget, Avis, Hertz
        totals = [r["total"] for r in rows]
        assert totals == sorted(totals)
    # weekly discount: 9 days must cost less than 3x a 3-day rental
    three = src.car_quotes(3)
    assert nine["tables"]["sedan"][0]["total"] < 3 * three["tables"]["sedan"][0]["total"]


def test_car_minivan_costs_more_than_sedan():
    q = src.car_quotes(9)
    assert q["tables"]["minivan"][0]["total"] > q["tables"]["sedan"][0]["total"]


def test_turo_and_costco_present():
    q = src.car_quotes(9)
    assert q["turo"]["sedan"]["total"] > 0
    assert q["costco"]["estimates"]["sedan"] < q["tables"]["sedan"][0]["total"]
    assert "costcotravel.com" in q["costco"]["url"]


def test_party_math():
    fam = party_from_form("family2", 0, 0, 0)
    assert fam["seats"] == 4 and fam["people"] == 4
    custom = party_from_form("custom", 2, 1, 1)
    assert custom["seats"] == 3 and custom["people"] == 4  # infant rides free
    assert recommended_car_class(party_from_form("family3", 0, 0, 0)) == "minivan"
    assert recommended_car_class(party_from_form("couple", 0, 0, 0)) == "sedan"
