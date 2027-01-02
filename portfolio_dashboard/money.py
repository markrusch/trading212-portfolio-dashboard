"""Everything you own in one answer for the page: bank accounts, amounts you keep by hand, and a box 3 estimate.

Amounts kept by hand are for what has no safe connection: an open WieBetaaltWat balance, a pension (behind DigiD), a tax refund
or bill, a loan. They are stored next to the bank data, outside the project folder.
"""
from __future__ import annotations

import json
import math
import re
import secrets
import threading
from datetime import date

from . import bank
from .config import is_demo, private_dir, report_file, write_private

_lock = threading.Lock()
MOST = 40
# kind: (counts towards the total unless you choose otherwise, box 3 group or None when it is not taxed there)
KINDS = {"friends": (True, "other"), "pension": (False, None), "tax": (True, None), "loan": (True, "debt"),
         "savings": (True, "bank"), "other": (True, "other")}


class AmountError(ValueError):
    """The message is shown to the user."""


# ---------------------------------------------------------------- amounts kept by hand
def _file():
    return private_dir() / "amounts.json"


def amounts(demo: bool = False) -> list[dict]:
    if demo or is_demo():
        day = date.today().isoformat()
        return [{"id": "d1", "kind": "friends", "name": "WieBetaaltWat", "value": 64.5, "counts": True, "updated": day},
                {"id": "d2", "kind": "pension", "name": "Pension", "value": 21400.0, "counts": False, "updated": day}]
    try:
        d = json.loads(_file().read_text(encoding="utf-8"))
        return [x for x in d.get("amounts") or [] if isinstance(x, dict)]
    except (OSError, ValueError, AttributeError):
        return []


def save_amount(d: dict) -> None:
    name = re.sub(r"\s+", " ", str(d.get("name") or "")).strip()[:40]
    kind = d.get("kind")
    try:
        size = abs(float(d.get("amount")))
    except (TypeError, ValueError):
        size = math.nan
    if not name:
        raise AmountError("Give it a name.")
    if kind not in KINDS:
        raise AmountError("Choose what it is.")
    if not math.isfinite(size) or size > 1e8:
        raise AmountError("That amount is not a number.")
    owe = kind == "loan" or d.get("owe") is True
    row = {"id": str(d.get("id") or ""), "kind": kind, "name": name, "value": round(-size if owe else size, 2),
           "counts": d.get("counts") is True, "updated": date.today().isoformat()}
    with _lock:
        rows = amounts()
        at = next((i for i, x in enumerate(rows) if x.get("id") == row["id"]), None)
        if at is not None:
            rows[at] = row
        elif row["id"]:
            raise AmountError("That amount no longer exists.")
        elif len(rows) >= MOST:
            raise AmountError("That is the most amounts the list can hold.")
        else:
            rows.append({**row, "id": secrets.token_hex(6)})
        write_private(_file(), json.dumps({"amounts": rows}))


def delete_amount(ident: str) -> None:
    with _lock:
        write_private(_file(), json.dumps({"amounts": [x for x in amounts() if x.get("id") != ident]}))


# ---------------------------------------------------------------- box 3
# belastingdienst.nl, "Hoe is het box 3-inkomen op mijn voorlopige aanslag 2027 berekend?" (read on 2 January 2027).
# The percentages for bank money and debts are provisional until early 2028.
BOX3 = {2027: {"bank": 0.0127, "other": 0.0638, "debt": 0.0285, "rate": 0.36, "free": 60_280, "debt_free": 3_900}}


def box3_tax(bank_money: float, other: float, debts: float, r: dict) -> float:
    debts = max(0.0, debts - r["debt_free"])
    base = bank_money + other - debts
    if base <= r["free"]:
        return 0.0
    income = bank_money * r["bank"] + other * r["other"] - debts * r["debt"]
    return max(0.0, income * round((base - r["free"]) / base, 4) * r["rate"])


def _report(demo: bool) -> dict:
    p = report_file().with_name("report_demo.json") if demo else report_file()
    try:
        m = (str(p), p.stat().st_mtime_ns)
        if _seen.get("at") != m:
            d = json.loads(p.read_text(encoding="utf-8"))
            _seen.update(at=m, report={k: d.get(k) for k in ("account", "account_history", "brokers", "savings")})
        return _seen["report"]
    except (OSError, ValueError):
        return {}


_seen: dict = {}


def box3(view: dict, rows: list[dict], report: dict, today: date | None = None) -> dict | None:
    """Estimated from what you had when the year began: the end of 31 December. For one person, with your share of joint accounts."""
    today = today or date.today()
    year, day, notes = today.year, f"{today.year - 1}-12-31", []
    r = BOX3.get(year) or BOX3[max(BOX3)]
    h, hist = view.get("history") or {}, report.get("account_history") or {}
    bank_money = 0.0
    if view.get("accounts"):
        if not h.get("values"):
            return None
        i = (date.fromisoformat(day) - date.fromisoformat(h["from"])).days
        if i < 0:
            notes.append(f"Your bank balances are known from {h['from']}, so that day is used.")
        elif h.get("level"):
            notes.append("The balance of " + " and ".join(h["level"]) + " on that day is assumed to be the first one read.")
        bank_money = h["values"][min(max(i, 0), len(h["values"]) - 1)]
    cash = invested = 0.0
    at = [i for i, d in enumerate(hist.get("dates") or []) if d <= day]
    if at:
        invested, cash = hist["invested"][at[-1]], hist["cash"][at[-1]]
    elif not report.get("account"):
        return None
    for b in report.get("brokers") or []:
        if (b.get("in_history") is False or not at) and b.get("value") is not None:
            cash, invested = cash + (b.get("cash") or 0.0), invested + (b.get("invested") or 0.0)
            notes.append(f"For {b['name']} today's value is used.")
    other = debts = 0.0
    for x in rows:
        group = KINDS.get(x["kind"], (True, None))[1]
        if group and x["value"] < 0:
            debts -= x["value"]
        elif group == "bank":
            bank_money += x["value"]
        elif group:
            other += x["value"]
    if any(KINDS.get(x["kind"], (True, None))[1] for x in rows):
        notes.append("Your other amounts are used as they are now.")
    low = box3_tax(bank_money + cash, invested + other, debts, r)
    high = box3_tax(bank_money, cash + invested + other, debts, r)
    return {"year": year, "rules": year if year in BOX3 else max(BOX3), "day": day, "bank": bank_money, "broker_cash": cash, "invested": invested,
            "other": other, "debts": debts, "low": round(low), "high": round(high), "rates": r, "notes": notes}


# ---------------------------------------------------------------- the whole answer
def page(settings, demo: bool = False, today: date | None = None) -> dict:
    from .money_tools import enabled
    v, rows = bank.view(settings, today, demo), amounts(demo)
    try:
        tax = box3(v, rows, _report(demo), today)
    except (KeyError, IndexError, TypeError, ValueError):
        tax = None
    return {**v, "other": rows, "box3": tax, "agent": enabled()}
