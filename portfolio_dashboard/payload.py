"""Turns the report into JSON for the web dashboard, and builds the self-contained HTML file."""
from __future__ import annotations

import base64
import hashlib
import json
import math
import re
from pathlib import Path

import numpy as np
import pandas as pd

from .factors import FACTOR_LABELS, MODELS

WEB = Path(__file__).resolve().parent / "web"


def _clean(o):
    """Recursively convert numpy/pandas values to JSON-safe Python values (NaN -> None)."""
    if isinstance(o, dict):
        return {str(k): _clean(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [_clean(v) for v in o]
    if isinstance(o, (np.floating, float)):
        f = float(o)
        return None if math.isnan(f) or math.isinf(f) else f
    if isinstance(o, (np.integer,)):
        return int(o)
    if isinstance(o, (np.bool_,)):
        return bool(o)
    if isinstance(o, (pd.Timestamp,)):
        return o.strftime("%Y-%m-%d")
    if hasattr(o, "isoformat"):
        return o.isoformat()
    return o


def _r(values, nd: int = 6):
    return [None if v is None or (isinstance(v, float) and math.isnan(v)) else round(float(v), nd) for v in values]


def _dates(idx) -> list[str]:
    return [d.strftime("%Y-%m-%d") for d in idx]


def _short(name: str, n: int = 32) -> str:
    s = re.sub(r"\((Acc|Dist)\)|\b(UCITS|ETF|Acc|Dist)\b", "", name or "")
    s = re.sub(r"\s+", " ", s).strip(" -")
    return s if len(s) <= n else s[: n - 1] + "…"


def build_payload(r: dict) -> dict:
    st = r["settings"]
    port = r["port_returns"]
    dates = port.index
    benches = r["bench_returns_all"].reindex(dates).fillna(0.0)
    assets = r["asset_returns"].reindex(dates)

    # Real account returns folded onto the same business-day calendar
    acct_series, acct_hist = None, None
    ah = r.get("account_history")
    if ah is not None and len(ah):
        ret = ah["ret"].copy()
        first_valid = ret.first_valid_index()
        rb = (1 + ret.fillna(0)).resample("B").prod() - 1
        rb = rb.reindex(dates)
        if first_valid is not None:
            rb[rb.index < first_valid] = np.nan
        acct_series = _r(rb.values)
        acct_hist = {"dates": _dates(ah.index), "value": _r(ah["value"].values, 2), "invested": _r(ah["invested"].values, 2),
                     "cash": _r(ah["cash"].values, 2), "net_deposits": _r(ah["net_deposits"].values, 2),
                     "flow": _r(ah["flow"].values, 2), "trading_pnl": _r(ah["trading_pnl"].values, 2),
                     "income": _r(ah["income"].values, 2), "fees": _r(ah["fees"].values, 2),
                     "total_gain": _r(ah["total_gain"].values, 2)}

    # Raw local-currency closes for the holding drill-down chart
    raw = r["prices_raw"]
    held_syms = [h["symbol"] for h in r["holdings"] if h["symbol"] in raw.columns]
    raw_h = raw[held_syms].loc[raw.index > raw.index.max() - pd.DateOffset(years=st.lookback_years)].ffill()

    plog = r["positions_log"]
    plog_by_ticker = plog.to_dict("index") if len(plog) else {}

    f = r["factors"] or {}
    fh = f.get("holdings", {})
    holdings = []
    for h in r["holdings"]:
        s = h["symbol"]
        spark = raw_h[s].dropna().iloc[-90:] if s in raw_h else pd.Series(dtype=float)
        pl = plog_by_ticker.get(h["ticker"], {})
        holdings.append({**{k: h.get(k) for k in (
            "ticker", "symbol", "symbol_verified", "name", "isin", "type", "currency", "quantity", "qty_in_pies",
            "avg_price", "current_price", "value", "cost", "pnl", "pnl_pct", "weight", "weight_total", "day_pl",
            "day_ret", "ret_1m", "ret_ytd", "ret_1y", "vol_1y", "beta", "max_dd_1y", "risk_share", "country_label",
            "country_method", "countries", "sectors", "top_sector", "opened", "brokers")},
            "short": _short(h["name"]),
            "price_ccy": r["sym_ccy"].get(s, h.get("currency")),
            "spark": _r(spark.values, 4),
            "ff": fh.get(s) and {k: fh[s][k] for k in ("loadings", "t_stats", "r2", "alpha_ann")},
            "realised": pl.get("realised"), "trades": pl.get("trades"), "first_buy": pl.get("first"),
            "bought": pl.get("bought"), "sold": pl.get("sold")})

    models = {}
    for name, res in (f.get("portfolio") or {}).items():
        if res:
            models[name] = {k: v for k, v in res.items() if k not in ("start", "end")}
    roll = f.get("rolling")
    ff_any = next((m for m in (f.get("portfolio") or {}).values() if m), None)

    cdf = r["country"]
    country_rows = []
    for c, row in cdf.iterrows():
        contrib = sorted(((h["short"], h["countries"].get(c, 0) * h["weight"]) for h in holdings if h["countries"].get(c)),
                         key=lambda x: -x[1])
        country_rows.append({"country": c, **{k: row.get(k) for k in ("weight", "region", "rating", "default_spread", "crp",
                                                                       "total_erp", "currency")},
                             "holdings": [{"name": n, "weight": w} for n, w in contrib[:6]]})

    fills = r["fills"]
    trades = []
    if len(fills):
        for x in fills[fills["type"] == "TRADE"].iloc[::-1].itertuples():
            trades.append({"date": x.date, "ticker": x.ticker, "name": _short(x.name, 40), "side": x.side,
                           "qty": abs(x.qty), "price": x.price, "currency": x.currency, "value": abs(x.net_value),
                           "realised": x.realised, "source": x.source})
    monthly = r["monthly"]
    monthly_rows = [{"month": m, **row} for m, row in monthly.to_dict("index").items()] if len(monthly) else []
    plog_rows = [{"ticker": t, **row} for t, row in plog.to_dict("index").items()] if len(plog) else []

    # Optimiser universe extras: candidate funds (daily, raw with gaps; weekly, gaps filled with the benchmark)
    cand = r.get("cand_returns")
    cand = cand.reindex(dates) if cand is not None else pd.DataFrame(index=dates)
    cw = r.get("cand_weekly")
    bw = r.get("bench_weekly")
    first_real = {s_: (cand[s_].first_valid_index().strftime("%Y-%m-%d") if cand[s_].notna().any() else None) for s_ in cand.columns}
    universe = {}
    for s_, v in (f.get("universe") or {}).items():
        universe[s_] = {k: v[k] for k in ("loadings", "t_stats", "se", "r2", "alpha_ann", "resid_var", "obs")}
    qf = r.get("quant_factors") or {}

    savings = _savings(r.get("spending") or {})
    s1 = r["stats"].get("1Y") or {}
    usd = float(r["econ_currency"].get("USD", 0.0)) if len(r["econ_currency"]) else 0.0
    payload = {
        "meta": {"generated": r["generated"].strftime("%Y-%m-%dT%H:%M:%S"), "base": r["base"],
                 "account_id": r["account"]["id"], "price_date": r["price_date"], "demo": r["demo"],
                 "default_benchmark": r["bench_name"], "benchmarks": list(benches.columns),
                 "lookback_years": st.lookback_years, "rf": st.risk_free_rate, "factor_region": st.factor_region,
                 "factor_start": ff_any and ff_any["start"], "factor_end": ff_any and ff_any["end"],
                 "crp_updated": (r["country_meta"] or {}).get("updated"), "notes": r["notes"], "coverage": r["coverage"],
                 "recipients": st.recipients, "benchmark_symbols": st.benchmarks,
                 "new_money": st.new_money, "saxo_env": st.saxo_env if st.saxo_key and st.saxo_secret else None},
        "brokers": r.get("brokers") or [],
        "account": {**r["account"], "day_pl": r["day_pl"], "day_ret": r["day_ret"], "net_deposits": r["net_deposits"],
                    "twr": r["twr"], "xirr": r["xirr"], "income_12m": r["income_12m"],
                    "history_start": acct_hist and acct_hist["dates"][0]},
        "holdings": holdings,
        "series": {"dates": _dates(dates), "holdings": _r(port.values), "account": acct_series,
                   "benchmarks": {n: _r(benches[n].values) for n in benches.columns},
                   "assets": {s: _r(assets[s].values) for s in assets.columns},
                   "extra": {s_: _r(cand[s_].values) for s_ in cand.columns},
                   "weights": r["asset_weights"].to_dict()},
        "weekly": {"dates": _dates(r["asset_returns_weekly"].index),
                   "assets": {s: _r(r["asset_returns_weekly"][s].values) for s in r["asset_returns_weekly"].columns},
                   "extra": {s_: _r(cw[s_].values) for s_ in cw.columns} if cw is not None else {},
                   "benchmarks": {n: _r(bw[n].values) for n in bw.columns} if bw is not None else {}},
        "prices": {"dates": _dates(raw_h.index), "close": {s: _r(raw_h[s].values, 4) for s in raw_h.columns}},
        "account_history": acct_hist,
        "snapshots": [{"date": d.strftime("%Y-%m-%d"), **row} for d, row in r["history"].to_dict("index").items()],
        "factors": {"models": models, "labels": FACTOR_LABELS, "model_factors": MODELS,
                    "rolling": roll is not None and len(roll) and {"dates": _dates(roll.index),
                                                                   "cols": {c: _r(roll[c].values, 3) for c in roll.columns}} or None,
                    "holdings": {s: {k: v[k] for k in ("loadings", "t_stats", "r2")} for s, v in fh.items()},
                    "universe": universe, "weekly": qf.get("weekly"), "premia": qf.get("premia"),
                    "episodes": qf.get("episodes") or []},
        "fundamentals": {k: {s_: {kk: vv for kk, vv in rec.items() if not kk.startswith("_")} for s_, rec in v.items()}
                         for k, v in (r.get("fundamentals") or {}).items()},
        "quant": {"garch": r.get("garch"), "erp": 0.043, "inflation": 0.02,
                  "candidates": [{**c, "key": "C:" + c["symbol"], "first": first_real.get(c["symbol"])}
                                 for c in (r.get("candidates") or [])]},
        "strategies": r.get("strategies"),
        "country": country_rows, "country_summary": r["country_summary"],
        "sector": r["sector"].to_dict(), "econ_currency": r["econ_currency"].to_dict(),
        "listing_currency": r["listing_currency"].to_dict(),
        "savings": savings,
        "rebalance": r.get("rebalance") or [],
        "rebalance_groups": r.get("rebalance_groups") or [],
        "plan": _plan(),
        "stress": [{"name": n, "pnl": v} for n, v in r["stress"]],
        "stress_inputs": {"invested": r["account"]["invested"], "beta": s1.get("beta"), "usd": usd,
                          "loadings": (models.get("FF5 + Momentum") or {}).get("loadings")},
        "activity": {"monthly": monthly_rows, "trades": trades, "positions": plog_rows,
                     "dividends": [{"date": (d.get("paidOn") or "")[:10], "ticker": d.get("ticker"),
                                    "name": _short(((d.get("instrument") or {}).get("name")) or d.get("ticker") or "", 40),
                                    "amount": d.get("amount"), "currency": d.get("currency"),
                                    "per_share": d.get("grossAmountPerShare"), "quantity": d.get("quantity")}
                                   for d in r["dividends_recent"]]},
    }
    return _clean(payload)


def _plan() -> dict | None:
    from .plan_tools import load_plan
    return load_plan()


def _savings(sp: dict) -> dict | None:
    if not sp:
        return None
    from .spending import BUCKETS
    m = sp["monthly"]
    months = list(m.index)
    get = lambda c: _r(m[c].values, 2) if c in m else [0.0] * len(months)
    bb = sp["by_bucket"]
    buckets = [b for b in BUCKETS + ["Not yet categorised"] if b in bb.columns and bb[b].abs().sum() > 0]
    card = sp["card"]
    trips = [{"id": i, "start": t["start"], "end": t["end"], "spend": t["spend"], "transactions": t["transactions"],
              "anchors": sorted(set(t["anchors"]))[:4]} for i, t in enumerate(sp["trips"])]
    return {
        "months": months, "deposits": get("Deposits"), "cashback": get("Cashback"), "refunds": get("Refunds"),
        "spending": get("spending"), "to_bank": get("To bank account"), "net_saving": get("net_saving"),
        "money_in": get("money_in"), "cfd_in": get("cfd_in"), "cfd_out": get("cfd_out"), "interest": get("Interest"),
        "dividends": get("Dividends"), "buckets": buckets, "by_bucket": {b: _r(bb[b].values, 2) for b in buckets},
        "card": [{"date": x.date, "merchant": x.merchant or "(not yet in export)", "bucket": x.bucket, "category": x.category,
                  "amount": round(float(x.spend), 2), "trip": None if pd.isna(x.trip) else int(x.trip)}
                 for x in card.itertuples()],
        "cfd": [{"date": x.date, "amount": round(float(x.amount), 2)} for x in sp["cfd"].itertuples()],
        "trips": trips,
        "merchants": [{"merchant": k, "spend": v["spend"], "count": v["count"], "bucket": v["bucket"], "last": v["last"]}
                      for k, v in sp["merchants"].head(60).to_dict("index").items()],
    }


def payload_json(payload: dict) -> str:
    return json.dumps(payload, separators=(",", ":"), allow_nan=False)


ASSETS = {  # everything the live page may load, by served name
    "app.css": "text/css", "app.js": "text/javascript", "plotly.min.js": "text/javascript",
    "phone.js": "text/javascript", "cloud.js": "text/javascript", "archivo.woff2": "font/woff2", "world_110m.json": "application/json",
}
JS_PARTS = {"/*__VIZ__*/": "viz.js", "/*__QUANT__*/": "quant.js", "/*__AGENT__*/": "agent.js"}
PLOTLY_CDN = "https://cdn.jsdelivr.net/npm/plotly.js-dist-min@2.35.2/plotly.min.js"
_assets: dict[str, tuple[tuple, bytes, str]] = {}


def asset(name: str) -> tuple[bytes, str] | None:
    """A web asset and its content hash. Re-read only when a source file changes, so edits show on the next load."""
    if name not in ASSETS:
        return None
    files = [WEB / f for f in ("app.js", *JS_PARTS.values())] if name == "app.js" \
        else [WEB / name if name in ("app.css", "phone.js", "cloud.js") else WEB / "vendor" / name]
    stamp = tuple(f.stat().st_mtime_ns for f in files)
    hit = _assets.get(name)
    if hit is None or hit[0] != stamp:
        body = files[0].read_bytes()
        if name == "app.js":
            for (mark, _), f in zip(JS_PARTS.items(), files[1:]):
                body = body.replace(mark.encode(), f.read_bytes())
        hit = _assets[name] = (stamp, body, hashlib.sha256(body).hexdigest()[:12])
    return hit[1], hit[2]


def asset_url(name: str) -> str:
    return f"/assets/{name}?v={asset(name)[1]}"


def render_app(payload: dict | None, live: bool, phone: bool = False, cloud: dict | None = None, demo: bool = False) -> str:
    """The dashboard page. live=True: a small shell that loads cached assets and data from the local server.
    Otherwise one self-contained file with the data, styles, font and scripts inside (charts need the Plotly CDN)."""
    html = (WEB / "index.html").read_text(encoding="utf-8")
    font_face = "@font-face{{font-family:Archivo;font-weight:400 800;font-stretch:75% 125%;font-display:swap;src:url({}) format('woff2')}}"
    if live:
        font = asset_url("archivo.woff2")
        head = (f'<link rel="preload" as="font" type="font/woff2" href="{font}" crossorigin>'
                f'<style>{font_face.format(font)}</style><link rel="stylesheet" href="{asset_url("app.css")}">'
                # the data request starts while the script is still loading
                f"<script>window.__REPORT__=fetch('/api/report',{{cache:'no-store'}});window.__PLAN__=fetch('/api/plan',{{cache:'no-store'}})</script>"
                f'<script defer src="{asset_url("app.js")}"></script>')
        if phone:   # the lock comes first, so it also covers the data requests
            lock = f'<script src="{asset_url("phone.js")}"></script>' if not cloud else \
                f'<meta name="cloud-url" content="{cloud["url"]}"><meta name="cloud-key" content="{cloud["key"]}"><script src="{asset_url("cloud.js")}"></script>'
            head = (lock + f'<link rel="manifest" href="/manifest.webmanifest"><link rel="apple-touch-icon" href="/icon-180.png">'
                    '<meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="Rusch-Fund">'
                    '<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">') + head
        cfg = {"plotly": asset_url("plotly.min.js"), "topo": "/assets/"}
        data, script = "null", ""
    else:
        b64 = base64.b64encode(asset("archivo.woff2")[0]).decode()
        head = f'<style>{font_face.format("data:font/woff2;base64," + b64)}\n{asset("app.css")[0].decode("utf-8")}</style>'
        cfg = {"plotly": PLOTLY_CDN, "topo": None}
        data = "null" if payload is None else payload_json(payload).replace("</", "<\\/")
        script = f'<script>{asset("app.js")[0].decode("utf-8")}</script>'
    boot = f'<script>window.__LIVE__={str(live).lower()};window.__PHONE__={str(phone).lower()};window.__CLOUD__={str(bool(cloud)).lower()};window.__DEMO__={str(demo).lower()};window.__CFG__={json.dumps(cfg)};</script>' \
           f'<script type="application/json" id="report-data">{data}</script>'
    for mark, part in (("<!--__HEAD__-->", head), ("<!--__BOOT__-->", boot), ("<!--__SCRIPT__-->", script)):
        html = html.replace(mark, part, 1)
    return html
