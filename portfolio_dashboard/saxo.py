"""Read-only client for a Saxo Bank account (Saxo OpenAPI).

Saxo has no static API key. You sign in once in the browser (`python -m portfolio_dashboard saxo`), which gives an access
token of about 20 minutes and a refresh token that lives a little longer. The live dashboard keeps renewing it while it
runs. When the sign-in has lapsed, the last saved positions are used and revalued at current prices.

This module can only read: the sole POST goes to Saxo's sign-in server, for tokens. Create the Saxo app with trading off.
"""
from __future__ import annotations

import json
import os
import secrets
import time
import webbrowser
from contextlib import contextmanager
from datetime import date, datetime, timedelta
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urljoin, urlparse

import requests

HOSTS = {"live": ("https://live.logonvalidation.net", "https://gateway.saxobank.com/openapi"),
         "sim": ("https://sim.logonvalidation.net", "https://gateway.saxobank.com/sim/openapi")}
CASH_ASSETS = {"Stock": "STOCK", "Etf": "ETF", "Etc": "ETF", "Etn": "ETF", "Fund": "ETF", "MutualFund": "ETF",
               "Rights": "STOCK", "CompanyWarrant": "STOCK", "Bond": "BOND"}   # paid in full; the rest is leveraged


class SaxoError(RuntimeError):
    pass


class SaxoLoginNeeded(SaxoError):
    pass


# ---------------------------------------------------------------- tokens
class TokenStore:
    """Tokens on disk. Every renewal replaces the refresh token, so renewals take turns through a lock file."""

    def __init__(self, folder: Path, environment: str, key: str | None, secret: str | None, timeout: int = 30):
        if environment not in HOSTS:
            raise SaxoError(f"[saxo] environment must be live or sim, not '{environment}'")
        if not key or not secret:
            raise SaxoError("SAXO_APP_KEY or SAXO_APP_SECRET is missing from .env")
        self.file = folder / f"saxo_token_{environment}.json"
        self.auth = HOSTS[environment][0]
        self.key, self._secret, self.timeout = key, secret, timeout

    def _load(self) -> dict:
        try:
            return json.loads(self.file.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}

    def _save(self, t: dict) -> dict:
        now = time.time()
        rec = {"access_token": t["access_token"], "expires_at": now + float(t.get("expires_in") or 0),
               "refresh_token": t.get("refresh_token"), "refresh_expires_at": now + float(t.get("refresh_token_expires_in") or 0)}
        self.file.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.file.with_suffix(".tmp")
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(rec, f)
        os.replace(tmp, self.file)
        return rec

    @contextmanager
    def _lock(self):
        path = self.file.with_suffix(".lock")
        path.parent.mkdir(parents=True, exist_ok=True)
        deadline = time.time() + self.timeout + 15
        while True:
            try:
                os.close(os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY))
                break
            except (FileExistsError, PermissionError):
                try:
                    if time.time() - path.stat().st_mtime > self.timeout + 10:   # left behind by a crash
                        path.unlink(missing_ok=True)
                        continue
                except OSError:
                    pass
                if time.time() > deadline:
                    raise SaxoError("Another process is still renewing the Saxo sign-in")
                time.sleep(0.2)
        try:
            yield
        finally:
            path.unlink(missing_ok=True)

    def _request(self, data: dict) -> dict:
        r = requests.post(self.auth + "/token", data=data, auth=(self.key, self._secret), timeout=self.timeout)
        if 400 <= r.status_code < 500 and r.status_code != 429:
            raise SaxoLoginNeeded(f"Saxo refused the sign-in ({r.status_code}). Sign in again; if it keeps failing, check "
                                  "SAXO_APP_KEY, SAXO_APP_SECRET and the redirect URL.")
        r.raise_for_status()
        return self._save(r.json())

    def exchange(self, code: str, redirect_url: str) -> None:
        with self._lock():
            self._request({"grant_type": "authorization_code", "code": code, "redirect_uri": redirect_url})

    def access_token(self, min_left: float = 90, redirect_url: str | None = None) -> str:
        with self._lock():
            t = self._load()
            now = time.time()
            if t.get("access_token") and t.get("expires_at", 0) - now > min_left:
                return t["access_token"]
            if not t.get("refresh_token") or t.get("refresh_expires_at", 0) <= now:
                raise SaxoLoginNeeded("The Saxo sign-in has lapsed")
            data = {"grant_type": "refresh_token", "refresh_token": t["refresh_token"]}
            if redirect_url:
                data["redirect_uri"] = redirect_url
            return self._request(data)["access_token"]

    def signed_in(self) -> bool:
        t = self._load()
        return max(t.get("expires_at", 0), t.get("refresh_expires_at", 0)) > time.time()


def login(store: TokenStore, redirect_url: str, wait: int = 300, open_url=webbrowser.open) -> None:
    """Sign in on Saxo's own page. A one-shot server on this computer receives the code; no password passes through here."""
    u = urlparse(redirect_url)
    if u.scheme != "http" or u.hostname not in ("localhost", "127.0.0.1") or not u.port:
        raise SaxoError("[saxo] redirect_url must look like http://localhost:8765/callback")
    state, result = secrets.token_urlsafe(24), {}

    class Callback(BaseHTTPRequestHandler):
        def log_message(self, *args):   # the request line holds the code; keep it out of the logs
            pass

        def do_GET(self):
            got = urlparse(self.path)
            q = {k: v[0] for k, v in parse_qs(got.query).items()}
            ours = got.path == (u.path or "/") and secrets.compare_digest(q.get("state", "").encode(), state.encode())
            if ours:
                result.update(q)
            ok = ours and "code" in q
            text = "Signed in to Saxo. You can close this tab." if ok else "This is not a valid Saxo sign-in."
            body = f"<!doctype html><meta charset=utf-8><title>Saxo</title><p style='font:16px sans-serif;margin:40px'>{text}</p>".encode()
            self.send_response(200 if ok else 400)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    try:
        httpd = HTTPServer(("127.0.0.1", u.port), Callback)
    except OSError as exc:
        raise SaxoError(f"Port {u.port} is in use, so the Saxo sign-in can't be received: {exc}") from exc
    httpd.timeout = 1
    try:
        open_url(f"{store.auth}/authorize?" + urlencode(
            {"response_type": "code", "client_id": store.key, "state": state, "redirect_uri": redirect_url}))
        deadline = time.time() + wait
        while not result and time.time() < deadline:
            httpd.handle_request()
    finally:
        httpd.server_close()
    if "code" not in result:
        raise SaxoLoginNeeded(f"Saxo sign-in failed: {result['error']}" if result.get("error") else "No Saxo sign-in was received in time")
    store.exchange(result["code"], redirect_url)


# ---------------------------------------------------------------- reading the account
class SaxoClient:
    def __init__(self, store: TokenStore, environment: str, redirect_url: str | None = None, timeout: int = 30):
        self.base = HOSTS[environment][1]
        self.store, self.redirect_url, self.timeout = store, redirect_url, timeout

    def _get(self, path: str, params: dict | None = None, retries: int = 3) -> dict:
        url = path if path.startswith("http") else self.base + path
        if urlparse(url)[:2] != urlparse(self.base)[:2]:
            raise SaxoError("Refusing to send the Saxo token to another host")
        for attempt in range(retries + 1):
            token = self.store.access_token(redirect_url=self.redirect_url)
            r = requests.get(url, params=params, headers={"Authorization": f"Bearer {token}"}, timeout=self.timeout, allow_redirects=False)
            if r.status_code == 429 and attempt < retries:
                time.sleep(min(5 * (attempt + 1), 20))
                continue
            if r.status_code == 401:
                raise SaxoLoginNeeded("Saxo no longer accepts the sign-in (401)")
            if r.status_code != 200:
                raise SaxoError(f"Saxo answered {r.status_code} on {urlparse(url).path}")
            return r.json()
        raise SaxoError(f"Rate limited too often on {path}")

    def _all(self, path: str, params: dict, page: int = 500, max_pages: int = 100) -> list[dict]:
        rows, url, q = [], path, {**params, "$top": page, "$skip": 0}
        for _ in range(max_pages):
            d = self._get(url, q)
            data = d.get("Data") or []
            rows += data
            if d.get("__next"):
                url, q = urljoin(self.base, d["__next"]), None
            elif q and len(data) == page:
                q = {**q, "$skip": q["$skip"] + page}
            else:
                return rows
        raise SaxoError(f"Too many pages on {path}")

    def fetch(self, years: int) -> dict:
        """Everything the dashboard needs, as Saxo sends it."""
        out = {"fetched_at": datetime.now().isoformat(timespec="seconds"), "balance": self._get("/port/v1/balances/me"),
               "positions": self._all("/port/v1/netpositions/me", {"FieldGroups": "NetPositionBase,NetPositionView,DisplayAndFormat"}),
               "transactions": None, "history_error": None}
        try:
            key = self._get("/port/v1/clients/me")["ClientKey"]
            out["transactions"] = self._all("/hist/v1/transactions", {
                "ClientKey": key, "FromDate": (date.today() - timedelta(days=366 * years)).isoformat(), "ToDate": date.today().isoformat()})
        except SaxoLoginNeeded:
            raise
        except Exception as exc:   # holdings are still worth showing without their history
            out["history_error"] = f"{type(exc).__name__}: {exc}"
        return out


def load_account(settings, folder: Path) -> tuple[dict | None, str, str | None]:
    """(account, status, message). Falls back to the last saved copy; status is ok, saved or missing."""
    file = folder / "saxo_account.json"
    try:
        store = TokenStore(folder, settings.saxo_env, settings.saxo_key, settings.saxo_secret)
        acc = SaxoClient(store, settings.saxo_env, settings.saxo_redirect).fetch(settings.lookback_years)
        file.write_text(json.dumps(acc), encoding="utf-8")
        return acc, "ok", None
    except Exception as exc:
        why = str(exc) if isinstance(exc, SaxoError) else f"Saxo could not be reached ({type(exc).__name__})"
    try:
        return json.loads(file.read_text(encoding="utf-8")), "saved", why
    except (OSError, ValueError):
        return None, "missing", why


# ---------------------------------------------------------------- translating to the dashboard's shapes
def _num(v) -> float:
    try:
        return float(v or 0)
    except (TypeError, ValueError):
        return 0.0


def balances(acc: dict) -> dict:
    """Cash, and what is neither cash nor a paid-up holding (closing costs, result on leveraged positions), in Saxo's currency."""
    b = acc["balance"]
    cash = _num(b.get("CashBalance")) + _num(b.get("TransactionsNotBooked"))
    return {"currency": b.get("Currency") or "EUR", "total": _num(b.get("TotalValue")), "cash": cash,
            "other": _num(b.get("TotalValue")) - cash - _num(b.get("NonMarginPositionsValue"))}


def holdings(acc: dict) -> tuple[list[dict], list[str]]:
    """Paid-up holdings with amounts in Saxo's currency, and the names of positions left out because they are leveraged or short."""
    out, skipped = [], []
    for p in acc["positions"]:
        b, v, d = p.get("NetPositionBase") or {}, p.get("NetPositionView") or {}, p.get("DisplayAndFormat") or {}
        qty = _num(b.get("Amount"))
        if not qty:
            continue
        ticker = d.get("Symbol") or f"saxo-{b.get('Uic')}"
        kind = CASH_ASSETS.get(b.get("AssetType"))
        if not kind or qty < 0:
            skipped.append(d.get("Description") or ticker)
            continue
        value = _num(v.get("MarketValueInBaseCurrency")) or _num(v.get("ExposureInBaseCurrency"))
        price = _num(v.get("CurrentPrice")) or None
        pnl = _num(v.get("ProfitLossOnTradeInBaseCurrency"))
        out.append({"ticker": ticker, "name": d.get("Description") or ticker, "isin": None, "currency": d.get("Currency"), "type": kind,
                    "quantity": qty, "qty_in_pies": 0.0, "avg_price": v.get("AverageOpenPrice"), "current_price": price,
                    "value": value if price else 0.0, "cost": value - pnl if price else 0.0, "pnl": pnl if price else 0.0,
                    "fx_impact": None, "opened": None})
    return out, skipped


def history(acc: dict) -> dict:
    """Saxo transactions as Trading 212 shaped orders, transactions and dividends, so one ledger can hold both."""
    ccy = balances(acc)["currency"]
    out = {"orders": [], "transactions": [], "dividends": []}
    for i, t in enumerate(acc.get("transactions") or []):
        day, kind = str(t.get("Date") or "")[:10], t.get("TransactionType")
        if not day:
            continue
        stamp, trades = f"{day}T12:00:00Z", t.get("Trades") or []
        amount = _num(t.get("BookedAmount") if t.get("BookedAmount") is not None else t.get("IntradayAmount"))
        ins = t.get("Instrument") or next((x["Instrument"] for x in trades if x.get("Instrument")), {})
        ticker, name = ins.get("Symbol") or f"saxo-{ins.get('Uic')}", ins.get("Description") or ins.get("Symbol")
        words = " ".join(str(t.get(k) or "") for k in ("Event", "EventDisplay", "FundingSubType", "TransactionTypeDisplay")).lower()
        if kind == "Trade":
            qty = sum(_num(x.get("TradedQuantity")) for x in trades)
            if not qty:
                continue
            if any(w in words for w in ("sell", "sold")):
                qty = -abs(qty)
            out["orders"].append({
                "order": {"id": f"saxo-{t.get('TradeId')}-{i}", "ticker": ticker, "side": "BUY" if qty > 0 else "SELL", "initiatedFrom": "SAXO",
                          "instrument": {"name": name, "isin": ins.get("ISINCode"), "currency": ins.get("Currency")}},
                "fill": {"quantity": qty, "filledAt": stamp, "price": next((x.get("Price") for x in trades if x.get("Price")), None), "type": "TRADE",
                         "walletImpact": {"currency": ccy, "netValue": abs(amount), "fxRate": None, "taxes": [],
                                          "realisedProfitLoss": t.get("RealizedPnL") if qty < 0 else None}}})
        elif not amount:
            continue
        elif kind == "CorporateAction":
            out["dividends"].append({"ticker": ticker, "instrument": {"name": name}, "amount": amount, "currency": ccy, "paidOn": stamp,
                                     "reference": f"saxo-ca-{i}"})
        else:
            if "interest" in words:
                what = "INTEREST_ON_FREE_CASH"
            elif amount > 0:     # unknown money in counts as a deposit, never as a gain
                what = "DEPOSIT"
            else:
                what = "WITHDRAW" if any(w in words for w in ("withdraw", "transfer", "payout")) else "FEE"
            out["transactions"].append({"type": what, "amount": amount, "currency": ccy, "dateTime": stamp, "reference": f"saxo-{i}"})
    return out


def reconcile(acc: dict, held: list[dict], hist: dict) -> str | None:
    """Do the transactions add up to today's holdings and cash? Returns what is wrong, or None when they do."""
    if acc.get("transactions") is None:
        return "Saxo's transaction history could not be read"
    have: dict[str, float] = {}
    for o in hist["orders"]:
        have[o["order"]["ticker"]] = have.get(o["order"]["ticker"], 0.0) + o["fill"]["quantity"]
    want: dict[str, float] = {}
    for h in held:
        want[h["ticker"]] = want.get(h["ticker"], 0.0) + h["quantity"]
    off = [k for k in sorted(set(have) | set(want)) if abs(have.get(k, 0) - want.get(k, 0)) > 1e-4 * max(1, abs(want.get(k, 0)))]
    if off:
        return "Saxo's transactions don't add up to today's quantity of " + ", ".join(off[:4])
    cash = sum(t["amount"] for t in hist["transactions"]) + sum(d["amount"] for d in hist["dividends"]) \
        - sum((1 if o["order"]["side"] == "BUY" else -1) * o["fill"]["walletImpact"]["netValue"] for o in hist["orders"])
    b = balances(acc)
    if abs(cash - b["cash"]) > max(5.0, 0.001 * abs(b["total"])):
        return f"Saxo's transactions add up to {cash:,.2f} cash, the account shows {b['cash']:,.2f}"
    return None


def merge(t212: list[dict], saxo: list[dict], rule_tickers: dict[str, str] | None = None) -> tuple[list[dict], dict[str, str]]:
    """One row per security. The same listing at both brokers becomes one holding, so weights, risk and rebalancing bands see
    the whole position. A fund held only at Saxo takes the ticker of its rebalancing rule (rule_tickers: symbol to ticker), or the
    rule would keep asking to buy it. Returns the rows and which ticker each Saxo ticker now goes by."""
    keys = ("quantity", "value", "cost", "pnl", "avg_price")
    rows = [{**h, "brokers": {"Trading 212": {k: h.get(k) for k in keys}}} for h in t212]
    taken = {h["ticker"] for h in rows}
    by_symbol = {h["symbol"]: h for h in rows if h.get("symbol")}
    alias = {}
    for s in saxo:
        part = {k: s.get(k) for k in keys}
        h = by_symbol.get(s.get("symbol")) if s.get("symbol") else None
        if h is None:
            rule = (rule_tickers or {}).get(s.get("symbol"))
            h = {**s, "ticker": rule if rule and rule not in taken else s["ticker"], "brokers": {"Saxo": part}}
            taken.add(h["ticker"])
            rows.append(h)
            if h.get("symbol"):
                by_symbol[h["symbol"]] = h
        else:
            q = h["quantity"] + s["quantity"]
            if h.get("avg_price") and s.get("avg_price"):
                h["avg_price"] = (h["avg_price"] * h["quantity"] + s["avg_price"] * s["quantity"]) / q
            h["quantity"] = q
            for k in ("value", "cost", "pnl"):
                h[k] += s[k]
            old = h["brokers"].get("Saxo")
            if old:
                for k in ("quantity", "value", "cost", "pnl"):
                    part[k] += old[k]
                part["avg_price"] = h["avg_price"] if len(h["brokers"]) == 1 else None
            h["brokers"]["Saxo"] = part
        alias[s["ticker"]] = h["ticker"]
    return rows, alias


def check(settings, folder: Path, sign_in: bool = True) -> int:
    """`python -m portfolio_dashboard saxo`: sign in, read the account and say whether it can be used."""
    store = TokenStore(folder, settings.saxo_env, settings.saxo_key, settings.saxo_secret)
    if sign_in and not store.signed_in():
        print("Opening Saxo's sign-in page in your browser...")
        login(store, settings.saxo_redirect)
    acc = SaxoClient(store, settings.saxo_env, settings.saxo_redirect).fetch(settings.lookback_years)
    b, (held, skipped), hist = balances(acc), holdings(acc), history(acc)
    print(f"Connected to Saxo ({settings.saxo_env}): total {b['total']:,.2f} {b['currency']}, cash {b['cash']:,.2f}, {len(held)} holdings")
    for h in held:
        print(f"  {h['ticker']:<16} {h['quantity']:>12,.4f}  {h['value']:>14,.2f} {b['currency']}  {h['name']}" + ("" if h["value"] else "  (no price from Saxo)"))
    if skipped:
        print("Left out (leveraged or short): " + ", ".join(skipped))
    problem = acc["history_error"] or reconcile(acc, held, hist)
    print(f"History: {problem}. Saxo stays out of the performance history." if problem else
          f"History: {len(acc['transactions'])} transactions, and they add up to today's account.")
    if settings.saxo_env == "sim":
        print('This is play money, so it is not added to the dashboard. Set environment = "live" under [saxo] when the live app is ready.')
    else:
        (folder / "saxo_account.json").write_text(json.dumps(acc), encoding="utf-8")
    return 0
