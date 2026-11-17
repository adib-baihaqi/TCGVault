"""Live exchange rates (base USD) from open.er-api.com – free, no API key."""
import datetime as dt

import httpx

from . import db

URL = "https://open.er-api.com/v6/latest/USD"


def update_rates() -> dict:
    """Fetch live rates for every currency in settings. Raises on network errors."""
    data = httpx.get(URL, timeout=15).json()
    live = data["rates"]
    rates = db.get_settings()["rates"]
    for k in list(rates):
        if k in live:
            rates[k] = live[k]
    db.set_setting("rates", rates)
    db.set_setting("rates_updated", dt.datetime.now().isoformat(timespec="seconds"))
    return {"rates": rates, "updated": data.get("time_last_update_utc")}


def try_update_rates() -> bool:
    try:
        update_rates()
        return True
    except Exception as e:  # offline etc. – keep the last known rates
        print("rate update failed:", e)
        return False
