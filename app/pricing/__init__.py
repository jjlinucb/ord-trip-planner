"""Price sources are swappable behind one interface.

Today: `heuristic` (free, formula-based estimates).
Later: implement `PriceSource` against a real API (e.g. SerpApi Google Flights,
Amadeus) and flip TRIP_PRICE_SOURCE — nothing else in the app changes.
"""
from __future__ import annotations

from typing import Protocol

from ..config import Settings


class PriceSource(Protocol):
    def flight_quote(self, origin_iata: str, depart, ret, purchase_date) -> dict: ...
    def car_quotes(self, days: int) -> dict: ...


def get_price_source(settings: Settings) -> "PriceSource":
    if settings.price_source == "serpapi":
        from .serpapi_source import SerpApiPriceSource

        return SerpApiPriceSource(settings)
    from .heuristic import HeuristicPriceSource

    return HeuristicPriceSource()
