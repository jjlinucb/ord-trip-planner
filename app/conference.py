"""Conference constants for the 2027 Chicago gathering."""
from datetime import date

CONF_NAME = "Chicago 2027"
CONF_START = date(2027, 6, 30)  # Wed
CONF_END = date(2027, 7, 7)     # Wed

DEFAULT_DEPART = date(2027, 6, 29)  # fly in the day before

# The two standard fly-home options; custom dates are also allowed.
RETURN_OPTIONS = {
    "jul7_eve": {"date": date(2027, 7, 7), "label": "Wed Jul 7 — evening flight (~8pm)"},
    "jul8": {"date": date(2027, 7, 8), "label": "Thu Jul 8 — morning flight"},
}
DEFAULT_RETURN_CHOICE = "jul8"
