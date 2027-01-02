"""Read-only bank accounts, through Enable Banking (a licensed PSD2 service that is free for your own accounts).

You approve access on your bank's own page; no bank password passes through here. This module can only read: besides GETs it
starts and ends consents, and it holds no code to make a payment.

Bank data stays out of the report on purpose. The report feeds the daily email, the saved dashboard file and the research
agent, and bank payments are both more private and written by strangers (anyone can put text in a transfer to you). The agent
only gets what money_tools.py hands out, and only if you turned that on.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging
import re
import secrets
import threading
import time
import webbrowser
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import parse_qs, quote, urlparse

import requests

from .config import is_demo, private_dir, write_private
from .readonly import ReadOnlyApi

log = logging.getLogger("dashboard.bank")
API = "https://api.enablebanking.com"
EVERY = 6 * 3600          # banks allow about four background reads a day
FIRST_DAYS, OVERLAP_DAYS = 365, 14
SEEN_DAYS = 1100
BALANCES = ("ITBD", "CLBD", "XPCD", "ITAV", "CLAV")   # booked first: "available" can include an overdraft limit
HOME = {"revolut": "LT"}   # banks that are listed under the country of their licence, not under the Netherlands
OWN_NAMES = ("trading 212", "trading212", "saxo bank")
SHARED, SHARED_BUCKET = re.compile(r"tikkie|splitser|wie ?betaalt ?wat", re.I), "Tikkies and shared costs"
_lock = threading.Lock()


class BankError(RuntimeError):
    pass


class ConsentEnded(BankError):
    pass


# ---------------------------------------------------------------- files
def _read(name: str) -> dict:
    try:
        d = json.loads((private_dir() / name).read_text(encoding="utf-8"))
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def _write(name: str, d: dict) -> None:
    write_private(private_dir() / name, json.dumps(d))


def links() -> list[dict]:
    return _read("bank_links.json").get("links") or []


def _save_links(rows: list[dict]) -> None:
    _write("bank_links.json", {"links": rows})


def _salt() -> bytes:
    p = private_dir() / "bank_salt"
    if not p.exists():
        write_private(p, secrets.token_hex(32))
    return p.read_text(encoding="utf-8").encode()


def _peer(iban: str | None) -> str | None:
    """Recognises an account number again without storing it: other people's IBANs are not ours to keep."""
    iban = re.sub(r"\s", "", iban or "").upper()
    return hmac.new(_salt(), iban.encode(), hashlib.sha256).hexdigest()[:20] if iban else None


def setup(app_id: str, pem: Path, redirect: str) -> None:
    """Copy the application's key into the private folder."""
    from cryptography.hazmat.primitives.serialization import load_pem_private_key
    if not re.fullmatch(r"[0-9A-Za-z-]{8,64}", app_id):
        raise BankError("That does not look like an application ID")
    u = urlparse(redirect)
    if u.scheme != "https" or not u.hostname:
        raise BankError("The redirect URL must start with https://, exactly as registered at Enable Banking")
    text = pem.read_text(encoding="utf-8")
    try:
        load_pem_private_key(text.encode(), None)
    except Exception as exc:
        raise BankError(f"{pem.name} is not a usable private key") from exc
    write_private(private_dir() / "bank_key.pem", text)
    _write("bank_app.json", {"app_id": app_id, "redirect": redirect})


# ---------------------------------------------------------------- Enable Banking
def _b64(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


class Client:
    def __init__(self, timeout: int = 45):
        app = _read("bank_app.json")
        key = private_dir() / "bank_key.pem"
        if not app.get("app_id") or not key.exists():
            raise BankError("Enable Banking is not set up yet. Run: python -m portfolio_dashboard bank setup")
        from cryptography.hazmat.primitives.serialization import load_pem_private_key
        self.app_id, self.redirect = app["app_id"], app["redirect"]
        self._key = load_pem_private_key(key.read_bytes(), None)
        # starting and ending a consent is all that can be sent; a refused read is not repeated, because banks count reads
        self.api = ReadOnlyApi(API, lambda: {"Authorization": f"Bearer {self._token()}"}, allow=("POST /auth", "POST /sessions", "DELETE /sessions/*"),
                               timeout=timeout, retries=0)

    def _token(self) -> str:
        from cryptography.hazmat.primitives import hashes
        from cryptography.hazmat.primitives.asymmetric import padding
        now = int(time.time())
        part = ".".join(_b64(json.dumps(d, separators=(",", ":")).encode()) for d in (
            {"typ": "JWT", "alg": "RS256", "kid": self.app_id},
            {"iss": "enablebanking.com", "aud": "api.enablebanking.com", "iat": now - 5, "exp": now + 300}))
        return part + "." + _b64(self._key.sign(part.encode(), padding.PKCS1v15(), hashes.SHA256()))

    def call(self, method: str, path: str, params: dict | None = None, body: dict | None = None) -> dict:
        r = self.api.request(method, path, params, body)
        try:
            d = r.json()
        except ValueError:
            d = {}
        if 200 <= r.status_code < 300:
            return d if isinstance(d, dict) else {}
        why = str((d.get("error") if isinstance(d, dict) else None) or "")
        if why in ("EXPIRED_SESSION", "CLOSED_SESSION", "REVOKED_SESSION", "SESSION_DOES_NOT_EXIST"):
            raise ConsentEnded("The bank's permission has ended")
        if r.status_code == 429 or why == "ASPSP_RATE_LIMIT_EXCEEDED":
            raise BankError("The bank allows no more reads today")
        raise BankError(f"Enable Banking answered {r.status_code}" + (f" ({why})" if re.fullmatch(r"[A-Z_]{3,60}", why) else ""))

    def find_bank(self, name: str, country: str) -> dict:
        rows = self.call("GET", "/aspsps", {"country": country, "psu_type": "personal"}).get("aspsps") or []
        want = name.casefold()
        hits = [b for b in rows if b.get("name", "").casefold() == want] or [b for b in rows if want in b.get("name", "").casefold()]
        if len(hits) != 1:
            raise BankError(f"No bank called {name} in {country}" if not hits else "Which one: " + ", ".join(b["name"] for b in hits) + "?")
        return hits[0]

    def transactions(self, uid: str, since: date) -> list[dict]:
        rows, q = [], {"date_from": since.isoformat()}
        for _ in range(100):   # a page can be empty and still have a next one
            d = self.call("GET", f"/accounts/{quote(uid, safe='')}/transactions", q)
            rows += d.get("transactions") or []
            if not d.get("continuation_key"):
                return rows
            q = {**q, "continuation_key": d["continuation_key"]}
        raise BankError("Too many pages of payments")


# ---------------------------------------------------------------- linking
def code_from(answer: str, state: str) -> str:
    """The code in the address the bank sent the browser back to. The state proves it belongs to this request."""
    q = {k: v[0] for k, v in parse_qs(urlparse(answer.strip()).query).items()}
    if q.get("error"):
        raise BankError("The bank did not give access")
    if not secrets.compare_digest(q.get("state", "").encode(), state.encode()) or not q.get("code"):
        raise BankError("That address does not belong to this request. Start again.")
    return q["code"]


def which(words: list[str]) -> tuple[str, str]:
    """Bank and country from the command line: Rabobank, Revolut, or Revolut LT."""
    parts = " ".join(words).split()
    if len(parts) > 1 and re.fullmatch(r"[A-Za-z]{2}", parts[-1]):
        return " ".join(parts[:-1]), parts[-1].upper()
    name = " ".join(parts)
    return name, HOME.get(name.casefold(), "NL")


def link(name: str, country: str = "NL", ask=input, show=print, open_url=webbrowser.open) -> dict:
    api = Client()
    bank = api.find_bank(name, country)
    seconds = min(int(bank.get("maximum_consent_validity") or 90 * 86400), 180 * 86400) - 600
    until = datetime.now(timezone.utc) + timedelta(seconds=seconds)
    state = secrets.token_urlsafe(24)
    start = api.call("POST", "/auth", body={
        "access": {"valid_until": until.isoformat(timespec="seconds")}, "aspsp": {"name": bank["name"], "country": bank["country"]},
        "state": state, "redirect_url": api.redirect, "psu_type": "personal"})
    if urlparse(start.get("url") or "").scheme != "https":
        raise BankError("Enable Banking gave no sign-in page")
    show(f"Approve access on {bank['name']}'s page in your browser. Afterwards the browser shows a page that cannot load: that is\n"
         "expected. Copy the whole address from the address bar and paste it here within a few minutes.")
    open_url(start["url"])
    ses = api.call("POST", "/sessions", body={"code": code_from(ask("Address: "), state)})
    found = ses.get("accounts") or []
    if not found:
        raise BankError("No accounts came back. Link them first in the Enable Banking Control Panel (Activate by linking accounts).")
    accounts, seen = [], {}
    for a in found:
        iban, ccy = (a.get("account_id") or {}).get("iban") or "", a.get("currency") or "EUR"
        ident = f"{a.get('identification_hash') or a['uid']}:{ccy}"     # one IBAN can hold several currencies
        seen[ident] = seen.get(ident, 0) + 1
        ident += f":{seen[ident]}" if seen[ident] > 1 else ""
        about = ", ".join(dict.fromkeys(str(a[k]) for k in ("details", "product", "name") if a.get(k)))    # name is the holder or holders
        show(f"\n{about or 'Account'}  ending in {iban[-4:] or '?'}  {ccy}")
        if ask("  Add it? [Y/n] ").strip().lower().startswith("n"):
            continue
        label = ask("  Name on the dashboard: ").strip()[:40] or f"{bank['name']} {iban[-4:]}"
        joint = ask("  Shared with someone? [y/N] ").strip().lower().startswith("y")
        share, payments = 1.0, True
        if joint:
            try:
                share = float(ask("  Your share in percent [50]: ").strip().replace("%", "") or 50) / 100
            except ValueError:
                share = 0.5
            if not 0 < share <= 1:
                raise BankError("The share must be between 1 and 100")
            payments = ask("  Also read its payments? They include the other person's, so ask them first. [y/N] ").strip().lower().startswith("y")
        accounts.append({"uid": a["uid"], "hash": ident, "peer": _peer(iban), "last4": iban[-4:],
                         "currency": ccy, "label": label, "joint": joint, "share": share, "payments": payments})
    row = {"bank": bank["name"], "country": bank["country"], "session": ses["session_id"],
           "until": (ses.get("access") or {}).get("valid_until") or until.isoformat(), "accounts": accounts}
    with _lock:
        rows = links()
        for old in [r for r in rows if r["bank"] == row["bank"] and r["country"] == row["country"]]:
            _end(api, old)
        _save_links([r for r in rows if (r["bank"], r["country"]) != (row["bank"], row["country"])] + ([row] if accounts else []))
        keep = {a["hash"] for r in links() for a in r["accounts"]}
        data = {k: v for k, v in _read("bank_data.json").items() if k in keep}
        for a in accounts:      # read it now, also after a renewal
            data.get(a["hash"], {}).update({"tried": 0, "ended": False, "error": None})
        _write("bank_data.json", data)
    if not accounts:
        _end(api, row)
    return row


def _end(api: Client, row: dict) -> bool:
    try:
        api.call("DELETE", f"/sessions/{quote(row['session'], safe='')}")
        return True
    except ConsentEnded:
        return True
    except Exception as exc:
        log.warning("Consent for %s not ended: %s", row["bank"], exc)
        return False


def unlink(name: str) -> bool:
    """End the consent and delete what was stored. Returns whether Enable Banking confirmed the end of the consent."""
    with _lock:
        rows = links()
        gone = [r for r in rows if r["bank"].casefold() == name.casefold()]
        if not gone:
            raise BankError(f"{name} is not linked")
        ended = all([_end(Client(), r) for r in gone])
        _save_links([r for r in rows if r not in gone])
        drop = {a["hash"] for r in gone for a in r["accounts"]}
        _write("bank_data.json", {k: v for k, v in _read("bank_data.json").items() if k not in drop})
    return ended


# ---------------------------------------------------------------- reading
def _balance(rows: list[dict]) -> tuple[float, str] | None:
    def rank(b):
        t = b.get("balance_type")
        return BALANCES.index(t) if t in BALANCES else len(BALANCES)
    for b in sorted(rows, key=rank):
        try:
            return float(b["balance_amount"]["amount"]), b["balance_amount"].get("currency") or "EUR"
        except (KeyError, TypeError, ValueError):
            continue
    return None


def _payment(t: dict) -> dict | None:
    """What the dashboard keeps of a booked payment. Descriptions are only used when the bank gives no name."""
    if t.get("status") not in (None, "BOOK"):
        return None
    try:
        amount = abs(float(t["transaction_amount"]["amount"]))
    except (KeyError, TypeError, ValueError):
        return None
    out = t.get("credit_debit_indicator") == "DBIT"
    side = "creditor" if out else "debtor"
    day = str(t.get("booking_date") or t.get("transaction_date") or t.get("value_date") or "")[:10]
    if not re.fullmatch(r"\d{4}-\d\d-\d\d", day):
        return None
    text = " ".join(str(x) for x in t.get("remittance_information") or [])
    name = (t.get(side) or {}).get("name") or text
    row = {"date": day, "amount": -amount if out else amount, "name": re.sub(r"\s+", " ", name).strip()[:80],
           "peer": _peer((t.get(side + "_account") or {}).get("iban"))}
    if SHARED.search(name + " " + text):     # only here the description says who or what it was for
        row["note"] = _tidy(text)
    return row


def _tidy(text: str) -> str:
    """A description without account numbers and payment references."""
    text = re.sub(r"\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b|\b\d{9,}\b", " ", text)
    return re.sub(r"\s*,(?:\s*,)+", ",", re.sub(r"\s+", " ", text)).strip(" ,.-")[:120]


def _rate(ccy: str) -> float | None:
    if ccy == "EUR":
        return 1.0
    try:
        from . import marketdata as md
        s = md.fx_series({ccy}, "EUR", 1)[ccy].dropna()
        return float(s.iloc[-1]) if len(s) else None
    except Exception:
        return None


def refresh(force: bool = False, today: date | None = None) -> None:
    """Read every linked account that is due. What fails keeps its last known figures, with the reason."""
    if is_demo() or not links():
        return
    today = today or date.today()
    with _lock:
        api, data, now = Client(), _read("bank_data.json"), time.time()
        for row in links():
            for a in row["accounts"]:
                d = data.get(a["hash"]) or {}
                if not force and now - d.get("tried", 0) < EVERY:
                    continue
                d = {**d, "tried": now, "error": None}
                try:
                    bal = _balance(api.call("GET", f"/accounts/{quote(a['uid'], safe='')}/balances").get("balances") or [])
                    if bal is None:
                        raise BankError("The bank gave no balance")
                    seen = {**(d.get("seen") or {}), today.isoformat(): bal[0]}     # one balance a day, for accounts without payments
                    d.update({"balance": bal[0], "currency": bal[1], "rate": _rate(bal[1]) or d.get("rate"), "as_of": now,
                              "seen": dict(sorted(seen.items())[-SEEN_DAYS:])})
                    if a["payments"]:
                        last = d.get("read_to")
                        since = date.fromisoformat(last) - timedelta(days=OVERLAP_DAYS) if last else today - timedelta(days=FIRST_DAYS)
                        try:
                            new = api.transactions(a["uid"], since)
                        except (ConsentEnded, requests.RequestException):
                            raise
                        except BankError:
                            if last:
                                raise
                            since = today - timedelta(days=89)   # some banks give a year only right after approval
                            new = api.transactions(a["uid"], since)
                        keep = [p for p in d.get("payments") or [] if p["date"] < since.isoformat()]
                        d.setdefault("read_from", since.isoformat())
                        d["payments"] = keep + [p for p in map(_payment, new) if p and p["date"] >= since.isoformat()]
                        d["read_to"] = today.isoformat()
                    else:
                        for k in ("payments", "read_to", "read_from"):
                            d.pop(k, None)
                except ConsentEnded as exc:
                    d.update({"error": str(exc), "ended": True})
                except BankError as exc:
                    d["error"] = str(exc)
                except Exception as exc:
                    d["error"] = f"The bank could not be reached ({type(exc).__name__})"
                else:
                    d["ended"] = False
                data[a["hash"]] = d
        _write("bank_data.json", data)


# ---------------------------------------------------------------- what the page shows
def _history(rows: list[dict], data: dict, today: date) -> dict | None:
    """The total at your share for every day, worked back from today's balances through the payments. An account whose payments
    are not read has no past to work out: it follows the balances read so far and is level before the first one ("level")."""
    use = [(a, data.get(a["hash"]) or {}) for r in rows for a in r["accounts"]]
    use = [(a, d) for a, d in use if d.get("balance") is not None and d.get("rate")]
    known = [d["read_from"] for _, d in use if d.get("read_from")] or [min(d["seen"]) for _, d in use if d.get("seen")]
    if not known:
        return None
    start = date.fromisoformat(max(known))
    days = [(start + timedelta(days=i)).isoformat() for i in range(max((today - start).days, 0) + 1)]
    total, level = [0.0] * len(days), []
    for a, d in use:
        value = d["rate"] * a["share"]
        if d.get("read_from"):
            moves: dict[str, float] = {}
            for p in d.get("payments") or []:
                moves[p["date"]] = moves.get(p["date"], 0.0) + p["amount"]
            left = d["balance"] - sum(v for k, v in moves.items() if k > days[-1])
            for i in range(len(days) - 1, -1, -1):
                total[i] += left * value
                left -= moves.get(days[i], 0.0)
        else:
            seen = d.get("seen") or {}
            first = min(seen, default=days[-1])
            now = seen.get(first, d["balance"])
            for i, k in enumerate(days):
                now = seen.get(k, now)
                total[i] += now * value
            if first > days[0]:
                level.append(a["label"])
    return {"from": days[0], "values": [round(v, 2) for v in total], "level": level}


def view(settings, today: date | None = None, demo: bool = False, limit: int | None = 500) -> dict:
    """Balances at your share, and money in and out per month. Nothing here identifies an account beyond four digits."""
    from .spending import bucket_for
    today = today or date.today()
    rows, data = (links(), _read("bank_data.json")) if not (demo or is_demo()) else _demo_bank(today)
    if not rows:
        return {"linked": False, "accounts": []}
    mine = {a["peer"] for r in rows for a in r["accounts"] if a.get("peer")}
    names = [n.casefold() for n in (*OWN_NAMES, *settings.own_transfers) if n.strip()]
    if any("revolut" in r["bank"].casefold() for r in rows):
        names.append("revolut")      # a top-up by card carries no account number
    first = f"{today.year - 1}-{today.month:02d}"
    months: dict[str, dict] = {}
    accounts, payments = [], []
    for r in rows:
        left = (datetime.fromisoformat(r["until"].replace("Z", "+00:00")).date() - today).days
        for a in r["accounts"]:
            d = data.get(a["hash"]) or {}
            share, rate = a["share"], d.get("rate")
            full = d["balance"] * rate if d.get("balance") is not None and rate else None
            accounts.append({"bank": r["bank"], "label": a["label"], "last4": a["last4"], "joint": a["joint"], "share": share,
                             "currency": d.get("currency") or a["currency"], "balance": d.get("balance"), "full": full,
                             "value": None if full is None else full * share, "payments": a["payments"],
                             "as_of": d.get("as_of") and datetime.fromtimestamp(d["as_of"]).isoformat(timespec="minutes"),
                             "error": d.get("error"), "ended": bool(d.get("ended")) or left < 0, "days_left": max(left, 0)})
            for p in d.get("payments") or [] if rate else []:
                name = p["name"] or "No name given"
                own = (p.get("peer") in mine) or any(n in name.casefold() for n in names)
                value, kind = p["amount"] * rate * share, "own" if own else "out" if p["amount"] < 0 else "in"
                shared = kind != "own" and bool(SHARED.search(name + " " + (p.get("note") or "")))
                if kind == "in" and shared:
                    kind = "back"    # others paying you back: less spending, not income
                elif kind == "in" and a["joint"]:
                    kind = "own"     # money into a shared pot is someone topping it up, not income
                bucket = SHARED_BUCKET if shared else bucket_for(name, "", settings.spending_overrides) if kind == "out" else None
                payments.append({"date": p["date"], "name": name, "account": a["label"], "n": len(accounts) - 1, "value": value, "kind": kind, "bucket": bucket, "note": p.get("note") or ""})
                if kind != "own" and p["date"][:7] >= first:
                    m = months.setdefault(p["date"][:7], {"month": p["date"][:7], "in": 0.0, "out": 0.0, "buckets": {}})
                    m["in" if kind == "in" else "out"] += value if kind == "in" else -value
                    if bucket:
                        m["buckets"][bucket] = m["buckets"].get(bucket, 0.0) - value
    since = max((d["read_from"] for d in data.values() if d.get("read_from")), default="")
    for m in months.values():        # averages use months that every account was read for, from the first day to the last
        m["full"] = since <= m["month"] + "-01" and m["month"] < today.isoformat()[:7]
    payments.sort(key=lambda p: p["date"], reverse=True)
    known = [a["value"] for a in accounts if a["value"] is not None]
    return {"linked": True, "accounts": accounts, "total": sum(known), "complete": len(known) == len(accounts),
            "months": [months[k] for k in sorted(months)], "payments": payments[:limit], "history": _history(rows, data, today)}


def _demo_bank(today: date) -> tuple[list[dict], dict]:
    """Invented accounts for --demo."""
    import random
    rng = random.Random(7)
    acc = lambda h, label, joint=False: {"uid": h, "hash": h, "peer": h, "last4": {"a": "0123", "b": "0456", "c": "0789"}[h], "currency": "EUR",
                                         "label": label, "joint": joint, "share": 0.5 if joint else 1.0, "payments": True}
    until = (today + timedelta(days=143)).isoformat() + "T00:00:00+00:00"
    rows = [{"bank": "Example Bank", "country": "NL", "session": "", "until": until, "accounts": [acc("a", "Current account"), acc("b", "Savings")]},
            {"bank": "Sample Pay", "country": "NL", "session": "", "until": until, "accounts": [acc("c", "Joint account", True)]}]
    pay = {"a": [], "b": [], "c": []}
    for i in range(300):
        d = today - timedelta(days=i)
        add = lambda h, name, amount, peer=None, d=d: pay[h].append({"date": d.isoformat(), "amount": amount, "name": name, "peer": peer})
        if d.day == 25:
            add("a", "Employer payroll", 3650.0)
        if d.day == 26:
            add("a", "To savings", -400.0, "b")
            add("b", "From current account", 400.0, "a")
            add("a", "Joint account", -700.0, "c")
            add("c", "Top-up", 1400.0)
        if d.day == 1:
            add("c", "Rent", -980.0)
            add("a", "Trading 212", -900.0)
        if d.weekday() in (1, 5):
            add("c", "Greenfield Supermarket", -round(rng.uniform(22, 88), 2))
        if d.weekday() == 4:
            add("a", "Trattoria Fontana Restaurant", -round(rng.uniform(18, 60), 2))
    now = time.time()
    bal = {"a": 2840.55, "b": 11250.0, "c": 1630.4}
    return rows, {h: {"balance": bal[h], "currency": "EUR", "rate": 1.0, "as_of": now, "payments": pay[h], "read_from": (today - timedelta(days=299)).isoformat()} for h in pay}


# ---------------------------------------------------------------- command line
def command(args: list[str], settings, ask=input) -> int:
    what, rest = (args[0].lower() if args else "status"), args[1:]
    if what == "setup":
        app_id = ask("Application ID: ").strip()
        here = Path.home() / "Downloads" / f"{app_id}.pem"      # where the browser saves it
        given = "" if here.is_file() and not ask(f"Use the key {here}? [Y/n] ").strip().lower().startswith("n") else \
            ask("Path of the downloaded .pem file: ").strip().strip('"')
        pem = Path(given).expanduser() if given else here
        redirect = ask("Redirect URL as registered [https://localhost/bank]: ").strip() or "https://localhost/bank"
        setup(app_id, pem, redirect)
        print(f"Saved in {private_dir()}. Now delete {pem}: it opens your bank data to anyone who has it.")
    elif what == "link" and rest:
        row = link(*which(rest))
        if not row["accounts"]:
            print("Nothing added.")
            return 0
        refresh(force=False)
        return command(["status"], settings)
    elif what == "unlink" and rest:
        ended = unlink(" ".join(rest))
        print("Removed, and its data is deleted." + ("" if ended else " Enable Banking did not confirm the end of the consent: also end it in your bank's app."))
    elif what in ("status", "refresh"):
        if what == "refresh":
            refresh(force=True)
        v = view(settings)
        if not v["linked"]:
            print("No bank linked. Start with: python -m portfolio_dashboard bank setup")
        for a in v["accounts"]:
            amount = "no balance yet" if a["value"] is None else f"{a['value']:,.2f} EUR"
            print(f"  {a['bank']:<14} {a['label']:<24} {amount:>16}  {a['share']:.0%} yours, access for {a['days_left']} days" + (f"  ! {a['error']}" if a["error"] else ""))
    else:
        print("Use: bank setup | bank link Rabobank | bank link Revolut | bank status | bank refresh | bank unlink Rabobank")
        return 1
    return 0
