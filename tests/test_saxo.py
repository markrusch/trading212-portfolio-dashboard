"""The Saxo client against a fake Saxo server, and a report that combines both brokers."""
import copy
import json
import threading
import time
import urllib.error
import urllib.request
from datetime import date, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

import numpy as np
import pandas as pd
import pytest

from portfolio_dashboard import config, marketdata as md, report as RP, saxo as SX

D1, D2 = (date.today() - timedelta(days=60)).isoformat(), (date.today() - timedelta(days=50)).isoformat()


def position(symbol, qty, price, pnl, kind="Etf", ccy="EUR"):
    return {"NetPositionBase": {"Amount": qty, "AssetType": kind, "Uic": 1},
            "NetPositionView": {"AverageOpenPrice": 100.0, "CurrentPrice": price, "ExposureInBaseCurrency": qty * price, "ProfitLossOnTradeInBaseCurrency": pnl},
            "DisplayAndFormat": {"Symbol": symbol, "Description": symbol.split(":")[0] + " fund", "Currency": ccy}}


def trade(symbol, qty, amount, event="Buy"):
    return {"Date": D2, "TransactionType": "Trade", "Event": event, "TradeId": "1", "BookedAmount": amount,
            "Instrument": {"Symbol": symbol, "Description": symbol, "ISINCode": "X", "Currency": "EUR"}, "Trades": [{"TradedQuantity": qty, "Price": 100.0}]}


ACCOUNT = {
    "fetched_at": "2026-12-31T10:00:00", "history_error": None,
    "balance": {"Currency": "EUR", "CashBalance": 1900.0, "TransactionsNotBooked": 100.0, "NonMarginPositionsValue": 3300.0, "TotalValue": 5299.0},
    "positions": [position("IWDA:xams", 20, 110.0, 200.0), position("EUNA:xetr", 10, 110.0, 100.0), position("EURUSD", 1000, 1.1, 0, "FxSpot")],
    "transactions": [{"Date": D1, "TransactionType": "CashAmount", "Event": "Deposit", "BookedAmount": 5000.0},
                     trade("IWDA:xams", 20, -2000.0), trade("EUNA:xetr", 10, -1000.0)]}


@pytest.fixture()
def bank(monkeypatch):
    """A fake Saxo: sign-in server and API in one. Refresh tokens work once, as at Saxo."""
    state = {"refresh": "r0", "n": 0, "posts": [], "account": copy.deepcopy(ACCOUNT), "page": 2}

    class H(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def reply(self, code, obj):
            body = json.dumps(obj).encode()
            self.send_response(code)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_POST(self):
            q = {k: v[0] for k, v in parse_qs(self.rfile.read(int(self.headers["Content-Length"])).decode()).items()}
            state["posts"].append((self.path, q))
            good = q.get("code") == "good" or (q["grant_type"] == "refresh_token" and q["refresh_token"] == state["refresh"])
            if not good:
                return self.reply(400, {"error": "invalid_grant"})
            time.sleep(0.05)
            state["n"] += 1
            state["refresh"] = f"r{state['n']}"
            self.reply(201, {"access_token": f"a{state['n']}", "expires_in": 1200, "refresh_token": state["refresh"], "refresh_token_expires_in": 2400})

        def do_GET(self):
            if self.headers.get("Authorization") != f"Bearer a{state['n']}":
                return self.reply(401, {})
            u = urlparse(self.path)
            a = state["account"]
            if u.path.endswith("/balances/me"):
                return self.reply(200, a["balance"])
            if u.path.endswith("/clients/me"):
                return self.reply(200, {"ClientKey": "k"})
            rows = a["positions"] if "netpositions" in u.path else a["transactions"]
            skip = int(parse_qs(u.query).get("$skip", ["0"])[0])
            out = {"Data": rows[skip:skip + state["page"]]}
            if skip + state["page"] < len(rows):
                out["__next"] = f"{u.path}?$skip={skip + state['page']}"
            self.reply(200, out)

    httpd = ThreadingHTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{httpd.server_address[1]}"
    monkeypatch.setitem(SX.HOSTS, "live", (url, url + "/openapi"))
    yield state
    httpd.shutdown()
    httpd.server_close()


def store(tmp_path, access=1000, refresh=2000, token="r0"):
    s = SX.TokenStore(tmp_path, "live", "key", "secret")
    s._save({"access_token": "a0", "expires_in": access, "refresh_token": token, "refresh_token_expires_in": refresh})
    return s


def settings(tmp_path, **kw):
    base = dict(t212_key="k", t212_secret="s", t212_env="live", recipients=[], sender="", smtp_host="", smtp_port=0, smtp_password=None, attach_dashboard=False,
                benchmark="IWDA.AS", benchmark_name="World", lookback_years=1, risk_free_rate=0.02, factor_region="Developed", benchmarks={"World": "IWDA.AS"},
                saxo_key="key", saxo_secret="secret", saxo_env="live")
    return config.Settings(**{**base, **kw})


# ---------------------------------------------------------------- sign-in and tokens
def _free_port():
    import socket
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def test_sign_in_ignores_a_forged_callback(bank, tmp_path):
    redirect, seen = f"http://localhost:{_free_port()}/callback", []

    def browser(url):
        q = {k: v[0] for k, v in parse_qs(urlparse(url).query).items()}
        assert q["client_id"] == "key" and "secret" not in url

        def visit():
            for s in ("forged", q["state"]):
                try:
                    seen.append(urllib.request.urlopen(f"{redirect.replace('localhost', '127.0.0.1')}?code={'good' if s != 'forged' else 'evil'}&state={s}").status)
                except urllib.error.HTTPError as exc:
                    seen.append(exc.code)
        threading.Thread(target=visit, daemon=True).start()

    s = SX.TokenStore(tmp_path, "live", "key", "secret")
    SX.login(s, redirect, wait=10, open_url=browser)
    assert [q.get("code") for _, q in bank["posts"]] == ["good"]
    assert s.access_token() == "a1"
    assert seen[0] == 400


def test_redirect_must_stay_on_this_computer(tmp_path):
    with pytest.raises(SX.SaxoError):
        SX.login(SX.TokenStore(tmp_path, "live", "k", "s"), "https://example.com/callback")


def test_parallel_renewals_do_not_lose_the_sign_in(bank, tmp_path):
    store(tmp_path, access=0)
    got, errors = [], []

    def work():
        try:
            got.append(SX.TokenStore(tmp_path, "live", "key", "secret").access_token())
        except Exception as exc:
            errors.append(exc)
    ts = [threading.Thread(target=work) for _ in range(6)]
    [t.start() for t in ts]
    [t.join() for t in ts]
    assert not errors and set(got) == {"a1"} and bank["n"] == 1


def test_lapsed_sign_in_asks_for_a_new_one(bank, tmp_path):
    with pytest.raises(SX.SaxoLoginNeeded):
        store(tmp_path, access=0, refresh=0).access_token()


def test_token_never_goes_to_another_host(bank, tmp_path):
    with pytest.raises(SX.SaxoError, match="another host"):
        SX.SaxoClient(store(tmp_path), "live")._get("https://example.com/x")


def test_fetch_reads_every_page_and_only_posts_for_tokens(bank, tmp_path):
    acc = SX.SaxoClient(store(tmp_path), "live").fetch(1)
    assert len(acc["positions"]) == 3 and len(acc["transactions"]) == 3 and bank["posts"] == []


def test_saved_copy_is_used_when_the_sign_in_lapsed(bank, tmp_path):
    store(tmp_path)
    assert SX.load_account(settings(tmp_path), tmp_path)[1] == "ok"
    store(tmp_path, access=0, refresh=0)
    acc, status, why = SX.load_account(settings(tmp_path), tmp_path)
    assert status == "saved" and "lapsed" in why and len(acc["positions"]) == 3


# ---------------------------------------------------------------- translation
def test_only_paid_up_positions_count_as_holdings():
    rows, skipped = SX.holdings(ACCOUNT)
    assert [r["ticker"] for r in rows] == ["IWDA:xams", "EUNA:xetr"] and len(skipped) == 1
    assert rows[0]["value"] == pytest.approx(2200) and rows[0]["cost"] == pytest.approx(2000)


def test_reconcile_accepts_a_complete_history_and_spots_gaps():
    rows, _ = SX.holdings(ACCOUNT)
    assert SX.reconcile(ACCOUNT, rows, SX.history(ACCOUNT)) is None
    for drop, word in ((0, "cash"), (1, "IWDA")):
        bad = {**ACCOUNT, "transactions": [t for i, t in enumerate(ACCOUNT["transactions"]) if i != drop]}
        assert word in SX.reconcile(bad, rows, SX.history(bad))


def test_unknown_money_in_is_never_a_gain():
    h = SX.history({**ACCOUNT, "transactions": [{"Date": D1, "TransactionType": "CashAmount", "Event": "Something new", "BookedAmount": 10.0},
                                                {"Date": D1, "TransactionType": "CashAmount", "Event": "Custody fee", "BookedAmount": -1.0}]})
    assert [t["type"] for t in h["transactions"]] == ["DEPOSIT", "FEE"]


def test_saxo_symbols_map_to_yahoo():
    assert md._candidates("IWDA:xams", None) == ["IWDA.AS"]
    assert md._candidates("BRK/B:xnys", None) == ["BRK-B"]


def test_simulation_is_never_added(tmp_path):
    assert settings(tmp_path).saxo_on and not settings(tmp_path, saxo_env="sim").saxo_on


# ---------------------------------------------------------------- both brokers in one report
YAHOO = {"IWDAa_EQ": "IWDA.AS", "IWDA:xams": "IWDA.AS", "EUNA:xetr": "EUNA.DE"}


@pytest.fixture()
def build(bank, tmp_path, monkeypatch):
    idx = pd.bdate_range(end=pd.Timestamp(date.today()), periods=300)
    px = pd.DataFrame({"IWDA.AS": np.linspace(90, 110, 300), "EUNA.DE": np.linspace(95, 110, 300)}, index=idx)
    monkeypatch.setattr(RP, "DATA_DIR", tmp_path)
    monkeypatch.setattr(RP, "CACHE_DIR", tmp_path)
    monkeypatch.setattr(md, "download_prices", lambda s, y, adjusted=True: px[[c for c in px if c in s]].copy())
    monkeypatch.setattr(md, "_quote", lambda s: (float(px[s].iloc[-1]) if s in px else None, "EUR"))
    monkeypatch.setattr(md, "resolve_symbols", lambda rows, f, o: {r["ticker"]: {"symbol": YAHOO[r["ticker"]], "currency": "EUR", "verified": True} for r in rows})
    monkeypatch.setattr(md, "security_info", lambda s, f: {})
    for mod, name in ((RP.factors, "load_factors"), (RP.ST, "build"), (RP.countries, "load_country_risk"), (RP.FU, "load")):
        monkeypatch.setattr(mod, name, lambda *a, **k: (_ for _ in ()).throw(RuntimeError("offline")))
    ins = {"ticker": "IWDAa_EQ", "name": "World fund", "isin": "X", "currency": "EUR"}

    class T212:
        def __init__(self, *a):
            pass

        def account_summary(self):
            return {"id": 1, "currency": "EUR", "totalValue": 1600.0, "cash": {"availableToTrade": 500.0},
                    "investments": {"currentValue": 1100.0, "totalCost": 1000.0, "unrealizedProfitLoss": 100.0}}

        def positions(self):
            return [{"instrument": ins, "quantity": 10, "averagePricePaid": 100.0, "currentPrice": 110.0,
                     "walletImpact": {"currentValue": 1100.0, "totalCost": 1000.0, "unrealizedProfitLoss": 100.0}}]

        def instruments(self, f):
            return {}

        def transactions(self, f):
            return [{"type": "DEPOSIT", "amount": 1500.0, "currency": "EUR", "dateTime": f"{D1}T10:00:00Z", "reference": "d"}]

        def dividends(self, f):
            return []

        def orders(self, f):
            return [{"order": {"id": 1, "ticker": "IWDAa_EQ", "side": "BUY", "instrument": ins},
                     "fill": {"id": 1, "quantity": 10, "filledAt": f"{D2}T10:00:00Z", "price": 100.0, "type": "TRADE",
                              "walletImpact": {"currency": "EUR", "netValue": 1000.0}}}]

        def sync_exports(self, *a):
            return []
    monkeypatch.setattr(RP, "Trading212Client", T212)
    (tmp_path / "live").mkdir()
    store(tmp_path / "live")
    return lambda **kw: RP.build_report(settings(tmp_path, **{"rebalance": {"IWDAa_EQ": {"target": 50, "low": 45, "high": 55}}, **kw}))


def test_report_combines_both_brokers(build):
    r = build()
    a = r["account"]
    assert a["total_value"] == pytest.approx(1600 + 5299) and a["cash"] == pytest.approx(2500) and a["invested"] == pytest.approx(4400)
    world = next(h for h in r["holdings"] if h["symbol"] == "IWDA.AS")
    assert len(r["holdings"]) == 2 and world["quantity"] == 30 and world["value"] == pytest.approx(3300)
    assert world["brokers"]["Saxo"]["quantity"] == 20
    assert r["rebalance"][0]["weight"] == pytest.approx(0.75)          # the band sees both brokers
    assert r["net_deposits"] == pytest.approx(6500)
    assert r["account_history"]["value"].iloc[-1] == pytest.approx(6900)
    assert r["account_history"]["total_gain"].iloc[-1] == pytest.approx(400)
    assert set(r["fills"]["ticker"]) == {"IWDAa_EQ", "EUNA:xetr"}


def test_history_that_does_not_add_up_stays_out(build, bank):
    bank["account"]["transactions"].pop()
    r = build()
    assert r["account"]["total_value"] == pytest.approx(6899)
    assert r["account_history"]["value"].iloc[-1] == pytest.approx(1600)   # Trading 212 only
    assert r["net_deposits"] == pytest.approx(1500 + 5299 - 300)
    assert any("not in the performance history" in n for n in r["notes"])


def test_missing_prices_are_filled_from_the_market(build, bank):
    for p in bank["account"]["positions"]:
        p["NetPositionView"].update({"CurrentPrice": 0, "ExposureInBaseCurrency": 0, "ProfitLossOnTradeInBaseCurrency": 0})
    r = build()
    assert r["account"]["total_value"] == pytest.approx(6899)
    assert r["account"]["unrealized_pl"] == pytest.approx(400)


def test_lapsed_sign_in_keeps_the_last_positions(build, tmp_path):
    build()
    store(tmp_path / "live", access=0, refresh=0)
    r = build()
    assert r["account"]["total_value"] == pytest.approx(6899)
    assert next(b for b in r["brokers"] if b["name"] == "Saxo")["status"] == "saved"


def test_without_saxo_nothing_changes(build):
    r = build(saxo_env="sim")
    assert r["account"]["total_value"] == pytest.approx(1600) and len(r["brokers"]) == 1
    from portfolio_dashboard.payload import build_payload, payload_json
    payload_json(build_payload(r))


def test_fund_bought_only_at_saxo_counts_for_its_rule(build):
    """Rules carry Trading 212 tickers; without the match the rule would ask to buy the fund again."""
    r = build(rebalance={"EUNAd_EQ": {"target": 25, "low": 20, "high": 30, "symbol": "EUNA.DE"}})
    rule = r["rebalance"][0]
    assert rule["held"] and rule["status"] == "in band" and rule["weight"] == pytest.approx(0.25)
    assert set(r["fills"]["ticker"]) == {"IWDAa_EQ", "EUNAd_EQ"}
    assert r["account_history"]["value"].iloc[-1] == pytest.approx(6900)


def test_each_broker_keeps_its_own_part(build):
    r = build(new_money="Saxo")
    parts = next(h for h in r["holdings"] if h["symbol"] == "IWDA.AS")["brokers"]
    assert (parts["Trading 212"]["pnl"], parts["Saxo"]["pnl"]) == (pytest.approx(100), pytest.approx(200))
    for b in r["brokers"]:
        assert sum(h["brokers"][b["name"]]["value"] for h in r["holdings"] if b["name"] in h["brokers"]) == pytest.approx(b["invested"])
    from portfolio_dashboard.payload import build_payload
    assert build_payload(r)["meta"]["new_money"] == "Saxo"
