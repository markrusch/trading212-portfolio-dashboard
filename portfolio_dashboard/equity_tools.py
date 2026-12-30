"""Equity research tools for the agent: financial statements and ratios, DCF / reverse DCF, peer comparison,
analyst view and estimate revisions, and charts. All read-only (Yahoo Finance public data).

Charts are returned as a small, library-neutral spec under the key "_chart" (or "_charts"); the server strips
them from the text the model sees and the page renders them with the dashboard's own theme. The model gets an
embed token ([[chart:ID]]) it can place in its answer.
"""
from __future__ import annotations

import json
import math
import re
import time
import uuid
from datetime import datetime

import numpy as np
import pandas as pd

from . import marketdata as md
from .config import agent_dir


def reports_dir() -> Path:
    d = agent_dir() / "reports"
    d.mkdir(exist_ok=True)
    return d



# ---------------------------------------------------------------- helpers
def _f(x, nd=4):
    try:
        v = float(x)
        return None if not math.isfinite(v) else round(v, nd)
    except (TypeError, ValueError):
        return None


def _ticker(symbol: str):
    import yfinance as yf
    return yf.Ticker(symbol)


def _info(t) -> dict:
    try:
        return t.info or {}
    except Exception:
        return {}


def _row(df: pd.DataFrame, *names):
    if df is None or df.empty:
        return None
    for n in names:
        if n in df.index:
            return df.loc[n]
    return None


def _chart(title: str, ctype: str, x, series: list[dict], y_format: str = "num", x_type: str = "category",
           currency: str | None = None, note: str | None = None, z=None, y=None) -> dict:
    cid = "c" + uuid.uuid4().hex[:6]
    spec = {"id": cid, "title": title[:120], "type": ctype, "x": [str(v) for v in x], "series": series, "y_format": y_format,
            "x_type": x_type, "currency": currency, "note": note}
    if ctype == "heatmap":
        spec.update({"y": [str(v) for v in (y or [])], "z": z})
    return spec


def _fx(from_ccy: str | None, to_ccy: str | None) -> float:
    """Multiply an amount in from_ccy by this to get to_ccy (handles GBp-style minor units)."""
    if not from_ccy or not to_ccy:
        return 1.0
    fm, fd = md.MINOR_UNITS.get(from_ccy, (from_ccy.upper(), 1))
    tm, td = md.MINOR_UNITS.get(to_ccy, (to_ccy.upper(), 1))
    if fm == tm:
        return td / fd
    p, _ = md._quote(f"{fm}{tm}=X")
    return (p or 1.0) * td / fd


# ---------------------------------------------------------------- financial statements and ratios
def _financials(symbol: str, period: str = "annual") -> dict:
    t = _ticker(symbol)
    info = _info(t)
    if info.get("quoteType") in ("ETF", "MUTUALFUND"):
        return {"error": f"{symbol} is a fund: it has no financial statements. Use analyze_security (look-through holdings) or research its top holdings."}
    q = period == "quarterly"
    inc = t.quarterly_income_stmt if q else t.income_stmt
    bs = t.quarterly_balance_sheet if q else t.balance_sheet
    cf = t.quarterly_cashflow if q else t.cashflow
    if inc is None or inc.empty:
        return {"error": f"no financial statements on Yahoo Finance for {symbol}"}
    cols = sorted(inc.columns)
    _rev0 = _row(inc, "Total Revenue")
    if _rev0 is not None:
        cols = [c for c in cols if pd.notna(_rev0.get(c))]  # Yahoo lists just-reported periods before filling them
    if not cols:
        return {"error": f"no usable financial statements on Yahoo Finance for {symbol}"}
    g = lambda df, *n: (_row(df, *n).reindex(cols) if _row(df, *n) is not None else pd.Series(np.nan, index=cols))
    rev, gp, oi = g(inc, "Total Revenue"), g(inc, "Gross Profit"), g(inc, "Operating Income")
    ebitda, ni, eps = g(inc, "EBITDA", "Normalized EBITDA"), g(inc, "Net Income", "Net Income Common Stockholders"), g(inc, "Diluted EPS")
    tax, intexp = g(inc, "Tax Rate For Calcs"), g(inc, "Interest Expense")
    debt, cash = g(bs, "Total Debt"), g(bs, "Cash And Cash Equivalents", "Cash Cash Equivalents And Short Term Investments")
    eq, shares, ic = g(bs, "Stockholders Equity", "Common Stock Equity"), g(bs, "Ordinary Shares Number", "Share Issued"), g(bs, "Invested Capital")
    fcf, ocf, capex = g(cf, "Free Cash Flow"), g(cf, "Operating Cash Flow"), g(cf, "Capital Expenditure")
    buyback, divs = g(cf, "Repurchase Of Capital Stock"), g(cf, "Cash Dividends Paid")
    lag = 4 if q else 1
    rows = []
    for i, c in enumerate(cols):
        p = cols[i - lag] if i >= lag else None
        safe = lambda a, b: (a / b) if (pd.notna(a) and pd.notna(b) and b not in (0, 0.0)) else None
        nopat = oi[c] * (1 - (tax[c] if pd.notna(tax[c]) else 0.21)) if pd.notna(oi[c]) else None
        ann = 4 if q else 1
        rows.append({
            "period": str(pd.Timestamp(c).date()),
            "revenue": _f(rev[c], 0), "gross_profit": _f(gp[c], 0), "operating_income": _f(oi[c], 0), "ebitda": _f(ebitda[c], 0),
            "net_income": _f(ni[c], 0), "diluted_eps": _f(eps[c], 3), "free_cash_flow": _f(fcf[c], 0), "operating_cash_flow": _f(ocf[c], 0),
            "capex": _f(capex[c], 0), "total_debt": _f(debt[c], 0), "cash": _f(cash[c], 0), "equity": _f(eq[c], 0), "shares": _f(shares[c], 0),
            "revenue_growth_yoy": _f(safe(rev[c], rev[p]) - 1, 4) if p is not None and safe(rev[c], rev[p]) is not None else None,
            "eps_growth_yoy": _f(safe(eps[c], eps[p]) - 1, 4) if p is not None and safe(eps[c], eps[p]) is not None and eps[p] > 0 else None,
            "gross_margin": _f(safe(gp[c], rev[c])), "operating_margin": _f(safe(oi[c], rev[c])), "net_margin": _f(safe(ni[c], rev[c])),
            "fcf_margin": _f(safe(fcf[c], rev[c])), "capex_to_revenue": _f(safe(-capex[c] if pd.notna(capex[c]) else np.nan, rev[c])),
            "roe": _f(safe(ni[c] * ann, eq[c])), "roic": _f(safe(nopat * ann if nopat is not None else np.nan, ic[c])),
            "fcf_conversion": _f(safe(fcf[c], ni[c])), "net_debt": _f(debt[c] - cash[c], 0) if pd.notna(debt[c]) and pd.notna(cash[c]) else None,
            "net_debt_to_ebitda": _f(safe(debt[c] - cash[c], ebitda[c] * ann)) if pd.notna(debt[c]) and pd.notna(cash[c]) else None,
            "interest_cover": _f(safe(oi[c], abs(intexp[c]) if pd.notna(intexp[c]) else np.nan), 1),
            "share_count_change_yoy": _f(safe(shares[c], shares[p]) - 1, 4) if p is not None and safe(shares[c], shares[p]) is not None else None,
            "shareholder_payout_to_fcf": _f(safe(-(buyback[c] if pd.notna(buyback[c]) else 0) - (divs[c] if pd.notna(divs[c]) else 0), fcf[c])),
        })
    def cagr(s):
        v = s.dropna()
        if q or len(v) < 3 or v.iloc[0] <= 0 or v.iloc[-1] <= 0:
            return None
        n = (pd.Timestamp(v.index[-1]) - pd.Timestamp(v.index[0])).days / 365.25
        return _f((v.iloc[-1] / v.iloc[0]) ** (1 / n) - 1) if n > 1 else None
    yrs = None if q or len(cols) < 3 else (pd.Timestamp(cols[-1]) - pd.Timestamp(cols[0])).days / 365.25
    return {"symbol": symbol, "name": info.get("longName") or info.get("shortName"), "sector": info.get("sector"), "industry": info.get("industry"),
            "country": info.get("country"), "financial_currency": info.get("financialCurrency"), "price_currency": info.get("currency"),
            "period": period, "units": "financial currency, absolute values", "periods": rows,
            "cagr": {"revenue": cagr(rev), "eps": cagr(eps), "free_cash_flow": cagr(fcf), "years": _f(yrs, 1)} if yrs else None,
            "notes": ["ROE/ROIC on quarterly data are annualised (x4)" if q else "", "Banks and insurers: FCF, ROIC and EBITDA are not meaningful" if (info.get("sector") == "Financial Services") else ""]}


def get_financials(symbol: str, period: str = "annual") -> dict:
    out = _financials(symbol, period)
    if "notes" in out:
        out["notes"] = [n for n in out["notes"] if n]
    return out


# ---------------------------------------------------------------- DCF and reverse DCF
def dcf_valuation(symbol: str, growth_years_1_5: float, terminal_growth: float = 0.025, discount_rate: float | None = None,
                  fcf_base: str = "avg3", years: int = 10) -> dict:
    fin = _financials(symbol, "annual")
    if "error" in fin:
        return fin
    t = _ticker(symbol)
    info = _info(t)
    rows = fin["periods"]
    fcfs = [r["free_cash_flow"] for r in rows if r.get("free_cash_flow") is not None]
    if not fcfs:
        return {"error": "no free cash flow history for a DCF"}
    base = float(np.mean(fcfs[-3:])) if fcf_base == "avg3" else float(fcfs[-1])
    flags = []
    if base <= 0:
        return {"error": f"base free cash flow is negative ({base:,.0f}); a cash-flow DCF is not meaningful. Value it on normalised earnings or revenue multiples instead."}
    if fin.get("sector") == "Financial Services":
        flags.append("financial company: FCF-based DCF is unreliable; prefer P/B vs ROE")
    last = rows[-1]
    shares = last.get("shares") or info.get("sharesOutstanding")
    net_debt = last.get("net_debt") or 0.0
    price = info.get("currentPrice") or info.get("regularMarketPrice") or md._quote(symbol)[0]
    if not shares or not price:
        return {"error": "missing share count or price"}
    fx = _fx(info.get("financialCurrency"), info.get("currency"))
    beta = info.get("beta")
    rf, erp = 0.02, 0.043
    try:
        from . import research_tools as RT
        R = RT.report()
        rf, erp = R["meta"]["rf"], (R.get("quant") or {}).get("erp", 0.043)
    except Exception:
        pass
    if discount_rate is None:
        b = min(max(beta if isinstance(beta, (int, float)) else 1.0, 0.6), 2.0)
        discount_rate = max(0.06, rf + b * erp + 0.01)  # +1% for estimate risk on a single company
        flags.append(f"discount rate = risk-free {rf:.1%} + beta {b:.2f} × ERP {erp:.1%} + 1% single-stock premium, floor 6%")
    r, gT = float(discount_rate), float(terminal_growth)
    if r <= gT + 0.01:
        return {"error": "discount rate must exceed terminal growth by at least 1 percentage point"}

    def growth_path(g1: float) -> list[float]:
        # years 1-5 at g1, then a linear fade to terminal growth over years 6-10
        return [g1 if k <= 5 else g1 + (gT - g1) * (k - 5) / (years - 5) for k in range(1, years + 1)]

    def value(g1: float, rr: float, parts: bool = False):
        f, pv = base, 0.0
        for k, gk in enumerate(growth_path(g1), start=1):
            f *= 1 + gk
            pv += f / (1 + rr) ** k
        tv = f * (1 + gT) / (rr - gT) / (1 + rr) ** years
        per_share = ((pv + tv) - net_debt) / shares * fx
        return (per_share, tv / (pv + tv)) if parts else per_share

    v = value(growth_years_1_5, r)
    lo, hi = -0.3, 1.0
    if value(lo, r) > price or value(hi, r) < price:
        implied = None
    else:
        for _ in range(80):
            mid = (lo + hi) / 2
            lo, hi = (mid, hi) if value(mid, r) < price else (lo, mid)
        implied = (lo + hi) / 2
    gs = [growth_years_1_5 - 0.04, growth_years_1_5 - 0.02, growth_years_1_5, growth_years_1_5 + 0.02, growth_years_1_5 + 0.04]
    rs = [r - 0.01, r, r + 0.01]
    grid = [[round(value(g1, rr), 2) for g1 in gs] for rr in rs]
    tv_share = value(growth_years_1_5, r, parts=True)[1]
    chart = _chart(f"{fin.get('name') or symbol}: DCF value per share ({info.get('currency')})", "heatmap", [f"{g:.0%}" for g in gs], [],
                   y_format="num", y=[f"r {x:.1%}" for x in rs], z=grid,
                   note=f"Rows: discount rate. Columns: FCF growth in years 1-5 (then fading to {gT:.1%} by year 10). Price now {price:,.2f}.")
    return {"symbol": symbol, "name": fin.get("name"), "price": _f(price, 2), "currency": info.get("currency"),
            "assumptions": {"base_fcf": round(base), "base_method": "average of last 3 years" if fcf_base == "avg3" else "latest year",
                            "growth_years_1_5": growth_years_1_5, "terminal_growth": gT, "discount_rate": round(r, 4), "net_debt": net_debt,
                            "shares": shares, "fx_financial_to_price": _f(fx, 6), "years": years},
            "value_per_share": _f(v, 2), "upside_vs_price": _f(v / price - 1, 3),
            "reverse_dcf_implied_growth_years_1_5": _f(implied, 4),
            "terminal_value_share_of_value": _f(tv_share, 3),
            "sensitivity": {"discount_rates": rs, "growth_rates": gs, "value_per_share": grid},
            "historic_fcf_cagr": (fin.get("cagr") or {}).get("free_cash_flow"), "flags": flags, "_chart": chart,
            "how_to_read": "Compare the implied growth the price needs (reverse DCF) with what the business has delivered and what analysts expect."}


# ---------------------------------------------------------------- peers
PEER_FIELDS = {"forward_pe": "forwardPE", "trailing_pe": "trailingPE", "ev_to_ebitda": "enterpriseToEbitda", "price_to_book": "priceToBook",
               "price_to_sales": "priceToSalesTrailing12Months", "peg": "pegRatio", "roe": "returnOnEquity", "operating_margin": "operatingMargins",
               "gross_margin": "grossMargins", "revenue_growth": "revenueGrowth", "earnings_growth": "earningsGrowth", "debt_to_equity": "debtToEquity",
               "dividend_yield": "dividendYield", "beta": "beta"}


def compare_peers(symbols: list[str], chart_metric: str = "forward_pe") -> dict:
    symbols = [s.strip() for s in symbols if isinstance(s, str) and s.strip()][:10]
    rows = []
    for s in symbols:
        info = _info(_ticker(s))
        if not info:
            rows.append({"symbol": s, "error": "no data"})
            continue
        r = {"symbol": s, "name": (info.get("shortName") or "")[:40], "currency": info.get("currency"), "market_cap": info.get("marketCap"),
             "price": info.get("currentPrice") or info.get("regularMarketPrice")}
        for k, f in PEER_FIELDS.items():
            r[k] = _f(info.get(f), 4)
        if r.get("debt_to_equity") is not None:
            r["debt_to_equity"] = _f(r["debt_to_equity"] / 100, 3)
        if r.get("dividend_yield") is not None:
            r["dividend_yield"] = _f(r["dividend_yield"] / 100, 4)
        fcf, mc = info.get("freeCashflow"), info.get("marketCap")
        fx = _fx(info.get("financialCurrency"), info.get("currency")) if fcf and mc else 1
        r["fcf_yield"] = _f(fcf * fx / mc, 4) if fcf and mc else None
        tm, cp = info.get("targetMeanPrice"), r.get("price")
        r["analyst_upside"] = _f(tm / cp - 1, 3) if tm and cp else None
        rows.append(r)
    med = {}
    for k in list(PEER_FIELDS) + ["fcf_yield", "analyst_upside"]:
        v = [r[k] for r in rows if isinstance(r.get(k), (int, float))]
        med[k] = _f(float(np.median(v)), 4) if v else None
    out = {"peers": rows, "medians": med}
    if chart_metric in med:
        ok = [r for r in rows if isinstance(r.get(chart_metric), (int, float))]
        pct = chart_metric in ("roe", "operating_margin", "gross_margin", "revenue_growth", "earnings_growth", "dividend_yield", "fcf_yield", "analyst_upside")
        out["_chart"] = _chart(f"Peers: {chart_metric.replace('_', ' ')}", "bar", [r["symbol"] for r in ok], [{"name": chart_metric, "y": [r[chart_metric] for r in ok]}],
                               y_format="pct" if pct else "x" if chart_metric in ("forward_pe", "trailing_pe", "ev_to_ebitda", "price_to_book", "price_to_sales") else "num",
                               note=f"Median {med[chart_metric]}" if med.get(chart_metric) is not None else None)
    return out


# ---------------------------------------------------------------- analyst view, estimates and events
def get_analyst_view(symbol: str) -> dict:
    t = _ticker(symbol)
    info = _info(t)
    out = {"symbol": symbol, "name": info.get("longName") or info.get("shortName"), "currency": info.get("currency"),
           "price": info.get("currentPrice") or info.get("regularMarketPrice"), "recommendation_mean_1_buy_5_sell": info.get("recommendationMean"),
           "analysts": info.get("numberOfAnalystOpinions")}
    try:
        out["price_targets"] = {k: _f(v, 2) for k, v in (t.analyst_price_targets or {}).items()}
    except Exception:
        pass
    try:
        rec = t.recommendations
        if rec is not None and len(rec):
            out["rating_counts_by_month"] = rec.head(4).to_dict("records")
    except Exception:
        pass
    try:
        ud = t.upgrades_downgrades
        if ud is not None and len(ud):
            ud = ud.reset_index().head(8)
            out["recent_rating_changes"] = [{k: (str(v)[:10] if "Date" in k else v) for k, v in r.items()} for r in ud.to_dict("records")]
    except Exception:
        pass
    try:
        ed = t.earnings_dates
        if ed is not None and len(ed):
            ed = ed.reset_index()
            past = ed[ed.iloc[:, 0] <= pd.Timestamp.now(tz=ed.iloc[:, 0].dt.tz)].head(4)
            fut = ed[ed.iloc[:, 0] > pd.Timestamp.now(tz=ed.iloc[:, 0].dt.tz)].tail(1)
            out["last_earnings"] = [{"date": str(r.iloc[0])[:10], "eps_estimate": _f(r.get("EPS Estimate")), "eps_reported": _f(r.get("Reported EPS")),
                                     "surprise_pct": _f(r.get("Surprise(%)"), 2)} for _, r in past.iterrows()]
            if len(fut):
                out["next_earnings_date"] = str(fut.iloc[0, 0])[:10]
    except Exception:
        pass
    try:
        et = t.eps_trend
        if et is not None and len(et):
            out["eps_estimate_trend"] = {str(idx): {k: _f(v, 3) for k, v in row.items()} for idx, row in et.iterrows()}
            cur, ago = et.get("current"), et.get("90daysAgo")
            if cur is not None and ago is not None:
                out["eps_revision_90d"] = {str(idx): _f(cur[idx] / ago[idx] - 1, 4) for idx in et.index if ago[idx] and pd.notna(ago[idx]) and pd.notna(cur[idx])}
    except Exception:
        pass
    try:
        ge = t.growth_estimates
        if ge is not None and len(ge):
            out["growth_estimates"] = {str(idx): {k: _f(v, 4) for k, v in row.items()} for idx, row in ge.iterrows()}
    except Exception:
        pass
    return out


# ---------------------------------------------------------------- charts
def plot_price_history(symbols: list[str], years: int = 3, rebase: bool = True) -> dict:
    symbols = [s.strip() for s in symbols if isinstance(s, str) and s.strip()][:8]
    years = int(min(max(years, 1), 10))
    px = md.download_prices(symbols, years, adjusted=True)
    if px.empty:
        return {"error": "no price data for these symbols"}
    px = px.dropna(how="all")
    wk = px.resample("W-FRI").last().dropna(how="all")
    stats, series = {}, []
    for s in symbols:
        if s not in wk.columns:
            stats[s] = {"error": "no data"}
            continue
        c = wk[s].dropna()
        if len(c) < 10:
            continue
        d = px[s].dropna().pct_change().dropna()
        w = (1 + d).cumprod()
        yrs = (c.index[-1] - c.index[0]).days / 365.25
        stats[s] = {"total_return": _f(c.iloc[-1] / c.iloc[0] - 1, 3), "cagr": _f((c.iloc[-1] / c.iloc[0]) ** (1 / yrs) - 1, 3) if yrs > 0.5 else None,
                    "volatility": _f(d.std() * math.sqrt(252), 3), "max_drawdown": _f((w / w.cummax() - 1).min(), 3), "from": str(c.index[0].date())}
        y = (c / c.iloc[0] * 100) if rebase else c
        series.append({"name": s, "y": [round(float(v), 2) for v in y.reindex(wk.index).values]})
    chart = _chart(f"Price history{' (rebased to 100)' if rebase else ''}, {years}y", "line", [d.strftime("%Y-%m-%d") for d in wk.index],
                   series, y_format="num", x_type="date", note="Total-return prices in each listing's own currency.")
    return {"stats": stats, "note": "past returns are context, not evidence (momentum-neutral)", "_chart": chart}


FUND_METRICS = {"revenue": "money", "gross_profit": "money", "operating_income": "money", "net_income": "money", "free_cash_flow": "money",
                "ebitda": "money", "diluted_eps": "num", "gross_margin": "pct", "operating_margin": "pct", "net_margin": "pct", "fcf_margin": "pct",
                "roe": "pct", "roic": "pct", "revenue_growth_yoy": "pct", "net_debt_to_ebitda": "x", "share_count_change_yoy": "pct"}


def plot_fundamentals(symbol: str, metrics: list[str], period: str = "annual") -> dict:
    fin = _financials(symbol, period)
    if "error" in fin:
        return fin
    metrics = [m for m in metrics if m in FUND_METRICS][:6] or ["revenue", "free_cash_flow", "operating_margin"]
    x = [r["period"] for r in fin["periods"]]
    charts, out = [], {}
    for unit in ("money", "pct", "x", "num"):  # one unit per chart: never a dual axis
        ms = [m for m in metrics if FUND_METRICS[m] == unit]
        if not ms:
            continue
        series = [{"name": m.replace("_", " "), "y": [r.get(m) for r in fin["periods"]]} for m in ms]
        charts.append(_chart(f"{fin.get('name') or symbol}: {', '.join(m.replace('_', ' ') for m in ms)}", "bar" if unit == "money" else "line", x, series,
                             y_format=unit, currency=fin.get("financial_currency"), note=f"{period} figures, {fin.get('financial_currency')}"))
        out.update({m: [r.get(m) for r in fin["periods"]] for m in ms})
    return {"symbol": symbol, "periods": x, "values": out, "_charts": charts}


def plot_data(title: str, chart_type: str, x: list, series: list[dict], y_format: str = "num", note: str = "") -> dict:
    if chart_type not in ("line", "bar", "scatter"):
        return {"error": "chart_type must be line, bar or scatter"}
    if not isinstance(x, list) or not x or len(x) > 500:
        return {"error": "x must be a list of 1-500 labels"}
    clean = []
    for s in (series or [])[:8]:
        y = s.get("y") if isinstance(s, dict) else None
        if not isinstance(y, list) or len(y) != len(x):
            return {"error": f"series '{(s or {}).get('name')}' must have exactly {len(x)} values"}
        clean.append({"name": str(s.get("name", ""))[:60], "y": [_f(v, 6) for v in y]})
    if not clean:
        return {"error": "give at least one series"}
    is_date = all(re.fullmatch(r"\d{4}-\d{2}(-\d{2})?", str(v)) for v in x)
    return {"ok": True, "_chart": _chart(title, chart_type, x, clean, y_format=y_format if y_format in ("num", "pct", "money", "x") else "num",
                                         x_type="date" if is_date else "category", note=note[:300] or None)}


# ---------------------------------------------------------------- research reports
def save_research_report(title: str, symbols: list[str], markdown: str) -> dict:
    slug = re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")[:50] or "report"
    rid = f"{datetime.now():%Y%m%d-%H%M}-{slug}"
    head = {"id": rid, "title": title[:200], "symbols": [s for s in symbols if isinstance(s, str)][:10], "date": datetime.now().isoformat(timespec="seconds")}
    (reports_dir() / f"{rid}.md").write_text("<!--" + json.dumps(head) + "-->\n" + markdown[:60_000], encoding="utf-8")
    return {"saved": rid}


def list_reports() -> list[dict]:
    out = []
    for p in sorted(reports_dir().glob("*.md"), reverse=True)[:100]:
        txt = p.read_text(encoding="utf-8")
        m = re.match(r"<!--(.*?)-->\n", txt, re.S)
        head = json.loads(m.group(1)) if m else {"id": p.stem, "title": p.stem}
        out.append({**head, "markdown": txt[m.end():] if m else txt})
    return out


def delete_report(rid: str) -> bool:
    if not re.fullmatch(r"[a-z0-9\-]{4,80}", rid or ""):
        return False
    p = reports_dir() / f"{rid}.md"
    if p.exists():
        p.unlink()
        return True
    return False


# ---------------------------------------------------------------- tool schemas
TOOLS = [
    {"name": "get_financials",
     "description": "Financial statements and ratios for a STOCK (not a fund), oldest to newest: revenue, margins, EPS, free cash flow, "
                    "ROE, ROIC, cash conversion, net debt/EBITDA, interest cover, dilution, payout; plus revenue/EPS/FCF CAGR. "
                    "period annual (5 years) or quarterly (6 quarters, growth vs the same quarter a year earlier).",
     "input_schema": {"type": "object", "properties": {"symbol": {"type": "string"}, "period": {"type": "string", "enum": ["annual", "quarterly"]}},
                      "required": ["symbol", "period"], "additionalProperties": False}},
    {"name": "dcf_valuation",
     "description": "10-year two-stage free-cash-flow DCF for a stock with a reverse DCF (the years 1-5 growth the current price implies) "
                    "and a sensitivity grid (discount rate × growth), drawn as a chart. Growth is held for years 1-5, then fades linearly to "
                    "terminal growth by year 10. Pass discount_rate 0 to use "
                    "the default (risk-free + beta × ERP + 1%). State and justify your growth assumption from get_financials and analyst estimates.",
     "input_schema": {"type": "object", "properties": {
         "symbol": {"type": "string"}, "growth_years_1_5": {"type": "number", "description": "starting annual FCF growth, e.g. 0.10"},
         "terminal_growth": {"type": "number", "description": "e.g. 0.025"}, "discount_rate": {"type": "number", "description": "0 = default"},
         "fcf_base": {"type": "string", "enum": ["avg3", "latest"]}}, "required": ["symbol", "growth_years_1_5", "terminal_growth", "discount_rate", "fcf_base"],
         "additionalProperties": False}},
    {"name": "compare_peers",
     "description": "Valuation and quality of 2-10 stocks side by side (forward/trailing P/E, EV/EBITDA, P/B, P/S, PEG, FCF yield, ROE, "
                    "margins, growth, leverage, dividend, analyst upside) with medians, and a bar chart of one metric.",
     "input_schema": {"type": "object", "properties": {"symbols": {"type": "array", "items": {"type": "string"}},
                                                       "chart_metric": {"type": "string", "enum": list(PEER_FIELDS) + ["fcf_yield", "analyst_upside"]}},
                      "required": ["symbols", "chart_metric"], "additionalProperties": False}},
    {"name": "get_analyst_view",
     "description": "Analyst consensus for a stock: rating mix, price targets, recent upgrades/downgrades, last four earnings surprises, next "
                    "earnings date, EPS estimate trend and 90-day revisions (a key fundamental signal), growth estimates.",
     "input_schema": {"type": "object", "properties": {"symbol": {"type": "string"}}, "required": ["symbol"], "additionalProperties": False}},
    {"name": "plot_price_history",
     "description": "Chart total-return price history of up to 8 symbols (rebased to 100) and return their CAGR, volatility and max drawdown. "
                    "Context only: the investor is momentum-neutral.",
     "input_schema": {"type": "object", "properties": {"symbols": {"type": "array", "items": {"type": "string"}}, "years": {"type": "integer"},
                                                       "rebase": {"type": "boolean"}}, "required": ["symbols", "years", "rebase"], "additionalProperties": False}},
    {"name": "plot_fundamentals",
     "description": "Chart a stock's fundamentals over time (one chart per unit, never dual axes). Metrics: " + ", ".join(FUND_METRICS),
     "input_schema": {"type": "object", "properties": {"symbol": {"type": "string"}, "metrics": {"type": "array", "items": {"type": "string", "enum": list(FUND_METRICS)}},
                                                       "period": {"type": "string", "enum": ["annual", "quarterly"]}},
                      "required": ["symbol", "metrics", "period"], "additionalProperties": False}},
    {"name": "plot_data",
     "description": "Chart data you assembled yourself (e.g. scenario values, peer comparisons, portfolio before/after). Up to 8 series, "
                    "each with exactly one value per x label. y_format: num, pct (fractions), money, x (multiples).",
     "input_schema": {"type": "object", "properties": {
         "title": {"type": "string"}, "chart_type": {"type": "string", "enum": ["line", "bar", "scatter"]},
         "x": {"type": "array", "items": {"type": "string"}},
         "series": {"type": "array", "items": {"type": "object", "properties": {"name": {"type": "string"}, "y": {"type": "array", "items": {"type": "number"}}},
                                               "required": ["name", "y"], "additionalProperties": False}},
         "y_format": {"type": "string", "enum": ["num", "pct", "money", "x"]}, "note": {"type": "string"}},
         "required": ["title", "chart_type", "x", "series", "y_format", "note"], "additionalProperties": False}},
    {"name": "save_research_report",
     "description": "Save a finished research report (markdown, may include [[chart:ID]] embeds) to the Reports panel, for deep-dives "
                    "the investor will want to re-read. Use for full equity research write-ups, not for short answers.",
     "input_schema": {"type": "object", "properties": {"title": {"type": "string"}, "symbols": {"type": "array", "items": {"type": "string"}},
                                                       "markdown": {"type": "string"}}, "required": ["title", "symbols", "markdown"], "additionalProperties": False}},
]


def run(name: str, args: dict):
    if name == "get_financials":
        return get_financials(args["symbol"].strip(), args.get("period", "annual"))
    if name == "dcf_valuation":
        dr = args.get("discount_rate")
        return dcf_valuation(args["symbol"].strip(), float(args["growth_years_1_5"]), float(args.get("terminal_growth") or 0.025),
                             float(dr) if isinstance(dr, (int, float)) and dr > 0 else None, args.get("fcf_base", "avg3"))
    if name == "compare_peers":
        return compare_peers(args["symbols"], args.get("chart_metric", "forward_pe"))
    if name == "get_analyst_view":
        return get_analyst_view(args["symbol"].strip())
    if name == "plot_price_history":
        return plot_price_history(args["symbols"], int(args.get("years") or 3), bool(args.get("rebase", True)))
    if name == "plot_fundamentals":
        return plot_fundamentals(args["symbol"].strip(), args.get("metrics") or [], args.get("period", "annual"))
    if name == "plot_data":
        return plot_data(args["title"], args["chart_type"], args["x"], args["series"], args.get("y_format", "num"), args.get("note") or "")
    if name == "save_research_report":
        return save_research_report(args["title"], args.get("symbols") or [], args["markdown"])
    return None
