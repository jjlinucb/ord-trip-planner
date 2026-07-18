"""Stub for a live-price backend via SerpApi's Google Flights API.

To activate later:
  1. Get a key at serpapi.com (Google Flights engine).
  2. Set TRIP_PRICE_SOURCE=serpapi and TRIP_SERPAPI_KEY=... in .env
  3. Implement the two methods below to return the same dict shapes as
     app/pricing/heuristic.py (see its docstrings) — the rest of the app
     (forms, results page, admin, saved estimates) needs no changes.
"""
from __future__ import annotations

from ..config import Settings


class SerpApiPriceSource:
    def __init__(self, settings: Settings):
        if not settings.serpapi_key:
            raise RuntimeError("TRIP_SERPAPI_KEY is not set — cannot use the serpapi price source")
        self.key = settings.serpapi_key

    def flight_quote(self, origin_iata, depart, ret, purchase_date) -> dict:
        raise NotImplementedError(
            "SerpApi flight lookups not implemented yet — see module docstring"
        )

    def car_quotes(self, days: int) -> dict:
        raise NotImplementedError(
            "Live car quotes not implemented yet — see module docstring"
        )
