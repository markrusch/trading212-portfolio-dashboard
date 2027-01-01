"""Builds the full portfolio report: positions, real account history, performance, risk,
factor loadings, country risk and activity."""
from __future__ import annotations

import re
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from typing import Callable

import numpy as np
import pandas as pd

from . import countries, factors, fundamentals as FU, history as H, marketdata as md, quant as Q, risk, saxo as SX, spending as SP, strategies as ST
from .config import CACHE_DIR, DATA_DIR, Settings
from .trading212 import Trading212Client

Progress = Callable[[str], None]


def _normalize_position(p: dict, instruments: dict) -> dict:
    ins = p.get("instrument", {})
    ticker = ins.get("ticker") or p.get("ticker")
    meta = instruments.get(ticker, {})
    wi = p.get("walletImpact", {}) or {}
    return {
        "ticker": ticker,
        "name": ins.get("name") or meta.get("name") or ticker,
        "isin": ins.get("isin") or meta.get("isin"),
        "currency": ins.get("currency") or meta.get("currencyCode"),
        "type": meta.get("type"),
        "quantity": float(p.get("quantity") or 0),
        "qty_in_pies": float(p.get("quantityInPies") or 0),
        "avg_price": p.get("averagePricePaid"),
        "current_price": p.get("currentPrice"),
        "value": float(wi.get("currentValue") or 0),
        "cost": float(wi.get("totalCost") or 0),
        "pnl": float(wi.get("unrealizedProfitLoss") or 0),
        "fx_impact": wi.get("fxImpact"),
        "opened": p.get("createdAt"),
    }


def _normalize_account(s: dict) -> dict:
    cash = s.get("cash", {}) or {}
    inv = s.get("investments", {}) or {}
    cash_total = sum(float(cash.get(k) or 0) for k in ("availableToTrade", "inPies", "reservedForOrders"))
    invested = float(inv.get("currentValue") or 0)
    total = float(s.get("totalValue") or 0)
    if not total or (abs(total - invested) < 0.01 and cash_total > 0):
        total = invested + cash_total
    return {"id": s.get("id"), "currency": s.get("currency", "EUR"), "total_value": total,
            "cash": cash_total, "cash_free": float(cash.get("availableToTrade") or 0),
            "cash_in_pies": float(cash.get("inPies") or 0), "cash_reserved": float(cash.get("reservedForOrders") or 0),
            "other": total - invested - cash_total,
            "invested": invested, "cost": float(inv.get("totalCost") or 0),
            "unrealized_pl": float(inv.get("unrealizedProfitLoss") or 0),
            "realized_pl": float(inv.get("realizedProfitLoss") or 0)}


def _value_saxo(rows: list[dict], fx: float, base: str, revalue: bool) -> list[str]:
    """Convert Saxo amounts to the base currency. Positions without a price from Saxo, or from a saved copy, are valued at
    today's market price instead. Returns the tickers that could not be valued."""
    missing = []
    for h in rows:
        for k in ("value", "cost", "pnl"):
            h[k] *= fx
        if h["value"] and not revalue:
            continue
        px, ccy = md._quote(h["symbol"]) if h.get("symbol") else (None, "")
        rate = None
        if px and np.isfinite(px):
            s = md.fx_series({ccy or base}, base, 1)[ccy or base].dropna()
            major, div = md.MINOR_UNITS.get(ccy, (ccy or base, 1))
            rate = float(s.iloc[-1]) if len(s) else (1 / div if major == base else None)
        if rate is None:
            if not h["value"]:
                missing.append(h["ticker"])
            continue
        cost = h["cost"] or h["quantity"] * float(h["avg_price"] or px) * rate   # without a price Saxo gives no cost in base currency
        h.update({"value": h["quantity"] * px * rate, "current_price": px, "cost": cost})
        h["pnl"] = h["value"] - cost
    return missing


def _period_return(r: pd.Series, start: pd.Timestamp) -> float:
    sub = r[r.index > start].dropna()
    return float((1 + sub).prod() - 1) if len(sub) else np.nan


def _sector_label(k: str) -> str:
    return {"realestate": "Real Estate"}.get(k, k.replace("_", " ").title())


def _weekly(df):
    return (1 + df).resample("W-FRI").prod(min_count=1) - 1


def _update_snapshots(path, today: str, account: dict, net_deposits: float | None) -> pd.DataFrame:
    hist = pd.read_csv(path) if path.exists() else pd.DataFrame()
    row = {"date": today, "total_value": account["total_value"], "invested": account["invested"],
           "cash": account["cash"], "cost": account["cost"], "unrealized_pl": account["unrealized_pl"],
           "realized_pl": account["realized_pl"], "net_deposits": net_deposits}
    if not hist.empty:
        hist = hist[hist["date"] != today]
    hist = pd.concat([hist, pd.DataFrame([row])], ignore_index=True).sort_values("date")
    hist.to_csv(path, index=False)
    hist["date"] = pd.to_datetime(hist["date"])
    return hist.set_index("date")


def _band(rule: dict) -> tuple[float, float, float]:
    t = float(rule["target"])
    return t / 100, float(rule.get("low", t - 2)) / 100, float(rule.get("high", t + 2)) / 100


def _rebalance(holdings: list[dict], rules: dict, invested: float, groups: dict | None = None) -> tuple[list[dict], list[dict]]:
    """Band rebalancing: weights are a share of invested holdings, assuming trade proceeds stay invested.

    Rules may name funds you don't hold yet (weight 0). A group ([rebalance_groups.<id>]) is a sleeve of member funds with
    one target; buys for its members are capped by the sleeve's budget: initial_budget_eur until the sleeve holds
    anything, then monthly_budget_eur (split across members by their own targets)."""
    if not invested:
        return [], []
    by_t = {h["ticker"]: h for h in holdings}
    group_out, cap_of, group_of = [], {}, {}
    for gid, g in (groups or {}).items():
        try:
            t, lo, hi = _band(g)
        except (KeyError, TypeError, ValueError):
            continue
        members = [m for m in (g.get("members") or []) if isinstance(m, str)]
        val = sum(by_t[m]["value"] for m in members if m in by_t)
        w = val / invested
        started = val > 0
        budget = g.get("monthly_budget_eur") if started else g.get("initial_budget_eur", g.get("monthly_budget_eur"))
        budget = float(budget) if isinstance(budget, (int, float)) and budget >= 0 else None
        tsum = sum(float((rules.get(m) or {}).get("target", 0) or 0) for m in members)
        for m in members:
            group_of[m] = gid
            share = float((rules.get(m) or {}).get("target", 0) or 0) / tsum if tsum else 1 / max(len(members), 1)
            cap_of[m] = None if budget is None else budget * share
        need = (t - w) * invested
        group_out.append({"id": gid, "name": g.get("name") or gid, "members": members, "weight": w, "value": val,
                          "target": t, "low": lo, "high": hi,
                          "status": "in band" if lo <= w <= hi else ("above band" if w > hi else "below band"),
                          "gap_to_target": need, "phase": "running" if started else "not started",
                          "budget": budget, "initial_budget": g.get("initial_budget_eur"), "monthly_budget": g.get("monthly_budget_eur"),
                          "months_to_target": (need / budget) if budget and need > 0 else 0.0, "note": g.get("note")})
    out = []
    for ticker, rule in rules.items():
        try:
            t, lo, hi = _band(rule)
        except (KeyError, TypeError, ValueError):
            continue
        h = by_t.get(ticker)
        if h is None and not rule.get("symbol"):
            continue  # not held and no market symbol to price it
        if h is not None:
            value, qty, price, ccy = h["value"], h["quantity"], h["current_price"], h["currency"]
            price_eur = value / qty if qty else np.nan
            name, symbol = h["name"], h.get("symbol")
        else:
            value, qty = 0.0, 0.0
            price, ccy = md._quote(rule["symbol"])
            price = float(price) if price else np.nan
            price_eur = price if ccy in ("EUR", "") else np.nan
            name, symbol = rule.get("name") or ticker, rule["symbol"]
        w = value / invested
        status = "in band" if lo <= w <= hi else ("above band" if w > hi else "below band")
        trade = (t - w) * invested  # + buy, - sell
        cap = cap_of.get(ticker)
        capped = bool(cap is not None and trade > cap)
        uncapped = trade
        if capped:
            trade = cap
        out.append({"ticker": ticker, "name": name, "symbol": symbol, "weight": w, "target": t, "low": lo, "high": hi,
                    "status": status, "action": "Sell" if trade < 0 else "Buy", "trade_value": trade,
                    "trade_shares": trade / price_eur if price_eur else np.nan, "price": price,
                    "currency": ccy, "value": value, "quantity": qty, "held": h is not None,
                    "group": group_of.get(ticker), "max_buy": cap, "capped": capped, "uncapped_trade": uncapped,
                    "note": rule.get("note"), "trim_at": hi * invested, "topup_at": lo * invested})
    return out, group_out


def build_report(settings: Settings, demo: bool = False, progress: Progress | None = None) -> dict:
    step = progress or (lambda msg: None)
    data_dir = DATA_DIR / ("demo" if demo else "live")
    data_dir.mkdir(parents=True, exist_ok=True)
    notes: list[str] = []
    now = datetime.now()
    years = settings.lookback_years

    # 1. Account data -------------------------------------------------------------
    step("Fetching account from Trading 212")
    overrides = dict(settings.symbol_overrides)
    orders = None
    exports = SP.load_exports(data_dir / "exports")
    if demo:
        from .demo import demo_account
        d = demo_account()
        summary, raw_pos, instruments = d["summary"], d["positions"], d["instruments"]
        txns, divs, orders, exports = d["transactions"], d["dividends"], d["orders"], d["exports"]
        overrides = d["symbols"]
        notes.append("DEMO MODE: sample portfolio, not your Trading 212 account.")
    else:
        client = Trading212Client(settings.t212_key, settings.t212_secret, settings.t212_env)
        pool = ThreadPoolExecutor(max_workers=5)     # waiting for brokers is most of a refresh, so ask them side by side
        saxo_job = pool.submit(SX.load_account, settings, data_dir) if settings.saxo_on else None
        summary = client.account_summary()
        raw_pos = client.positions()
        instruments, txns, divs = {}, None, None
        step("Updating transaction, dividend and order history")
        jobs = [(name, pool.submit(fn)) for name, fn in (("Instrument metadata", lambda: client.instruments(CACHE_DIR / "t212_instruments.json")),
                         ("Transaction history", lambda: client.transactions(data_dir / "transactions.json")),
                         ("Dividend history", lambda: client.dividends(data_dir / "dividends.json")),
                         ("Order history", lambda: client.orders(data_dir / "orders.json")))]
        pool.shutdown(wait=False)
        for name, job in jobs:
            try:
                val = job.result()
            except Exception as exc:
                notes.append(f"{name} unavailable ({exc}).")
                continue
            if name.startswith("Instrument"):
                instruments = val
            elif name.startswith("Transaction"):
                txns = val
            elif name.startswith("Dividend"):
                divs = val
            else:
                orders = val
        if txns:
            step("Updating card spending details (CSV export, at most every 12 h)")
            try:
                first = min(t["dateTime"] for t in txns)[:10]
                client.sync_exports(data_dir / "exports", datetime.strptime(first, "%Y-%m-%d"))
            except Exception as exc:
                notes.append(f"Card spending export not refreshed ({exc}); using the last saved one.")
            exports = SP.load_exports(data_dir / "exports")

    account = _normalize_account(summary)
    base = account["currency"]
    holdings = [h for h in (_normalize_position(p, instruments) for p in raw_pos) if h["quantity"] > 0]
    t212_qty = {h["ticker"]: h["quantity"] for h in holdings}
    t212_account, t212_txns = dict(account), txns

    # 1b. Saxo, if connected. Its history joins the ledger only when it adds up to today's holdings and cash.
    brokers = [{"name": "Trading 212", "status": "ok", "value": account["total_value"], "cash": account["cash"], "invested": account["invested"]}]
    saxo, saxo_rows, saxo_hist, saxo_status, saxo_gap = None, [], None, None, None
    if settings.saxo_on and not demo:
        step("Fetching account from Saxo")
        saxo, saxo_status, why = saxo_job.result()
        if why:
            when = f"using the positions of {saxo['fetched_at'][:16].replace('T', ' ')} at current prices" if saxo else "Saxo is not included"
            notes.append(f"Saxo: {why}; {when}.")
        if saxo:
            saxo_rows, skipped = SX.holdings(saxo)
            if skipped:
                notes.append("Saxo positions left out of the holdings because they are leveraged or short: " + ", ".join(skipped) + ".")
            hist = SX.history(saxo)
            saxo_gap = SX.reconcile(saxo, saxo_rows, hist)
            if saxo_gap:
                notes.append(f"Saxo is in the account value and holdings, but not in the performance history: {saxo_gap}.")
            else:
                saxo_hist = hist
                isins = {o["order"]["ticker"]: o["order"]["instrument"]["isin"] for o in hist["orders"]}
                for h in saxo_rows:
                    h["isin"] = isins.get(h["ticker"])
                txns, divs, orders = ((a or []) + b for a, b in ((txns, hist["transactions"]), (divs, hist["dividends"]), (orders, hist["orders"])))
    fills = H.fills_frame(orders or [])

    # 2. Map tickers to Yahoo symbols (current holdings + everything ever traded) ----
    step("Matching instruments to market data")
    to_resolve = holdings + saxo_rows
    if not fills.empty:
        held = {h["ticker"] for h in to_resolve}
        for t, r in fills.groupby("ticker").last().iterrows():
            if t not in held:
                to_resolve.append({"ticker": t, "isin": r["isin"], "currency": r["currency"], "current_price": None})
    symmap = md.resolve_symbols(to_resolve, data_dir / "symbol_map.json", overrides)
    for h in holdings + saxo_rows:
        m = symmap.get(h["ticker"], {})
        h["symbol"], h["symbol_verified"] = m.get("symbol"), m.get("verified", False)
    alias = {}
    if saxo:
        b = SX.balances(saxo)
        rate = 1.0 if b["currency"] == base else float(md.fx_series({b["currency"]}, base, 1)[b["currency"]].dropna().iloc[-1])
        no_price = _value_saxo(saxo_rows, rate, base, revalue=saxo_status == "saved")
        if no_price:
            notes.append("No price for these Saxo holdings, so they count as zero: " + ", ".join(no_price) + ".")
        held_value, cash = sum(h["value"] for h in saxo_rows), b["cash"] * rate
        saxo_total = cash + b["other"] * rate + held_value
        if saxo_status == "ok" and b["total"] and abs(saxo_total / (b["total"] * rate) - 1) > 0.01:
            notes.append(f"Saxo reports €{b['total'] * rate:,.0f}, the dashboard values it at €{saxo_total:,.0f}. Check the prices of your Saxo holdings.")
        pnl = sum(h["pnl"] for h in saxo_rows)
        for k, v in (("total_value", saxo_total), ("cash", cash), ("cash_free", cash), ("other", b["other"] * rate), ("invested", held_value),
                     ("cost", sum(h["cost"] for h in saxo_rows)), ("unrealized_pl", pnl)):
            account[k] += v
        brokers.append({"name": "Saxo", "status": saxo_status, "value": saxo_total, "cash": cash, "invested": held_value, "as_of": saxo["fetched_at"], "in_history": saxo_hist is not None})
        # The same listing at both brokers is one holding; Saxo's trades then go by the shared ticker too
        rule_tickers = {r["symbol"]: t for t, r in settings.rebalance.items() if isinstance(r, dict) and r.get("symbol")}
        holdings, alias = SX.merge(holdings, saxo_rows, rule_tickers)
        for old, new in alias.items():
            symmap.setdefault(new, symmap.get(old, {}))
        if saxo_hist and not fills.empty:
            by_symbol = {}
            for t in list(t212_qty) + sorted(set(fills.loc[fills["source"] != "SAXO", "ticker"])):
                if symmap.get(t, {}).get("symbol"):
                    by_symbol.setdefault(symmap[t]["symbol"], t)
            for s, t in rule_tickers.items():
                by_symbol.setdefault(s, t)
            is_saxo = fills["source"] == "SAXO"
            for t in set(fills.loc[is_saxo, "ticker"]) - set(alias):   # sold since: join the other broker's ticker if there is one
                alias[t] = by_symbol.get(symmap.get(t, {}).get("symbol"), t)
                symmap.setdefault(alias[t], symmap.get(t, {}))
            fills.loc[is_saxo, "ticker"] = fills.loc[is_saxo, "ticker"].map(lambda t: alias.get(t, t))
    elif settings.saxo_on and not demo:
        brokers.append({"name": "Saxo", "status": "missing", "value": None, "cash": None, "invested": None, "as_of": None, "in_history": False})
    invested_total = sum(h["value"] for h in holdings) or account["invested"]
    for h in holdings:
        h["weight"] = h["value"] / invested_total if invested_total else 0.0
        h["weight_total"] = h["value"] / account["total_value"] if account["total_value"] else 0.0
        h["pnl_pct"] = h["pnl"] / h["cost"] if h["cost"] else np.nan
    unmatched = [h["ticker"] for h in holdings if not h["symbol"]]
    unverified = [f"{h['ticker']}→{h['symbol']}" for h in holdings if h["symbol"] and not h["symbol_verified"]]
    if unmatched:
        notes.append("No market data match for: " + ", ".join(unmatched) +
                     ". Add them under [symbols] in config.toml. They are excluded from risk statistics.")
    if unverified:
        notes.append("Symbol matches not price-verified (check, override in config.toml if wrong): " + ", ".join(unverified))

    # 3. Prices in account currency ---------------------------------------------------
    step("Downloading prices and FX")
    benchmarks = dict(settings.benchmarks)
    bench_name = settings.benchmark_name if settings.benchmark_name in benchmarks else next(iter(benchmarks))
    bench = benchmarks[bench_name]
    syms = sorted({h["symbol"] for h in holdings if h["symbol"]})
    all_syms = sorted({m["symbol"] for m in symmap.values() if m.get("symbol")} | set(benchmarks.values()))
    candidates = {n: c for n, c in settings.candidates.items() if c.get("symbol")}
    cand_syms = sorted({c["symbol"] for c in candidates.values()} - set(syms) - set(benchmarks.values()))
    adj = md.download_prices(syms + list(benchmarks.values()) + cand_syms, years + 1, adjusted=True)
    raw = md.download_prices(all_syms, years + 1, adjusted=False)
    cleaned = sorted(set(adj.attrs.get("cleaned", [])) | set(raw.attrs.get("cleaned", [])))
    if cleaned:
        notes.append("Removed one-day price spikes that reverted the next day (bad data points): " + ", ".join(cleaned) + ".")
    sym_ccy = {s: m["currency"] for m in symmap.values() if (s := m.get("symbol"))}
    for s in set(adj.columns) | set(raw.columns):
        if not sym_ccy.get(s):
            sym_ccy[s] = md._quote(s)[1] or base
    px = md.to_base_currency(adj, sym_ccy, base, years + 1)
    px_raw = md.to_base_currency(raw, sym_ccy, base, years + 1)
    rets = px.pct_change(fill_method=None)
    start = rets.index.max() - pd.DateOffset(years=years)
    rets = rets[rets.index > start]
    bench_rets = pd.DataFrame({n: rets[s].fillna(0.0) for n, s in benchmarks.items() if s in rets})
    b = bench_rets[bench_name]
    idx_last = rets.index.max()

    # Latest session change: current value vs previous close (split-adjusted close, no dividend adjustment)
    for h in holdings:
        h["day_pl"], h["day_ret"] = np.nan, np.nan
        if h["symbol"] in px_raw.columns:
            col = px_raw[h["symbol"]].dropna()
            if len(col) >= 2 and h["quantity"]:
                prev_val = h["quantity"] * col.iloc[-2]
                h["day_pl"] = h["value"] - prev_val
                h["day_ret"] = h["value"] / prev_val - 1 if prev_val else np.nan
    day_pl = float(np.nansum([h["day_pl"] for h in holdings]))
    day_base = account["total_value"] - day_pl

    # 4. Current-holdings return series ------------------------------------------------
    step("Computing risk statistics")
    covered = [h for h in holdings if h["symbol"] in rets.columns]
    w = pd.Series({h["symbol"]: h["value"] for h in covered}).groupby(level=0).sum()
    coverage = float(w.sum() / invested_total) if invested_total else 0.0
    w = w / w.sum() if w.sum() else w
    R = rets[w.index]
    proxied = float((R.isna().mul(w, axis=1).sum(axis=1)).mean()) if len(R) else 0.0
    R_filled = R.apply(lambda c: c.fillna(b))
    port = (R_filled * w).sum(axis=1)
    cand_syms = [c for c in cand_syms if c in rets.columns and rets[c].notna().sum() > 60]
    cand_rets = rets[cand_syms]
    if proxied > 0.01:
        notes.append(f"Some holdings have less than {years}Y of history; on average {proxied:.0%} of the portfolio "
                     f"was proxied with {bench_name} returns before their listing.")

    last1y = port.index > idx_last - pd.DateOffset(years=1)
    stats = {"1Y": risk.metrics(port[last1y], b[last1y], settings.risk_free_rate),
             f"{years}Y": risk.metrics(port, b, settings.risk_free_rate)}
    Rw = _weekly(R_filled).dropna(how="all")
    cand_weekly = _weekly(cand_rets.apply(lambda c: c.fillna(b))).reindex(Rw.index)
    bench_weekly = _weekly(bench_rets).reindex(Rw.index)
    garch = None
    try:
        garch = Q.garch11(port)
    except Exception as exc:
        notes.append(f"GARCH volatility model failed: {exc}")
    rc = risk.risk_contributions(Rw, w, periods=52) if len(w) else pd.DataFrame()
    corr = _weekly(R).corr(min_periods=26) if len(w) > 1 else pd.DataFrame()
    conc = risk.concentration(pd.Series({h["ticker"]: h["value"] for h in holdings}))

    periods = {"1W": idx_last - pd.Timedelta(days=7), "1M": idx_last - pd.DateOffset(months=1),
               "MTD": pd.Timestamp(idx_last.year, idx_last.month, 1) - pd.Timedelta(days=1),
               "YTD": pd.Timestamp(idx_last.year - 1, 12, 31), "1Y": idx_last - pd.DateOffset(years=1),
               f"{years}Y": port.index.min() - pd.Timedelta(days=1)}
    perf = {k: {"portfolio": _period_return(port, v), "benchmark": _period_return(b, v)} for k, v in periods.items()}

    # Per-holding analytics
    bw = _weekly(b)
    rc_by_sym = rc["pct_of_risk"].to_dict() if len(rc) else {}
    for h in holdings:
        s = h["symbol"]
        h["risk_share"] = rc_by_sym.get(s, np.nan)
        h.update({"ret_1m": np.nan, "ret_ytd": np.nan, "ret_1y": np.nan, "vol_1y": np.nan, "beta": np.nan,
                  "max_dd_1y": np.nan})
        if s in rets.columns:
            r = rets[s]
            h["ret_1m"], h["ret_ytd"], h["ret_1y"] = (_period_return(r, periods["1M"]), _period_return(r, periods["YTD"]),
                                                      _period_return(r, periods["1Y"]))
            r1 = r[last1y].dropna()
            h["vol_1y"] = float(r1.std() * np.sqrt(252)) if len(r1) > 20 else np.nan
            h["max_dd_1y"] = float(risk.drawdown(r1).min()) if len(r1) > 20 else np.nan
            aw = _weekly(r.dropna())
            j = pd.concat([aw, bw], axis=1, join="inner").dropna()
            h["beta"] = float(j.iloc[:, 0].cov(j.iloc[:, 1]) / j.iloc[:, 1].var()) if len(j) > 26 else np.nan

    # 5. Fama-French factor loadings ------------------------------------------------------
    step("Running Fama-French regressions")
    factor_res = None
    quant_fac = {}
    try:
        fac = factors.load_factors(settings.factor_region, CACHE_DIR)
        if base == "USD":
            fx_ret = pd.Series(0.0, index=port.index)
        else:
            fxp = md.download_prices([f"{base}USD=X"], years + 1).iloc[:, 0]
            fx_ret = fxp.reindex(port.index).ffill().pct_change(fill_method=None).fillna(0.0)
        port_usd = (1 + port) * (1 + fx_ret) - 1
        assets_usd = (1 + R).mul(1 + fx_ret, axis=0) - 1
        bench_syms = [s for s in dict.fromkeys(benchmarks.values()) if s in rets.columns]
        extra_usd = (1 + rets[bench_syms + cand_syms]).mul(1 + fx_ret, axis=0) - 1
        factor_res = factors.analyse(port_usd, assets_usd, fac, extra_usd=extra_usd)
        quant_fac = {"premia": Q.premia(fac), "episodes": Q.episodes(fac), "weekly": Q.weekly_factors(fac, Rw.index, fx_ret)}
    except Exception as exc:
        notes.append(f"Factor analysis failed: {exc}")

    step("Testing investment strategies on long-run data")
    strategy_lab = None
    try:
        # Only funds built to carry a factor. Broad indices, gold and bonds can show factor loadings by accident in three
        # years of data, and momentum funds are left out by design.
        built_for = re.compile(r"value|quality|small|profitab|dividend|multi-?factor", re.I)
        funds = {h["symbol"]: h["name"] for h in holdings if h["symbol"] and h["type"] == "ETF" and built_for.search(h["name"])}
        funds |= {c["symbol"]: n for n, c in candidates.items() if c.get("group") == "Factor" and c["symbol"] not in funds}
        funds = {s: n for s, n in funds.items() if "momentum" not in n.lower()}
        strategy_lab = ST.build(CACHE_DIR, settings.factor_region, factor_res, funds, b)
    except Exception as exc:
        notes.append(f"Strategy lab failed: {exc}")

    # 6. Countries, sectors, currencies ------------------------------------------------------
    step("Country look-through and country risk")
    info = md.security_info(syms, data_dir / "security_info.json")
    country_exp: dict[str, float] = {}
    sector_exp: dict[str, float] = {}
    listing_ccy: dict[str, float] = {}
    for h in holdings:
        si = info.get(h["symbol"], {}) if h["symbol"] else {}
        if not h["type"]:
            h["type"] = "ETF" if si.get("quoteType") == "ETF" else ("STOCK" if si.get("quoteType") == "EQUITY" else None)
        h["country"] = si.get("country")
        h["sector"] = si.get("sector") or ("Diversified (ETF)" if h["type"] == "ETF" else "Unknown")
        exp, method = countries.exposure_for(h, settings.etf_lookthrough)
        h["countries"] = exp
        h["country_method"] = method
        h["country_label"] = h["country"] if method == "domicile" else (
            max(exp, key=exp.get) + " +" if len(exp) > 1 else next(iter(exp)))
        for c, v in exp.items():
            country_exp[c] = country_exp.get(c, 0.0) + v * h["weight"]
        sw = si.get("sector_weights")
        h["sectors"] = {}
        if h["type"] == "ETF" and sw:
            tot = sum(sw.values())
            h["sectors"] = {_sector_label(k): v / tot for k, v in sw.items()}
        else:
            h["sectors"] = {h["sector"]: 1.0}
        for k, v in h["sectors"].items():
            sector_exp[k] = sector_exp.get(k, 0.0) + v * h["weight"]
        lc = md.MINOR_UNITS.get(h["currency"], (h["currency"],))[0] if h["currency"] else "?"
        listing_ccy[lc] = listing_ccy.get(lc, 0.0) + h["weight"]
        h["top_sector"] = max(h["sectors"], key=h["sectors"].get) if h["sectors"] else h["sector"]
    if any(h["country_method"].startswith("index template") for h in holdings):
        notes.append("ETF country exposure uses approximate index weights (look-through templates); "
                     "override per ETF under [etf_lookthrough] in config.toml.")

    country_df, crp_meta = pd.DataFrame(), {}
    try:
        crp, crp_meta = countries.load_country_risk(CACHE_DIR)
        country_df = countries.country_table(pd.Series(country_exp, dtype=float), crp)
    except Exception as exc:
        notes.append(f"Country risk data unavailable: {exc}")
        country_df = pd.Series(country_exp, name="weight", dtype=float).sort_values(ascending=False).to_frame()
        country_df["currency"] = [countries.currency_of(c) for c in country_df.index]
    econ_ccy = country_df.groupby("currency")["weight"].sum().sort_values(ascending=False) if len(country_df) else pd.Series(dtype=float)
    country_summary = {}
    if "crp" in country_df and country_df["crp"].notna().any():
        known = country_df.dropna(subset=["crp"])
        kw = known["weight"].sum()
        country_summary = {
            "weighted_crp": float((known["weight"] * known["crp"]).sum() / kw),
            "weighted_erp": float((known["weight"] * known["total_erp"]).sum() / kw),
            "em_weight": float(country_df.loc[country_df["crp"] > 0.02, "weight"].sum()),
            "below_inv_grade": float(country_df.loc[country_df["rating"].astype(str).str.match(r"^(Ba|B|Caa|Ca|C)\d?$"), "weight"].sum()),
            "home_bias": float(country_df.loc[[c for c in country_df.index if countries.currency_of(c) == base], "weight"].sum()),
        }

    # 6b. Fundamentals: funds, candidates and the largest look-through stocks -----------------------
    step("Fundamentals and look-through holdings")
    fund_data: dict = {"funds": {}, "stocks": {}}
    try:
        uni_syms = syms + [x for x in dict.fromkeys(benchmarks.values()) if x not in syms] + [c for c in cand_syms if c not in syms]
        funds = FU.load(uni_syms, data_dir / "fundamentals.json")
        cur_w = {h["symbol"]: h["weight"] for h in holdings if h["symbol"]}
        # every fund's top-10 holdings (look-through quality for the trade framework), largest exposures first
        top = FU.lookthrough(funds, cur_w, top_n=30) + FU.lookthrough(funds, {benchmarks[bench_name]: 1.0}, top_n=10)
        all_top = [h["sym"] for f in funds.values() for h in (f.get("top") or []) if h.get("sym")]
        stock_syms = [x for x in dict.fromkeys([t for t, _ in top] + all_top) if x not in funds]
        fund_data = {"funds": funds, "stocks": FU.load(stock_syms, CACHE_DIR / "stock_fundamentals.json")}
    except Exception as exc:
        notes.append(f"Fundamentals unavailable: {exc}")

    # 7. Stress tests ----------------------------------------------------------------------------
    inv = account["invested"] or invested_total
    s1 = stats["1Y"] or {}
    stress = []
    if np.isfinite(s1.get("beta", np.nan)):
        for shock in (-0.10, -0.20, -0.30):
            stress.append((f"{bench_name} {shock:+.0%} (beta {s1['beta']:.2f})", s1["beta"] * shock * inv))
    for days, label in ((1, "day"), (5, "week"), (21, "month")):
        worst, when = risk.worst_windows(port, days)
        if when is not None:
            stress.append((f"Worst {label} in last {years}Y (ended {when:%d %b %Y}) replayed", worst * inv))
    if base != "USD" and "USD" in econ_ccy:
        stress.append((f"USD -10% vs {base} (look-through USD exposure {econ_ccy['USD']:.0%})", -0.10 * econ_ccy["USD"] * inv))
    if len(country_df):
        top = country_df.index[0]
        stress.append((f"{top} equities -20% (exposure {country_df.iloc[0]['weight']:.0%})", -0.20 * country_df.iloc[0]["weight"] * inv))
    if factor_res and factor_res["portfolio"].get("FF5 + Momentum"):
        ld = factor_res["portfolio"]["FF5 + Momentum"]["loadings"]
        stress.append((f"Momentum crash: MOM factor -15% (loading {ld['MOM']:+.2f})", ld["MOM"] * -0.15 * inv))
        stress.append((f"Value rotation: HML factor +10% (loading {ld['HML']:+.2f})", ld["HML"] * 0.10 * inv))

    # 8. Real account history, cash flows, income ------------------------------------------------
    step("Reconstructing account history")
    fx_all = md.fx_series({c for c in {t.get("currency") for t in (txns or []) + (divs or [])} if c and c != base}, base, years + 1) \
        if txns else {}
    events = H.cash_events(txns or [], divs or [], fills, base, fx_all)
    account_hist, xirr_val, twr = None, None, None
    if txns or not fills.empty:
        try:
            joined = saxo_hist is not None
            qty_now = {h["ticker"]: h["quantity"] for h in holdings} if joined or not saxo else t212_qty
            pending = max(float(t212_account.get("other") or 0.0), 0.0)   # card payments approved, not yet booked
            account_hist = H.reconstruct(fills, events, qty_now, account["cash"] if joined else t212_account["cash"], px_raw,
                                         {t: m.get("symbol") for t, m in symmap.items()}, cash_pending=pending)
            if account_hist is not None:
                res = account_hist.attrs.get("cash_residual", 0.0)
                if pending > 1:
                    notes.append(f"Card payments approved but not yet booked: €{pending:,.0f}. Trading 212 still counts them in the "
                                 f"account value, so the history does too until they are booked.")
                if account_hist.attrs.get("forward_ledger") and abs(res) > 50:
                    notes.append(f"€{abs(res):,.0f} of today's cash could not be matched to individual transactions (GBP balance, "
                                 f"currency rounding or a timing difference between Trading 212's feeds); booked as money "
                                 f"{'in' if res > 0 else 'out'} today, not as a gain or loss.")
                elif not account_hist.attrs.get("forward_ledger"):
                    notes.append("Transaction history looks incomplete, so cash was rebuilt backwards from today's balance; "
                                 "early balances may be off by the missing amount.")
            if account_hist is not None:
                xirr_val = H.xirr(account_hist["flow"], account_hist["value"].iloc[-1], account_hist.index[-1])
                twr = float((1 + account_hist["ret"].fillna(0)).prod() - 1)
        except Exception as exc:
            notes.append(f"Account history reconstruction failed: {exc}")
    monthly = H.monthly_activity(events)
    spend = {}
    if t212_txns:
        try:
            dv_month = (events[events["kind"] == "DIVIDEND"].assign(m=lambda e: e["date"].dt.to_period("M").astype(str))
                        .groupby("m")["amount"].sum()) if not events.empty else None
            spend = SP.build(t212_txns, exports, dv_month, base, fx_all, settings.spending_overrides)
        except Exception as exc:
            notes.append(f"Spending analysis failed: {exc}")
    positions_log = H.closed_and_realised(fills, {h["ticker"]: h["quantity"] for h in holdings})

    net_deposits = None
    if not events.empty:
        net_deposits = float(events.loc[events["kind"].isin(H.EXTERNAL), "amount"].sum())
        if saxo and saxo_hist is None:   # no usable history: what is there now, less its open result, must have been put in
            net_deposits += saxo_total - pnl
    cutoff = pd.Timestamp(now.date()) - pd.DateOffset(years=1)
    recent = events[events["date"] > cutoff] if not events.empty else events
    income_12m = {
        "dividends": float(recent.loc[recent["kind"] == "DIVIDEND", "amount"].sum()) if len(recent) else 0.0,
        "interest": float(recent.loc[recent["kind"].isin(H.INCOME), "amount"].sum()) if len(recent) else 0.0,
        "fees": float(recent.loc[recent["kind"] == "FEE", "amount"].sum()) if len(recent) else 0.0,
    }
    div_recent = sorted(divs or [], key=lambda d: d.get("paidOn") or "", reverse=True)[:25]

    snapshots = _update_snapshots(data_dir / "history.csv", now.strftime("%Y-%m-%d"), account, net_deposits)
    prev_snapshot = snapshots.iloc[-2] if len(snapshots) > 1 else None

    holdings.sort(key=lambda h: h["value"], reverse=True)
    rebalance, rebalance_groups = _rebalance(holdings, settings.rebalance, invested_total, settings.rebalance_groups)
    for rb in rebalance:
        if rb["status"] != "in band":
            shares = f" (≈{abs(rb['trade_shares']):,.1f} shares)" if np.isfinite(rb["trade_shares"]) else ""
            notes.insert(0, f"Rebalance: {rb['name']} is {rb['weight']:.1%} (band {rb['low']:.1%}–{rb['high']:.1%}). "
                            f"{rb['action']} €{abs(rb['trade_value']):,.0f}{shares} "
                            + (f"this month (your sleeve budget; €{rb['uncapped_trade']:,.0f} short of target)." if rb["capped"]
                               else f"to get back to {rb['target']:.1%}."))
    step("Finishing")
    return {
        "generated": now, "demo": demo, "base": base, "account": account, "holdings": holdings, "brokers": brokers,
        "day_pl": day_pl, "day_ret": day_pl / day_base if day_base else np.nan,
        "net_deposits": net_deposits, "dividends_12m": income_12m["dividends"], "income_12m": income_12m,
        "dividends_recent": div_recent,
        "perf": perf, "stats": stats, "concentration": conc, "coverage": coverage,
        "risk_contrib": rc, "correlation": corr, "port_returns": port, "bench_returns": b,
        "bench_returns_all": bench_rets, "bench_name": bench_name,
        "asset_returns": R, "asset_weights": w, "asset_returns_weekly": Rw,
        "cand_returns": cand_rets, "cand_weekly": cand_weekly, "bench_weekly": bench_weekly,
        "candidates": [{"name": n, "symbol": c["symbol"], "group": c.get("group", "Other")}
                       for n, c in candidates.items() if c["symbol"] in cand_syms],
        "garch": garch, "quant_factors": quant_fac, "strategies": strategy_lab, "fundamentals": fund_data,
        "prices_raw": raw, "sym_ccy": sym_ccy,
        "rolling_vol": risk.rolling_vol(port), "rolling_vol_bench": risk.rolling_vol(b),
        "drawdown": risk.drawdown(port), "factors": factor_res,
        "country": country_df, "country_summary": country_summary, "country_meta": crp_meta,
        "sector": pd.Series(sector_exp, dtype=float).sort_values(ascending=False),
        "econ_currency": econ_ccy, "listing_currency": pd.Series(listing_ccy, dtype=float).sort_values(ascending=False),
        "stress": stress, "history": snapshots, "prev_snapshot": prev_snapshot,
        "account_history": account_hist, "xirr": xirr_val, "twr": twr,
        "monthly": monthly, "spending": spend, "rebalance": rebalance, "rebalance_groups": rebalance_groups, "fills": fills, "positions_log": positions_log, "events": events,
        "symbol_names": {h["symbol"]: h["name"] for h in holdings if h["symbol"]},
        "symbol_tickers": {h["symbol"]: h["ticker"] for h in holdings if h["symbol"]},
        "settings": settings, "notes": notes, "price_date": idx_last,
    }
