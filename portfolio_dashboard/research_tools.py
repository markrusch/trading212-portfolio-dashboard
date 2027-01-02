"""Read-only research tools for the agent. Everything here reads the latest report, the cached market and
fundamental data, or downloads public market data. Nothing places trades or changes the account.

The security analysis mirrors the dashboard's Next-trades framework:
  Quant lens   - alpha against YOUR portfolio, α = (μ_i − rf) − β_i,p (μ_p − rf), under three return models
                 (factor premia without momentum, valuation, CAPM equilibrium). Adding a small position raises the
                 portfolio's Sharpe ratio exactly when α > 0.
  Factor lens  - Fama-French 5 + momentum loadings versus the portfolio's and the target's.
  Fundamental  - earnings / book yield, look-through ROE and margins, costs; versus your book.
Price history is used for RISK (volatility, beta, correlation). Past returns are reported but are not an input.
"""
from __future__ import annotations

import json
import math
import time
from datetime import datetime
from pathlib import Path

import numpy as np
import pandas as pd

from . import factors as FF, fundamentals as FU, marketdata as md
from .config import CACHE_DIR, account_dir, agent_dir, load_settings, report_file

FIT_FACTORS = ["Mkt-RF", "SMB", "HML", "RMW", "CMA"]  # momentum-neutral by design
INFLATION = 0.02


def snapshot_file() -> Path:
    return agent_dir() / "framework_snapshot.json"


def journal_file() -> Path:
    return agent_dir() / "journal.jsonl"


# ---------------------------------------------------------------- report access (cached by file mtime)
_cache: dict = {}


def report() -> dict:
    p = report_file()
    m = (str(p), p.stat().st_mtime)
    if _cache.get("report_mtime") != m:
        _cache.clear()
        _cache["report"] = json.loads(p.read_text(encoding="utf-8"))
        _cache["report_mtime"] = m
    return _cache["report"]


def _num(x, nd=4):
    try:
        f = float(x)
        return None if not math.isfinite(f) else round(f, nd)
    except (TypeError, ValueError):
        return None


def _weekly_frame() -> tuple[pd.DatetimeIndex, pd.Series, dict]:
    """Weekly returns of the current portfolio (today's weights) and of the ACWI reference."""
    if "weekly" in _cache:
        return _cache["weekly"]
    R = report()
    wk = R["weekly"]
    idx = pd.to_datetime(wk["dates"])
    W = R["series"]["weights"]
    tot = sum(W.values()) or 1.0
    port = pd.Series(0.0, index=idx)
    for s, w in W.items():
        a = wk["assets"].get(s)
        if a:
            port = port + pd.Series([x if x is not None else 0.0 for x in a], index=idx) * (w / tot)
    benches = {n: pd.Series([x if x is not None else 0.0 for x in v], index=idx) for n, v in (wk.get("benchmarks") or {}).items()}
    _cache["weekly"] = (idx, port, benches)
    return _cache["weekly"]


def _ref_name(R) -> str:
    b = R["meta"]["benchmarks"]
    return "MSCI ACWI" if "MSCI ACWI" in b else R["meta"]["default_benchmark"]


def _premia(R) -> dict:
    return {k: v["ann"] for k, v in ((R["factors"].get("premia") or {}).get("factors") or {}).items()}


def _fund_metrics(rec: dict | None) -> dict:
    """Valuation as yields (so they can be averaged), quality and cost, for a fund or a stock record."""
    if not rec:
        return {}
    if rec.get("kind") == "stock":
        fpe, tpe = rec.get("forwardPE"), rec.get("trailingPE")
        fpe = fpe if isinstance(fpe, (int, float)) and fpe > 0 else None
        tpe = tpe if isinstance(tpe, (int, float)) and tpe > 0 else None
        pe = fpe if fpe and (not tpe or fpe < 2.5 * tpe) else tpe
        ey = (1 / pe) if pe else None
        if ey and fpe and tpe and fpe < 2.5 * tpe:
            ey = (1 / fpe + 1 / tpe) / 2  # analyst forecasts run optimistic: blend forward with trailing
        pb = rec.get("priceToBook")
        dy = rec.get("dividendYield")
        return {"kind": "stock", "earn_yield": ey, "pe": pe, "book_yield": (1 / pb) if isinstance(pb, (int, float)) and pb > 0 else None,
                "div_yield": dy / 100 if isinstance(dy, (int, float)) else None, "ter": 0.0, "roe": rec.get("returnOnEquity"),
                "op_margin": rec.get("operatingMargins"), "revenue_growth": rec.get("revenueGrowth"),
                "debt_to_equity": (rec.get("debtToEquity") / 100) if isinstance(rec.get("debtToEquity"), (int, float)) else None,
                "ev_ebitda": rec.get("enterpriseToEbitda"), "sector": rec.get("sector"), "industry": rec.get("industry"),
                "country": rec.get("country"), "market_cap": rec.get("marketCap"),
                "analyst_target_upside": (rec["targetMeanPrice"] / rec["currentPrice"] - 1) if rec.get("targetMeanPrice") and rec.get("currentPrice") else None,
                "analyst_recommendation_mean": rec.get("recommendationMean"), "analysts": rec.get("numberOfAnalystOpinions")}
    return {"kind": "fund", "earn_yield": rec.get("earn_yield"), "pe": (1 / rec["earn_yield"]) if rec.get("earn_yield") else None,
            "book_yield": rec.get("book_yield"), "pb": (1 / rec["book_yield"]) if rec.get("book_yield") else None,
            "div_yield": rec.get("div_yield"), "ter": rec.get("ter"), "aum": rec.get("aum"), "turnover": rec.get("turnover"),
            "top_holdings": rec.get("top"), "sectors": rec.get("sectors")}


def _look_through_quality(rec: dict | None, stocks: dict) -> dict:
    if not rec:
        return {}
    if rec.get("kind") == "stock":
        return {"roe": rec.get("returnOnEquity"), "op_margin": rec.get("operatingMargins"), "coverage": 1.0}
    acc = {"roe": [0.0, 0.0], "op_margin": [0.0, 0.0]}
    for h in rec.get("top") or []:
        s = stocks.get(h.get("sym")) or {}
        w = h.get("w") or 0
        for k, f in (("roe", "returnOnEquity"), ("op_margin", "operatingMargins")):
            v = s.get(f)
            if isinstance(v, (int, float)) and w:
                acc[k][0] += w * max(-0.5, min(v, 1.0))
                acc[k][1] += w
    out = {k: (a / c if c >= 0.1 else None) for k, (a, c) in acc.items()}
    out["coverage"] = acc["roe"][1]
    return out


# ---------------------------------------------------------------- portfolio-level expected returns per model
def _holding_inputs() -> dict:
    """μ per holding under each model, plus portfolio fundamentals and loadings (cached per report)."""
    if "holdings_inputs" in _cache:
        return _cache["holdings_inputs"]
    R = report()
    rf = R["meta"]["rf"]
    erp = (R.get("quant") or {}).get("erp", 0.043)
    P = _premia(R)
    idx, port, benches = _weekly_frame()
    ref = benches.get(_ref_name(R))
    funds = (R.get("fundamentals") or {}).get("funds", {})
    stocks = (R.get("fundamentals") or {}).get("stocks", {})
    uni = (R["factors"].get("universe") or {})
    W = R["series"]["weights"]
    tot = sum(W.values()) or 1.0
    wk = R["weekly"]["assets"]
    mus = {"factor": 0.0, "valuation": 0.0, "capm": 0.0}
    agg = {"earn_yield": [0, 0], "book_yield": [0, 0], "ter": [0, 0], "roe": [0, 0], "op_margin": [0, 0]}
    load = {k: 0.0 for k in FF.MODELS["FF5 + Momentum"]}
    for s, w in W.items():
        w = w / tot
        L = (uni.get(s) or {}).get("loadings") or {}
        a = pd.Series([x if x is not None else 0.0 for x in wk.get(s, [])], index=idx[: len(wk.get(s, []))])
        beta_ref = float(a.cov(ref) / ref.var()) if ref is not None and len(a) > 20 else 1.0
        mu_f = rf + L.get("Mkt-RF", beta_ref) * erp + 0.5 * sum(L.get(k, 0) * P.get(k, 0) for k in ("SMB", "HML", "RMW", "CMA"))
        fm = _fund_metrics(funds.get(s))
        ey = fm.get("earn_yield")
        mu_v = (min(max(ey, 0), 0.2) + INFLATION - (fm.get("ter") or 0)) if ey else mu_f
        mu_c = rf + beta_ref * erp
        mus["factor"] += w * mu_f
        mus["valuation"] += w * mu_v
        mus["capm"] += w * mu_c
        q = _look_through_quality(funds.get(s), stocks)
        for k, v in (("earn_yield", ey), ("book_yield", fm.get("book_yield")), ("ter", fm.get("ter")), ("roe", q.get("roe")), ("op_margin", q.get("op_margin"))):
            if isinstance(v, (int, float)):
                agg[k][0] += w * v
                agg[k][1] += w
        for k in load:
            load[k] += w * L.get(k, 0.0)
    fund_agg = {k: (a / c if c > 0.3 else None) for k, (a, c) in agg.items()}
    out = {"mu_p": mus, "fund_agg": fund_agg, "loadings": load, "rf": rf, "erp": erp, "premia": P}
    _cache["holdings_inputs"] = out
    return out


# ---------------------------------------------------------------- tool: portfolio overview
def get_portfolio_overview() -> dict:
    R = report()
    a = R["account"]
    hi = _holding_inputs()
    funds = (R.get("fundamentals") or {}).get("funds", {})
    hold = []
    for h in R["holdings"]:
        fm = _fund_metrics(funds.get(h.get("symbol")))
        hold.append({"name": h["name"], "ticker": h["ticker"], "symbol": h.get("symbol"), "weight_of_invested": _num(h["weight"], 4),
                     "value_eur": _num(h["value"], 0), "pnl_pct": _num(h.get("pnl_pct"), 3), "return_1y": _num(h.get("ret_1y"), 3),
                     "vol_1y": _num(h.get("vol_1y"), 3), "beta_vs_benchmark": _num(h.get("beta"), 2), "share_of_risk": _num(h.get("risk_share"), 3),
                     "country": h.get("country_label"), "top_sector": h.get("top_sector"), "ter": _num(fm.get("ter"), 4),
                     "pe": _num(fm.get("pe"), 1), "pb": _num(fm.get("pb"), 2)})
    return {
        "as_of": R["meta"]["price_date"], "generated": R["meta"]["generated"], "currency": R["meta"]["base"],
        "account": {"total_value": _num(a["total_value"], 0), "invested": _num(a["invested"], 0), "cash": _num(a["cash"], 0),
                    "unrealised_pl": _num(a.get("unrealized_pl"), 0), "net_money_in": _num(a.get("net_deposits"), 0),
                    "time_weighted_return_since_start": _num(a.get("twr"), 4), "money_weighted_return_pa": _num(a.get("xirr"), 4),
                    "dividends_and_interest_12m": a.get("income_12m")},
        "holdings": hold,
        "rebalancing_policy": [{"symbol": r["symbol"], "name": r["name"], "target": r["target"], "band": [r["low"], r["high"]],
                                "weight_now": _num(r["weight"], 4), "status": r["status"], "held": r.get("held", True),
                                "sleeve": r.get("group"), "buy_capped_this_month_at_eur": _num(r.get("max_buy"), 0),
                                "suggested_trade_eur": _num(r.get("trade_value"), 0)} for r in R.get("rebalance") or []],
        "rebalancing_sleeves": [{k: (_num(v, 4) if isinstance(v, float) else v) for k, v in g.items()} for g in R.get("rebalance_groups") or []],
        "portfolio_expected_return_by_model": {k: _num(v, 4) for k, v in hi["mu_p"].items()},
        "portfolio_fundamentals": {k: _num(v, 4) for k, v in hi["fund_agg"].items()},
        "portfolio_factor_loadings": {k: _num(v, 3) for k, v in hi["loadings"].items()},
        "risk_1y": {k: _num(v, 4) for k, v in (R["stats"].get("1Y") or {}).items()} if isinstance(R.get("stats"), dict) else None,
        "notes": R["meta"].get("notes"),
    }


# ---------------------------------------------------------------- tool: framework snapshot (computed in the browser)
def save_snapshot(snap: dict) -> None:
    if isinstance(snap, dict) and snap:
        snap = {**snap, "_received": datetime.now().isoformat(timespec="seconds")}
        snapshot_file().write_text(json.dumps(snap), encoding="utf-8")


def get_framework_snapshot(section: str = "all") -> dict:
    if not snapshot_file().exists():
        return {"error": "No framework snapshot yet. Ask the user to open Quant → Next trades once, then retry."}
    snap = json.loads(snapshot_file().read_text(encoding="utf-8"))
    if section and section != "all":
        return {section: snap.get(section), "_received": snap.get("_received"), "available_sections": list(snap)}
    return snap


# ---------------------------------------------------------------- tool: search securities
def search_securities(query: str, limit: int = 10) -> dict:
    import yfinance as yf
    try:
        quotes = yf.Search(query, max_results=min(max(limit, 1), 20), news_count=0).quotes
    except Exception as exc:  # network or Yahoo hiccup
        return {"error": f"search failed: {exc}"}
    out = [{"symbol": q.get("symbol"), "name": q.get("longname") or q.get("shortname"), "type": q.get("quoteType"),
            "exchange": q.get("exchDisp") or q.get("exchange")} for q in quotes if q.get("symbol")]
    return {"query": query, "results": out,
            "hint": "Prefer EUR listings on Xetra (.DE) or Amsterdam (.AS) for UCITS ETFs; check the name says UCITS."}


# ---------------------------------------------------------------- tool: analyse any security
def analyze_security(symbol: str, position_pct: float = 5.0) -> dict:
    """Combined quant + factor + fundamental evaluation of one Yahoo symbol against the current portfolio."""
    R = report()
    rf = R["meta"]["rf"]
    base = R["meta"]["base"]
    hi = _holding_inputs()
    idx, port, benches = _weekly_frame()
    ref = benches.get(_ref_name(R))
    flags: list[str] = []

    # prices -> weekly EUR returns on the dashboard's weekly calendar
    try:
        px = md.download_prices([symbol], 4, adjusted=True)
    except Exception as exc:
        return {"symbol": symbol, "error": f"price download failed: {exc}"}
    if px.empty or symbol not in px.columns:
        return {"symbol": symbol, "error": "no price data on Yahoo Finance for this symbol; use search_securities to find the right listing"}
    ccy = md._quote(symbol)[1] or base
    pxb = md.to_base_currency(px, {symbol: ccy}, base, 4)[symbol].dropna()
    daily = pxb.pct_change(fill_method=None).dropna()
    weekly = ((1 + daily).resample("W-FRI").prod(min_count=1) - 1).reindex(idx)
    n = int(weekly.notna().sum())
    if n < 52:
        flags.append(f"only {n} weeks of history overlap the portfolio's 3-year window; risk estimates are noisy")
    j = pd.concat([weekly.rename("a"), port.rename("p")], axis=1).dropna()
    if len(j) < 26:
        return {"symbol": symbol, "error": "too little overlapping history to measure risk against your portfolio"}
    va, vp = j["a"].var(), j["p"].var()
    cov_ap = j["a"].cov(j["p"])
    beta_p = cov_ap / vp
    corr_p = j["a"].corr(j["p"])
    vol = math.sqrt(va * 52)
    volp = math.sqrt(vp * 52)
    jr = pd.concat([weekly.rename("a"), ref.rename("r")], axis=1).dropna() if ref is not None else None
    beta_ref = float(jr["a"].cov(jr["r"]) / jr["r"].var()) if jr is not None and len(jr) > 26 else 1.0
    last = daily[daily.index > daily.index.max() - pd.DateOffset(years=1)]
    ret_12m = float((1 + last).prod() - 1) if len(last) > 150 else None
    wealth = (1 + daily[daily.index > daily.index.max() - pd.DateOffset(years=3)]).cumprod()
    mdd = float((wealth / wealth.cummax() - 1).min()) if len(wealth) else None

    # factor loadings (USD returns vs Kenneth French factors)
    loadings, fac_stats = {}, {}
    try:
        settings = load_settings()
        fac = FF.load_factors(settings.factor_region, CACHE_DIR)
        if base != "USD":
            fxp = md.download_prices([f"{base}USD=X"], 4).iloc[:, 0]
            fx = fxp.reindex(daily.index).ffill().pct_change(fill_method=None).fillna(0.0)
            usd = (1 + daily) * (1 + fx) - 1
        else:
            usd = daily
        res = FF.regress(usd.dropna(), fac, "FF5 + Momentum")
        if res:
            loadings = {k: round(v, 3) for k, v in res["loadings"].items()}
            fac_stats = {"t_stats": {k: round(v, 1) for k, v in res["t_stats"].items()}, "r2": round(res["r2"], 2),
                         "alpha_pa": round(res["alpha_ann"], 4), "alpha_t": round(res["alpha_t"], 1)}
    except Exception as exc:
        flags.append(f"factor regression unavailable: {exc}")

    # fundamentals
    stocks = (R.get("fundamentals") or {}).get("stocks", {})
    try:
        rec = FU.load([symbol], account_dir() / "fundamentals.json").get(symbol)
    except Exception as exc:
        rec = None
        flags.append(f"fundamentals unavailable: {exc}")
    fm = _fund_metrics(rec)
    if rec and rec.get("kind") == "fund":
        missing = [h["sym"] for h in rec.get("top") or [] if h.get("sym") and h["sym"] not in stocks]
        if missing:
            try:
                stocks = {**stocks, **FU.load(missing[:10], CACHE_DIR / "stock_fundamentals.json")}
            except Exception:
                pass
    q = _look_through_quality(rec, stocks)

    # expected return under three models and alpha vs YOUR portfolio
    P, erp = hi["premia"], hi["erp"]
    mu = {}
    if loadings:
        mu["factor"] = rf + loadings.get("Mkt-RF", beta_ref) * erp + 0.5 * sum(loadings.get(k, 0) * P.get(k, 0) for k in ("SMB", "HML", "RMW", "CMA"))
    else:
        mu["factor"] = rf + beta_ref * erp
    ey = fm.get("earn_yield")
    if ey:
        mu["valuation"] = min(max(ey, 0), 0.2) + INFLATION - (fm.get("ter") or 0)
    elif "bond" in str((rec or {}).get("name", "")).lower() and fm.get("div_yield"):
        mu["valuation"] = fm["div_yield"] - (fm.get("ter") or 0)
    else:
        mu["valuation"] = mu["factor"]
        flags.append("no valuation data: the valuation model falls back to factor premia")
    mu["capm"] = rf + beta_ref * erp
    alpha = {m: mu[m] - rf - beta_p * (hi["mu_p"][m] - rf) for m in mu}
    votes = sum(1 for v in alpha.values() if v > 0)

    def sharpe_after(x: float, m: str) -> float:
        mu_new = (1 - x) * hi["mu_p"][m] + x * mu[m]
        var_new = (1 - x) ** 2 * vp * 52 + x ** 2 * va * 52 + 2 * x * (1 - x) * cov_ap * 52
        return (mu_new - rf) / math.sqrt(var_new)

    x = max(0.0, min(position_pct, 50.0)) / 100
    sharpe = {m: {"now": round((hi["mu_p"][m] - rf) / volp, 3), f"with_{position_pct:g}pct": round(sharpe_after(x, m), 3)} for m in mu}
    improves = sum(1 for m in mu if sharpe_after(x, m) > (hi["mu_p"][m] - rf) / volp)

    # factor fit: does it move the loadings toward the target portfolio's (momentum excluded)?
    snap = get_framework_snapshot("profile") if snapshot_file().exists() else {}
    target = ((snap.get("profile") or {}).get("target") or {}) if isinstance(snap, dict) else {}
    fit_f = None
    if loadings and target:
        g = {k: (target.get(k) or 0) - hi["loadings"].get(k, 0) for k in FIT_FACTORS if target.get(k) is not None}
        gn = math.sqrt(sum(v * v for v in g.values())) or 1
        fit_f = sum(g[k] * (loadings.get(k, 0) - hi["loadings"].get(k, 0)) for k in g) / gn

    fa = hi["fund_agg"]
    cheaper = ey - fa["earn_yield"] if ey and fa.get("earn_yield") else None
    better_roe = q.get("roe") - fa["roe"] if q.get("roe") is not None and fa.get("roe") else None
    lens_v = None
    if cheaper is not None or better_roe is not None:
        lens_v = ((cheaper or 0) / 0.02 + (better_roe or 0) / 0.10) > 0

    return {
        "symbol": symbol, "name": (rec or {}).get("name") or (rec or {}).get("longName"), "kind": fm.get("kind"), "quote_currency": ccy,
        "history_weeks_overlap": int(len(j)),
        "quant": {"volatility_pa": round(vol, 3), "max_drawdown_3y": _num(mdd, 3), "beta_to_your_portfolio": round(beta_p, 2),
                  "correlation_with_your_portfolio": round(corr_p, 2), "beta_to_world": round(beta_ref, 2),
                  "return_12m_for_reference_only": _num(ret_12m, 3)},
        "expected_return_pa_by_model": {k: round(v, 4) for k, v in mu.items()},
        "your_portfolio_expected_return_by_model": {k: round(v, 4) for k, v in hi["mu_p"].items()},
        "alpha_vs_your_portfolio_by_model": {k: round(v, 4) for k, v in alpha.items()},
        "sharpe_effect": sharpe, "improves_sharpe_under_models": f"{improves}/3",
        "factor_loadings_ff5_mom": loadings, "factor_regression": fac_stats,
        "your_portfolio_loadings": {k: round(v, 3) for k, v in hi["loadings"].items()},
        "target_loadings": target or None, "factor_fit_toward_target": _num(fit_f, 3),
        "fundamentals": {k: v for k, v in fm.items() if k not in ("top_holdings", "sectors")},
        "top_holdings": (fm.get("top_holdings") or [])[:10], "sectors": fm.get("sectors"),
        "look_through_quality": {k: _num(v, 3) for k, v in q.items()},
        "your_portfolio_fundamentals": {k: _num(v, 4) for k, v in fa.items()},
        "lenses": {"quant": bool(votes >= 2 and alpha["capm"] + alpha["factor"] + alpha["valuation"] > 0),
                   "quant_votes": f"{votes}/3 models positive alpha",
                   "factor": bool(fit_f > 0) if fit_f is not None else None,
                   "fundamental": bool(lens_v) if lens_v is not None else None},
        "data_flags": flags,
        "method": "alpha>0 raises your Sharpe for a small position; momentum excluded from expected returns; 12m return is not an input",
    }


# ---------------------------------------------------------------- tool: holding deep dive
def get_holding_detail(identifier: str) -> dict:
    R = report()
    import re
    ident = identifier.strip().upper()
    def keys(x):
        t, s = str(x.get("ticker", "")), str(x.get("symbol", ""))
        return {t.upper(), s.upper(), re.sub(r"[a-z]?_EQ$", "", t).upper(), s.split(".")[0].upper(), str(x.get("isin", "")).upper()}
    h = next((x for x in R["holdings"] if ident in keys(x)), None) or         next((x for x in R["holdings"] if len(ident) >= 3 and ident.lower() in str(x.get("name", "")).lower()), None)
    if not h:
        return {"error": f"'{identifier}' is not a current holding; use analyze_security for other securities",
                "holdings": [x["symbol"] for x in R["holdings"]]}
    funds = (R.get("fundamentals") or {}).get("funds", {})
    stocks = (R.get("fundamentals") or {}).get("stocks", {})
    rec = funds.get(h.get("symbol"))
    top = []
    for t in (rec or {}).get("top") or []:
        s = stocks.get(t.get("sym")) or {}
        top.append({"symbol": t.get("sym"), "name": t.get("name"), "weight_in_fund": _num(t.get("w"), 4),
                    "forward_pe": _num(s.get("forwardPE"), 1), "trailing_pe": _num(s.get("trailingPE"), 1),
                    "roe": _num(s.get("returnOnEquity"), 3), "op_margin": _num(s.get("operatingMargins"), 3),
                    "revenue_growth": _num(s.get("revenueGrowth"), 3), "sector": s.get("sector")})
    trades = [t for t in R["activity"]["trades"] if t["ticker"] == h["ticker"]][:20]
    uni = (R["factors"].get("universe") or {}).get(h.get("symbol")) or {}
    keep = ("name", "ticker", "symbol", "isin", "quantity", "avg_price", "current_price", "currency", "value", "cost", "pnl", "pnl_pct",
            "weight", "day_ret", "ret_1m", "ret_ytd", "ret_1y", "vol_1y", "beta", "max_dd_1y", "risk_share", "country_label",
            "countries", "sectors", "realised", "first_buy")
    return {"holding": {k: h.get(k) for k in keep}, "fundamentals": _fund_metrics(rec) if rec else None,
            "look_through_quality": _look_through_quality(rec, stocks), "top_holdings_with_fundamentals": top,
            "factor_loadings": uni.get("loadings"), "factor_t_stats": uni.get("t_stats"), "factor_r2": uni.get("r2"),
            "rebalancing_policy": next((r for r in R.get("rebalance") or [] if r["symbol"] == h.get("symbol")), None),
            "recent_trades": trades}


# ---------------------------------------------------------------- tool: market, factor and risk context
def get_market_and_risk_context() -> dict:
    R = report()
    q = R.get("quant") or {}
    g = q.get("garch") or {}
    f5 = (R["factors"].get("models") or {}).get("FF5 + Momentum") or {}
    prem = (R["factors"].get("premia") or {})
    eps = []
    hi = _holding_inputs()
    for e in R["factors"].get("episodes") or []:
        tot = e.get("total") or {}
        est = sum(hi["loadings"].get(k, 0) * tot.get(k, 0) for k in hi["loadings"]) + tot.get("RF", 0)
        eps.append({"episode": e["name"], "dates": f'{e["start"]} to {e["end"]}', "market": _num(tot.get("Mkt-RF", 0) + tot.get("RF", 0), 3),
                    "your_portfolio_estimate": _num(est, 3)})
    perf = R.get("perf") or {}
    return {
        "volatility": {"garch_next_day_annualised": _num(g.get("next_day_vol"), 3), "garch_long_run": _num(g.get("long_run_vol"), 3),
                       "half_life_days": _num(g.get("half_life"), 1)},
        "portfolio_factor_regression": {"loadings": f5.get("loadings"), "t_stats": f5.get("t_stats"), "alpha_pa": f5.get("alpha_ann"),
                                        "alpha_t": f5.get("alpha_t"), "r2": f5.get("r2")},
        "long_run_factor_premia": prem,
        "equity_risk_premium_assumption": q.get("erp"), "risk_free_rate": R["meta"]["rf"],
        "crisis_replays_simple_sum": eps,
        "performance": perf,
        "benchmark": R["meta"]["default_benchmark"],
    }


# ---------------------------------------------------------------- research journal (decisions with prices, for self-review)
def log_research_note(title: str, thesis: str, action: str = "watch", symbols: list[str] | None = None,
                      confidence: str = "medium", review_in_days: int = 90, amount_eur: float | None = None) -> dict:
    symbols = [s for s in (symbols or []) if isinstance(s, str) and s][:8]
    prices = {}
    for s in symbols + [report()["meta"]["benchmark_symbols"][report()["meta"]["default_benchmark"]]]:
        p, c = md._quote(s)
        prices[s] = {"price": p, "currency": c}
    entry = {"id": f"n{int(time.time() * 1000)}", "date": datetime.now().strftime("%Y-%m-%d"), "title": title[:200], "thesis": thesis[:4000],
             "action": action, "symbols": symbols, "confidence": confidence, "amount_eur": amount_eur,
             "review_after": (pd.Timestamp.now() + pd.Timedelta(days=int(review_in_days))).strftime("%Y-%m-%d"), "prices_at_log": prices}
    with journal_file().open("a", encoding="utf-8") as f:
        f.write(json.dumps(entry) + "\n")
    return {"logged": entry["id"], "review_after": entry["review_after"]}


def read_journal(limit: int = 50) -> list[dict]:
    if not journal_file().exists():
        return []
    rows = [json.loads(l) for l in journal_file().read_text(encoding="utf-8").splitlines() if l.strip()]
    return rows[-limit:][::-1]


def get_research_journal(evaluate: bool = True, limit: int = 30) -> dict:
    """Past notes and trade ideas; with evaluate=True, how each idea has done since it was logged versus the benchmark."""
    R = report()
    bsym = R["meta"]["benchmark_symbols"][R["meta"]["default_benchmark"]]
    rows = read_journal(limit)
    if evaluate:
        now_px: dict = {}
        for e in rows:
            for s, v in (e.get("prices_at_log") or {}).items():
                if s not in now_px:
                    now_px[s] = md._quote(s)[0]
            b0 = (e.get("prices_at_log") or {}).get(bsym, {}).get("price")
            bench_ret = (now_px.get(bsym) / b0 - 1) if b0 and now_px.get(bsym) else None
            perf = {}
            for s in e.get("symbols") or []:
                p0 = (e.get("prices_at_log") or {}).get(s, {}).get("price")
                if p0 and now_px.get(s):
                    r = now_px[s] / p0 - 1
                    perf[s] = {"return_since_log": round(r, 4), "vs_benchmark": round(r - bench_ret, 4) if bench_ret is not None else None}
            e["performance_since_log"] = perf
            e["benchmark_return_since_log"] = _num(bench_ret, 4)
            e["review_due"] = e.get("review_after", "9999") <= datetime.now().strftime("%Y-%m-%d")
    return {"entries": rows, "note": "returns in each listing's own currency, price only (excl. dividends)"}


# ---------------------------------------------------------------- tool registry (schemas for the API)
TOOLS = [
    {"name": "get_portfolio_overview",
     "description": "The user's account and every holding: weights, values, P/L, 1y risk, country/sector, cost and valuation; the "
                    "rebalancing policy from config.toml; portfolio-level expected return under each model, fundamentals and factor "
                    "loadings. Call this first in any research task.",
     "input_schema": {"type": "object", "properties": {}, "required": [], "additionalProperties": False}},
    {"name": "get_framework_snapshot",
     "description": "Output of the dashboard's three-lens Next-trades framework as the user last saw it: cash buffer and investable "
                    "amount, the proposed trade plan (top-ups, buys, trims, holds with reasons), portfolio vs resampled max-Sharpe "
                    "target profile (factor loadings, valuation, quality, Sharpe, effective bets), the candidate scorecard with lens "
                    "verdicts, the out-of-sample evidence per characteristic, and the momentum check. Sections: all, settings, cash, "
                    "plan, profile, scorecard, evidence, momentum.",
     "input_schema": {"type": "object", "properties": {"section": {"type": "string", "enum": ["all", "settings", "cash", "plan", "profile", "scorecard", "evidence", "momentum"]}},
                      "required": ["section"], "additionalProperties": False}},
    {"name": "analyze_security",
     "description": "Full quant + factor + fundamental evaluation of ANY Yahoo Finance symbol against the user's current portfolio: "
                    "volatility, beta and correlation to the portfolio, Fama-French loadings, expected return under three models, "
                    "alpha versus the portfolio (positive = adding it raises the Sharpe ratio), Sharpe before/after a position of "
                    "position_pct %, valuation/quality/cost versus the book, look-through top holdings, and a verdict per lens. "
                    "Use EUR listings (e.g. IS3Q.DE) for ETFs where possible. Takes ~5-10 s.",
     "input_schema": {"type": "object", "properties": {"symbol": {"type": "string", "description": "Yahoo symbol, e.g. IS3Q.DE, NVDA, ASML.AS"},
                                                       "position_pct": {"type": "number", "description": "Hypothetical position size in % of invested money (default 5)"}},
                      "required": ["symbol", "position_pct"], "additionalProperties": False}},
    {"name": "search_securities",
     "description": "Find Yahoo Finance symbols by name, theme, index or ISIN (e.g. 'MSCI World Quality UCITS', 'IE00BP3QZ601'). Returns symbol, name, type, exchange.",
     "input_schema": {"type": "object", "properties": {"query": {"type": "string"}, "limit": {"type": "integer"}},
                      "required": ["query", "limit"], "additionalProperties": False}},
    {"name": "get_holding_detail",
     "description": "Deep dive on one current holding (ticker, Yahoo symbol or part of the name): position, P/L, returns, risk, "
                    "fundamentals, look-through top-10 holdings with their ROE/margins/valuation, factor loadings, rebalancing policy and recent trades.",
     "input_schema": {"type": "object", "properties": {"identifier": {"type": "string"}}, "required": ["identifier"], "additionalProperties": False}},
    {"name": "get_market_and_risk_context",
     "description": "Current volatility regime (GARCH), the portfolio's Fama-French regression and alpha significance, long-run factor "
                    "premia, ERP and risk-free assumptions, crisis replays and period performance versus the benchmark.",
     "input_schema": {"type": "object", "properties": {}, "required": [], "additionalProperties": False}},
    {"name": "get_research_journal",
     "description": "Past research notes and trade ideas from earlier sessions; with evaluate=true, each idea's price return since it "
                    "was logged versus the benchmark, and whether its review date has passed. Use it to learn from your own track record.",
     "input_schema": {"type": "object", "properties": {"evaluate": {"type": "boolean"}, "limit": {"type": "integer"}},
                      "required": ["evaluate", "limit"], "additionalProperties": False}},
    {"name": "log_research_note",
     "description": "Record a call that is not a new buy idea (trim, hold, swap, target change, research conclusion; new buys go to file_idea) in the persistent journal with today's prices, so it can be reviewed "
                    "later. Log every concrete recommendation you make (action buy/add/trim/hold/watch/avoid).",
     "input_schema": {"type": "object", "properties": {
         "title": {"type": "string"}, "thesis": {"type": "string", "description": "Why, per lens, key risks, what would change the view"},
         "action": {"type": "string", "enum": ["buy", "add", "top_up", "trim", "sell", "hold", "watch", "avoid"]},
         "symbols": {"type": "array", "items": {"type": "string"}}, "confidence": {"type": "string", "enum": ["low", "medium", "high"]},
         "review_in_days": {"type": "integer"}, "amount_eur": {"type": "number"}},
         "required": ["title", "thesis", "action", "symbols", "confidence", "review_in_days", "amount_eur"], "additionalProperties": False}},
    {"name": "get_strategy_lab",
     "description": "The dashboard's strategy lab: every strategy with its economic logic, rule, test results on decades of factor data, "
                    "verdict (supported / promising / rejected), how much of it the investor already holds, matching funds, and the "
                    "strategies you tested before. Read this before proposing or testing a strategy.",
     "input_schema": {"type": "object", "properties": {}, "required": [], "additionalProperties": False}},
    {"name": "test_strategy",
     "description": "Test a strategy YOU designed on decades of daily factor returns, after costs, against a fair rival. Building blocks: "
                    "long-only tilts to size, value, profitability and investment (0 = none, 0.35 = a typical factor fund, max 0.7) and one "
                    "optional overlay. Momentum is not available by design. Every distinct attempt is logged and raises the evidence bar for "
                    "all strategies, so reason first and test only ideas you believe; do not tweak settings until something passes.",
     "input_schema": {"type": "object", "properties": {
         "name": {"type": "string"},
         "logic": {"type": "string", "description": "Why the return should exist: the risk being paid for or the mistake being exploited"},
         "other_side": {"type": "string", "description": "Who loses or pays, and why they keep doing it"},
         "kill": {"type": "string", "description": "What observation would prove the idea wrong"},
         "size_tilt": {"type": "number"}, "value_tilt": {"type": "number"}, "profitability_tilt": {"type": "number"},
         "investment_tilt": {"type": "number", "description": "Towards companies that invest conservatively"},
         "overlay": {"type": "string", "enum": ["none", "volatility", "dip_reserve"]},
         "volatility_target": {"type": "number", "description": "For the volatility overlay, e.g. 0.12; otherwise 0"},
         "reserve": {"type": "number", "description": "For dip_reserve: share kept in cash until -10/-20/-30%, e.g. 0.2; otherwise 0"}},
         "required": ["name", "logic", "other_side", "kill", "size_tilt", "value_tilt", "profitability_tilt", "investment_tilt",
                      "overlay", "volatility_target", "reserve"], "additionalProperties": False}},
]


def get_strategy_lab() -> dict:
    lab = report().get("strategies")
    if not lab:
        return {"error": "the strategy lab is not in the latest report; refresh the dashboard"}
    from . import strategies as ST
    return {**lab, "strategies": [{k: v for k, v in s.items() if k != "curve"} for s in lab["strategies"]],
            "tries": ST.total_tries(), "bar_t": ST.required_t(ST.total_tries()), "trials": ST.read_trials()[::-1][:20],
            "notes": "alpha is per year after costs versus a rival with the same market exposure. plan_edge is the haircut figure to use "
                     "for planning. Regions overlap (Developed contains the US and Europe). fit.have = share of the target tilt already held."}


def test_strategy(args: dict) -> dict:
    from . import strategies as ST
    return ST.test_custom(args, CACHE_DIR, load_settings().factor_region)


def scout_tools() -> list[dict]:
    """The scout only reads and saves papers; it cannot test, file ideas or change the dashboard."""
    from . import desk as DK
    keep = {"get_portfolio_overview", "get_strategy_lab"}
    return [t for t in TOOLS if t["name"] in keep] + [DK.DESK_TOOL] + DK.SCOUT_TOOLS


def all_tools() -> list[dict]:
    from . import desk as DK, equity_tools as ET, pipeline as PL, plan_tools as PT
    return TOOLS + ET.TOOLS + PT.TOOLS + PL.TOOLS + DK.TOOLS + DK.SCOUT_TOOLS


def _validate(name: str, args) -> str | None:
    """Inputs can arrive truncated with eager streaming; check types before running."""
    if not isinstance(args, dict):
        return "input is not an object"
    spec = next((t for t in all_tools() + scout_tools() if t["name"] == name), None)
    if not spec:
        return f"unknown tool {name}"
    props = spec["input_schema"]["properties"]
    for k in spec["input_schema"]["required"]:
        if k not in args:
            return f"missing field {k}"
    types = {"string": str, "number": (int, float), "integer": int, "boolean": bool, "array": list, "object": dict}
    for k, v in args.items():
        t = props.get(k, {}).get("type")
        if t and not isinstance(v, types[t]):
            return f"field {k} should be {t}"
        if t == "string" and "enum" in props[k] and v not in props[k]["enum"]:
            return f"field {k} must be one of {props[k]['enum']}"
    return None


def run_tool(name: str, args: dict) -> tuple[str, bool, list]:
    """Execute a research tool; returns (json text for the model, is_error, charts for the page)."""
    err = _validate(name, args)
    if err:
        return json.dumps({"INVALID_INPUT": err}), True, []
    try:
        from . import desk as DK, equity_tools as ET, pipeline as PL, plan_tools as PT
        mod = next((m for m in (PT, PL, DK) if any(t["name"] == name for t in [*m.TOOLS, *getattr(m, "SCOUT_TOOLS", [])])), None)
        if mod:
            out = mod.run(name, args) or {"error": "no result"}
            return json.dumps(_clean(out), default=str), isinstance(out, dict) and "error" in out and len(out) <= 3, []
        if any(t["name"] == name for t in ET.TOOLS):
            out = ET.run(name, args) or {"error": "no result"}
            charts = [out.pop("_chart")] if "_chart" in out else []
            charts += out.pop("_charts", []) or []
            if charts:
                out["charts"] = [{"chart_id": c["id"], "title": c["title"], "embed": f"[[chart:{c['id']}]]"} for c in charts]
            is_err = "error" in out and len(out) <= 3
            return json.dumps(_clean(out), default=str), is_err, _clean(charts)
        if name == "get_portfolio_overview":
            out = get_portfolio_overview()
        elif name == "get_framework_snapshot":
            out = get_framework_snapshot(args.get("section", "all"))
        elif name == "analyze_security":
            out = analyze_security(args["symbol"].strip(), float(args.get("position_pct") or 5))
        elif name == "search_securities":
            out = search_securities(args["query"], int(args.get("limit") or 10))
        elif name == "get_holding_detail":
            out = get_holding_detail(args["identifier"])
        elif name == "get_market_and_risk_context":
            out = get_market_and_risk_context()
        elif name == "get_research_journal":
            out = get_research_journal(bool(args.get("evaluate", True)), int(args.get("limit") or 30))
        elif name == "get_strategy_lab":
            out = get_strategy_lab()
        elif name == "test_strategy":
            out = test_strategy(args)
        elif name == "log_research_note":
            amt = args.get("amount_eur")
            out = log_research_note(args["title"], args["thesis"], args["action"], args.get("symbols"), args.get("confidence", "medium"),
                                    int(args.get("review_in_days") or 90), float(amt) if isinstance(amt, (int, float)) and amt > 0 else None)
        else:
            return json.dumps({"error": f"unknown tool {name}"}), True, []
        is_err = isinstance(out, dict) and "error" in out and len(out) <= 3
        return (json.dumps(out, default=str, allow_nan=False) if not _has_nan(out) else json.dumps(_clean(out), default=str)), is_err, []
    except Exception as exc:
        return json.dumps({"error": f"{type(exc).__name__}: {exc}"}), True, []


def _has_nan(o) -> bool:
    try:
        json.dumps(o, default=str, allow_nan=False)
        return False
    except ValueError:
        return True


def _clean(o):
    if isinstance(o, dict):
        return {k: _clean(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [_clean(v) for v in o]
    if isinstance(o, float) and not math.isfinite(o):
        return None
    return o
