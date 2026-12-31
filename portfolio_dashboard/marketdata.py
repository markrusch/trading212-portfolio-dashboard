"""Yahoo Finance prices, FX conversion, symbol matching and security metadata."""
from __future__ import annotations

import json
import warnings
from pathlib import Path

import numpy as np
import pandas as pd
import yfinance as yf

warnings.filterwarnings("ignore", category=FutureWarning)

# Trading 212 exchange suffix (last lowercase letter before _EQ) -> Yahoo suffix
T212_SUFFIX = {"l": ".L", "d": ".DE", "a": ".AS", "p": ".PA", "m": ".MI", "e": ".MC",
               "s": ".SW", "z": ".SW", "b": ".BR", "v": ".VI", "k": ".CO", "o": ".OL",
               "h": ".HE", "f": ".F", "t": ".TO"}
# Saxo symbols end in the exchange code (IWDA:xams)
MIC_SUFFIX = {"xams": ".AS", "xetr": ".DE", "xfra": ".F", "xlon": ".L", "xpar": ".PA", "xmil": ".MI", "xmce": ".MC", "xmad": ".MC",
              "xbru": ".BR", "xswx": ".SW", "xvtx": ".SW", "xcse": ".CO", "xome": ".ST", "xsto": ".ST", "xosl": ".OL", "xhel": ".HE",
              "xwbo": ".VI", "xlis": ".LS", "xtse": ".TO", "xnas": "", "xnys": "", "arcx": "", "bats": "", "xase": ""}
T212_COUNTRY = {"US": "", "CA": ".TO", "GB": ".L", "DE": ".DE", "NL": ".AS", "FR": ".PA"}

# Yahoo reports minor units with lowercase letters; Trading 212 uses e.g. GBX.
MINOR_UNITS = {"GBp": ("GBP", 100), "GBX": ("GBP", 100), "ZAc": ("ZAR", 100), "ZAC": ("ZAR", 100),
               "ILA": ("ILS", 100), "ILX": ("ILS", 100)}


def norm_ccy(ccy: str | None) -> str:
    if not ccy:
        return ""
    return {"GBp": "GBX", "ZAc": "ZAC", "ILA": "ILX"}.get(ccy, ccy.upper())


def _candidates(t212_ticker: str, isin: str | None) -> list[str]:
    base = t212_ticker[:-3] if t212_ticker.endswith("_EQ") else t212_ticker
    out: list[str] = []
    if ":" in base:
        sym, mic = base.rsplit(":", 1)
        if mic.lower() in MIC_SUFFIX:
            out.append(sym.upper().replace(".", "-").replace("/", "-") + MIC_SUFFIX[mic.lower()])
    elif "_" in base:
        sym, country = base.rsplit("_", 1)
        if country in T212_COUNTRY:
            sym = sym.replace(".", "-") if country == "US" else sym  # BRK.B -> BRK-B
            out.append(sym + T212_COUNTRY[country])
    elif base and base[-1].islower() and base[-1] in T212_SUFFIX:
        out.append(base[:-1] + T212_SUFFIX[base[-1]])
    if isin:
        try:
            for q in yf.Search(isin, max_results=8, news_count=0).quotes:
                if q.get("symbol") and q["symbol"] not in out:
                    out.append(q["symbol"])
        except Exception:
            pass
    return out


def _quote(symbol: str) -> tuple[float | None, str]:
    try:
        fi = yf.Ticker(symbol).fast_info
        return float(fi["last_price"]), fi["currency"] or ""
    except Exception:
        return None, ""


def resolve_symbols(positions: list[dict], cache_file: Path, overrides: dict[str, str]) -> dict[str, dict]:
    """Map each Trading 212 ticker to a Yahoo symbol, verified on currency and price."""
    cache = json.loads(cache_file.read_text(encoding="utf-8")) if cache_file.exists() else {}
    for p in positions:
        t = p["ticker"]
        if t in overrides:
            if cache.get(t, {}).get("symbol") != overrides[t]:
                _, ccy = _quote(overrides[t])
                cache[t] = {"symbol": overrides[t], "currency": ccy, "verified": True}
            continue
        if t in cache and cache[t].get("symbol"):
            continue
        target_ccy, target_px = norm_ccy(p.get("currency")), p.get("current_price")
        best, fallback = None, None
        for cand in _candidates(t, p.get("isin")):
            px, ccy = _quote(cand)
            if px is None or not np.isfinite(px):
                continue
            fallback = fallback or {"symbol": cand, "currency": ccy, "verified": False}
            ccy_ok = not target_ccy or norm_ccy(ccy) == target_ccy
            px_ok = not target_px or abs(px / target_px - 1) < 0.12
            if ccy_ok and px_ok:
                best = {"symbol": cand, "currency": ccy, "verified": True}
                break
        cache[t] = best or fallback or {"symbol": None, "currency": "", "verified": False}
    cache_file.write_text(json.dumps(cache, indent=2), encoding="utf-8")
    return cache


def clean_prices(px: pd.DataFrame, floor: float = 0.08, scale: float = 10.0) -> tuple[pd.DataFrame, list[str]]:
    """Remove one-day spikes that fully revert the next day (bad ticks in Yahoo data).

    A spike must exceed max(floor, scale x the instrument's median daily move), so genuinely
    volatile stocks keep their real swings."""
    px = px.copy()
    fixed = []
    for col in px.columns:
        s = px[col].dropna()
        typical = s.pct_change().abs().median()
        jump = max(floor, scale * typical) if np.isfinite(typical) else floor
        for _ in range(5):
            r = s.pct_change()
            nxt = r.shift(-1)
            bad = (r.abs() > jump) & (np.sign(r) != np.sign(nxt)) & \
                  (((1 + r) * (1 + nxt) - 1).abs() < r.abs() / 3)
            if not bad.any():
                break
            fixed += [f"{col} {d:%d %b %Y}" for d in bad[bad].index]
            s = s[~bad]
        px[col] = s.reindex(px.index)
    return px, fixed


def download_prices(symbols: list[str], years: int, adjusted: bool = True) -> pd.DataFrame:
    """Daily closes. adjusted=True: total-return (dividends reinvested); False: split-adjusted close only."""
    symbols = sorted({s for s in symbols if s})
    if not symbols:
        return pd.DataFrame()
    data = yf.download(symbols, period=f"{years}y", auto_adjust=False, progress=False, threads=True)
    field = "Adj Close" if adjusted else "Close"
    close = data[field] if isinstance(data.columns, pd.MultiIndex) else data[[field]].rename(columns={field: symbols[0]})
    close.index = pd.to_datetime(close.index).tz_localize(None).normalize()
    close, fixed = clean_prices(close.sort_index().dropna(axis=1, how="all"))
    close.attrs["cleaned"] = fixed
    return close


def fx_series(currencies: set[str], base: str, years: int) -> dict[str, pd.Series]:
    """Daily rate converting 1 unit of each (possibly minor-unit) currency into `base`."""
    majors = {}
    for c in currencies:
        major, div = MINOR_UNITS.get(c, (c.upper(), 1))
        majors[c] = (major, div)
    needed = sorted({m for m, _ in majors.values() if m != base})
    raw = download_prices([f"{m}{base}=X" for m in needed], years) if needed else pd.DataFrame()
    out = {}
    for c, (major, div) in majors.items():
        if major == base:
            out[c] = pd.Series(1.0 / div, index=raw.index if not raw.empty else pd.DatetimeIndex([]))
        else:
            out[c] = raw[f"{major}{base}=X"] / div
    return out


def to_base_currency(prices: pd.DataFrame, sym_ccy: dict[str, str], base: str, years: int) -> pd.DataFrame:
    fx = fx_series({sym_ccy[s] for s in prices.columns}, base, years)
    idx = pd.bdate_range(prices.index.min(), prices.index.max())
    px = prices.reindex(idx).ffill(limit=5)
    out = {}
    for s in px.columns:
        rate = fx[sym_ccy[s]]
        rate = rate.reindex(idx).ffill().bfill() if len(rate) else pd.Series(1.0, index=idx)
        out[s] = px[s] * rate
    return pd.DataFrame(out)


def security_info(symbols: list[str], cache_file: Path, max_age_days: int = 30) -> dict[str, dict]:
    """Country / sector / name / type per Yahoo symbol, cached for a month."""
    import time
    cache = json.loads(cache_file.read_text(encoding="utf-8")) if cache_file.exists() else {}
    now = time.time()
    for s in symbols:
        if not s or (s in cache and now - cache[s].get("_ts", 0) < max_age_days * 86400):
            continue
        rec = {"_ts": now}
        try:
            info = yf.Ticker(s).info or {}
            rec.update({k: info.get(k) for k in ("country", "sector", "industry", "quoteType",
                                                  "longName", "shortName", "currency")})
        except Exception:
            pass
        if rec.get("quoteType") == "ETF":
            try:
                sw = yf.Ticker(s).funds_data.sector_weightings
                rec["sector_weights"] = {k: float(v) for k, v in (sw or {}).items() if v}
            except Exception:
                pass
        cache[s] = rec
    cache_file.write_text(json.dumps(cache, indent=2), encoding="utf-8")
    return cache
