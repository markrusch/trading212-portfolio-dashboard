"""Fundamental data for funds and stocks (Yahoo Finance), cached for a week.

Funds: expense ratio, assets, valuation of the underlying portfolio (Yahoo reports these as yields:
earnings / price, book / price, ...), dividend yield and the top-10 holdings.
Stocks: valuation, profitability, growth and balance-sheet ratios. Used for the look-through
"stocks behind your funds" research and the valuation-based return model in the optimiser.
"""
from __future__ import annotations

import json
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import yfinance as yf

MAX_AGE = 7 * 86400
STOCK_FIELDS = ("trailingPE", "forwardPE", "priceToBook", "priceToSalesTrailing12Months", "enterpriseToEbitda",
                "pegRatio", "dividendYield", "returnOnEquity", "returnOnAssets", "profitMargins", "operatingMargins",
                "grossMargins", "earningsGrowth", "revenueGrowth", "debtToEquity", "currentRatio", "freeCashflow",
                "marketCap", "beta", "sector", "industry", "country", "longName", "shortName", "currency",
                "recommendationMean", "numberOfAnalystOpinions", "targetMeanPrice", "currentPrice", "fiftyTwoWeekHigh",
                "fiftyTwoWeekLow")


def _num(x):
    try:
        f = float(x)
        return f if np.isfinite(f) else None
    except (TypeError, ValueError):
        return None


def _as_yield(x):
    """Yahoo's fund ratios arrive as yields (E/P); occasionally as ratios (P/E). Return the yield."""
    v = _num(x)
    if v is None or v <= 0:
        return None
    return v if v < 1.5 else 1.0 / v


def _fund(symbol: str) -> dict:
    t = yf.Ticker(symbol)
    rec: dict = {"_ts": time.time(), "symbol": symbol}
    try:
        info = t.info or {}
    except Exception:
        info = {}
    qt = info.get("quoteType")
    rec["kind"] = "fund" if qt in ("ETF", "MUTUALFUND") else ("stock" if qt == "EQUITY" else (qt or "unknown").lower())
    rec["name"] = info.get("longName") or info.get("shortName")
    if rec["kind"] == "stock":
        rec.update({k: info.get(k) for k in STOCK_FIELDS})
        return rec
    ter = _num(info.get("netExpenseRatio"))
    rec["ter"] = ter / 100 if ter is not None else None
    rec["aum"] = _num(info.get("totalAssets"))
    dy = _num(info.get("yield")) or _num(info.get("dividendYield"))
    rec["div_yield"] = dy / 100 if dy is not None and dy > 0.3 else dy
    try:
        fd = t.funds_data
        eh = fd.equity_holdings
        if eh is not None and symbol in eh.columns:
            col = eh[symbol]
            rec["earn_yield"] = _as_yield(col.get("Price/Earnings"))
            rec["book_yield"] = _as_yield(col.get("Price/Book"))
            rec["sales_yield"] = _as_yield(col.get("Price/Sales"))
            rec["cf_yield"] = _as_yield(col.get("Price/Cashflow"))
            rec["earn_growth_3y"] = _num(col.get("3 Year Earnings Growth"))
        fo = fd.fund_operations
        if fo is not None and symbol in fo.columns:
            er = _num(fo[symbol].get("Annual Report Expense Ratio"))
            if er is not None and rec.get("ter") is None:
                rec["ter"] = er
            rec["turnover"] = _num(fo[symbol].get("Annual Holdings Turnover"))
        th = fd.top_holdings
        if th is not None and len(th):
            rec["top"] = [{"sym": str(s), "name": str(r.get("Name") or s), "w": _num(r.get("Holding Percent"))}
                          for s, r in th.head(10).iterrows()]
        try:
            sw = fd.sector_weightings
            rec["sectors"] = {k: float(v) for k, v in (sw or {}).items() if v}
        except Exception:
            pass
        try:
            ah = fd.asset_classes
            rec["asset_classes"] = {k: float(v) for k, v in (ah or {}).items() if v}
        except Exception:
            pass
    except Exception:
        pass
    return rec


def load(symbols: list[str], cache_file: Path, workers: int = 8) -> dict[str, dict]:
    """Fundamentals per Yahoo symbol (funds or stocks), refreshed when older than a week."""
    cache = json.loads(cache_file.read_text(encoding="utf-8")) if cache_file.exists() else {}
    now = time.time()
    todo = [s for s in dict.fromkeys(symbols) if s and (s not in cache or now - cache[s].get("_ts", 0) > MAX_AGE)]
    if todo:
        with ThreadPoolExecutor(max_workers=workers) as ex:
            for s, rec in zip(todo, ex.map(lambda x: _safe(x), todo)):
                if rec:
                    cache[s] = rec
        cache_file.write_text(json.dumps(cache, indent=1), encoding="utf-8")
    return {s: cache[s] for s in symbols if s in cache}


def _safe(symbol: str) -> dict | None:
    try:
        return _fund(symbol)
    except Exception:
        return None


def lookthrough(funds: dict[str, dict], weights: dict[str, float], top_n: int = 25) -> list[tuple[str, float]]:
    """Stocks with the largest look-through exposure across funds (top-10 holdings only)."""
    exp: dict[str, float] = {}
    for sym, w in weights.items():
        f = funds.get(sym) or {}
        if f.get("kind") == "stock":
            exp[sym] = exp.get(sym, 0.0) + w
        for h in f.get("top") or []:
            if h.get("w"):
                exp[h["sym"]] = exp.get(h["sym"], 0.0) + w * h["w"]
    return sorted(exp.items(), key=lambda kv: -kv[1])[:top_n]
