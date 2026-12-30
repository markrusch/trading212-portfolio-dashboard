"""Two-step test for a strategy taken from a paper or from the investor's own idea.

  perfect  Does the effect exist at all? Long the favoured side, short the other, no costs, no delay.
  real     Could this investor earn it? Long only, after trading costs and a fund fee, judged after publication, with
           nearby versions, and against a bar that rises with every idea tried. Only runs when `perfect` passed.

Data: Kenneth French's library, US, value-weighted, monthly from 1963 or earlier (calendar rules use daily market data).
Turnover figures are rough assumptions, stated in the result.

A hypothesis that ranks shares, countries or industries and buys the best or worst few (kind "rank") is tested in rules.py.
"""
from __future__ import annotations

import io
import json
import time
import zipfile
from pathlib import Path

import numpy as np
import pandas as pd
import requests

from . import factors as FF, strategies as ST

# characteristic: (file, label, assumed turnover of the long side per year)
SORTS = {
    "size": ("Portfolios_Formed_on_ME", "market value", 0.3), "book_to_market": ("Portfolios_Formed_on_BE-ME", "book value to price", 0.4),
    "earnings_yield": ("Portfolios_Formed_on_E-P", "earnings to price", 0.5), "cashflow_yield": ("Portfolios_Formed_on_CF-P", "cash flow to price", 0.5),
    "dividend_yield": ("Portfolios_Formed_on_D-P", "dividend yield", 0.4), "profitability": ("Portfolios_Formed_on_OP", "operating profitability", 0.4),
    "investment": ("Portfolios_Formed_on_INV", "asset growth", 0.8), "accruals": ("Portfolios_Formed_on_AC", "accruals", 0.9),
    "net_issuance": ("Portfolios_Formed_on_NI", "net share issuance", 0.6), "beta": ("Portfolios_Formed_on_BETA", "market beta", 0.5),
    "variance": ("Portfolios_Formed_on_VAR", "return variance", 2.5), "residual_variance": ("Portfolios_Formed_on_RESVAR", "stock-specific variance", 2.5),
    "long_term_past_return": ("10_Portfolios_Prior_60_13", "return over the past 1 to 5 years", 1.0),
    "last_month_return": ("10_Portfolios_Prior_1_0", "return last month", 10.0),
}
INDUSTRIES = ["Agric", "Food", "Soda", "Beer", "Smoke", "Toys", "Fun", "Books", "Hshld", "Clths", "Hlth", "MedEq", "Drugs", "Chems", "Rubbr", "Txtls",
              "BldMt", "Cnstr", "Steel", "FabPr", "Mach", "ElcEq", "Autos", "Aero", "Ships", "Guns", "Gold", "Mines", "Coal", "Oil", "Util", "Telcm",
              "PerSv", "BusSv", "Hardw", "Softw", "Chips", "LabEq", "Paper", "Boxes", "Trans", "Whlsl", "Rtail", "Meals", "Banks", "Insur", "RlEst", "Fin", "Other"]
FACTORS = ["Mkt-RF", *ST.TILTS, "MOM"]
KINDS = ("rank", "timing", "sort", "industries", "calendar", "tilt")
FEE = 0.003


def _french_monthly(name: str, cache_dir: Path) -> pd.DataFrame:
    """The first (value-weighted, monthly) table of a portfolio file."""
    path = cache_dir / f"{name}_CSV.zip"
    if not path.exists() or time.time() - path.stat().st_mtime > 30 * 86400:
        r = requests.get(FF.BASE + path.name, headers={"User-Agent": "Mozilla/5.0 (portfolio-dashboard)"}, timeout=60)
        r.raise_for_status()
        path.write_bytes(r.content)
    with zipfile.ZipFile(path) as z:
        lines = z.read(z.namelist()[0]).decode("latin1").splitlines()
    start = next(i for i, l in enumerate(lines) if l.strip().startswith(","))
    rows = []
    for l in lines[start + 1:]:
        p = [x.strip() for x in l.split(",")]
        if not p[0].isdigit() or len(p[0]) != 6:
            break
        rows.append(p)
    df = pd.read_csv(io.StringIO("\n".join(",".join(r) for r in rows)), header=None, index_col=0)
    df.columns = [h.strip() for h in lines[start].split(",")[1:]][:df.shape[1]]
    df.index = pd.PeriodIndex([f"{str(i)[:4]}-{str(i)[4:]}" for i in df.index], freq="M")
    return df.astype(float).where(lambda x: x > -99) / 100


def _monthly_factors(cache_dir: Path) -> pd.DataFrame:
    d = FF.load_factors("US", cache_dir).dropna()
    return (1 + d).groupby(d.index.to_period("M")).prod() - 1


# ---------------------------------------------------------------- the strategy description
def clean_spec(a: dict) -> dict:
    """Validate what the agent asks for. Raises ValueError with a reason it can act on."""
    kind = a.get("kind")
    if kind == "rank":
        from . import rules
        return rules.clean(a)
    if kind == "timing":
        look, hold, lim = int(a.get("signal_months") or 0), int(a.get("hold_for") or 1), float(a.get("threshold_pct") or 0)
        if a.get("when") not in ("return_below", "return_above", "price_below_average", "price_above_average") or not 1 <= look <= 60 or not 1 <= hold <= 36 or not -60 <= lim <= 100:
            raise ValueError("timing needs when (return_below, return_above, price_below_average, price_above_average), signal_months 1 to 60, threshold_pct -60 to 100 and hold_for 1 to 36 months")
        return {"kind": kind, "when": a["when"], "months": look, "threshold": lim, "hold": hold}
    if kind == "sort":
        if a.get("characteristic") not in SORTS or a.get("long_side") not in ("low", "high"):
            raise ValueError(f"sort needs characteristic ({', '.join(SORTS)}) and long_side (low or high)")
        if a["characteristic"] in ("last_month_return", "long_term_past_return") and a["long_side"] == "high":
            raise ValueError("to test buying past winners use kind rank with signal past_return")
        return {"kind": kind, "characteristic": a["characteristic"], "long_side": a["long_side"]}
    if kind == "industries":
        lo, sh = sorted(set(a.get("industries_long") or [])), sorted(set(a.get("industries_short") or []))
        if not lo or len(lo) > 12 or set(lo) & set(sh) or not set(lo + sh) <= set(INDUSTRIES):
            raise ValueError(f"industries_long needs 1 to 12 of: {', '.join(INDUSTRIES)}; industries_short may be empty and must not overlap")
        return {"kind": kind, "long": lo, "short": sh}
    if kind == "calendar":
        months = sorted({int(m) for m in a.get("months") or []})
        last, first = int(a.get("last_days") or 0), int(a.get("first_days") or 0)
        if months and all(1 <= m <= 12 for m in months) and len(months) < 12 and not (last or first):
            return {"kind": kind, "months": months}
        if not months and 0 <= last <= 8 and 0 <= first <= 8 and last + first:
            return {"kind": kind, "last_days": last, "first_days": first}
        raise ValueError("calendar needs either months (1-12, not all) or last_days/first_days (0-8 trading days around the turn of the month)")
    if kind == "tilt":
        t = {k: float(a.get(n) or 0) for k, n in zip(ST.TILTS, ("size_tilt", "value_tilt", "profitability_tilt", "investment_tilt"))}
        if not any(t.values()) or any(not 0 <= v <= 0.7 for v in t.values()):
            raise ValueError("tilt needs at least one tilt between 0 and 0.7")
        return {"kind": kind, "tilts": t}
    raise ValueError(f"kind must be one of {', '.join(KINDS)}")


def signature(spec: dict) -> str:
    return "alphatest:" + json.dumps(spec, sort_keys=True)


def describe(spec: dict) -> str:
    if spec["kind"] == "rank":
        from . import rules
        return rules.describe(spec)
    if spec["kind"] == "timing":
        cond = (f"its return over the past {spec['months']} months was {'below' if spec['when'] == 'return_below' else 'above'} {spec['threshold']:g}%" if spec["when"].startswith("return")
                else f"its price is more than {spec['threshold']:g}% {'below' if 'below' in spec['when'] else 'above'} its {spec['months']}-month average")
        return f"Hold the US market for {spec['hold']} month{'s' if spec['hold'] > 1 else ''} after {cond}, otherwise cash"
    if spec["kind"] == "sort":
        return f"US shares with {'low' if spec['long_side'] == 'low' else 'high'} {SORTS[spec['characteristic']][1]}: the {'lowest' if spec['long_side'] == 'low' else 'highest'} fifth against the opposite fifth"
    if spec["kind"] == "industries":
        return f"US industries {', '.join(spec['long'])} against {', '.join(spec['short']) or 'the market'}"
    if spec["kind"] == "calendar":
        return (f"Hold the US market only in months {', '.join(map(str, spec['months']))}" if spec.get("months")
                else f"Hold the US market only on the last {spec['last_days']} and first {spec['first_days']} trading days of a month")
    return "A tilt to " + ", ".join(f"{FF.FACTOR_LABELS[k].split(' (')[0].lower()} {v:g}" for k, v in spec["tilts"].items() if v)


# ---------------------------------------------------------------- returns
def _side(df: pd.DataFrame, side: str, share: int) -> pd.Series:
    """Average return of the lowest or highest 10, 20 or 40 percent of shares."""
    if any("PRIOR" in c for c in df.columns):
        dec = [c for c in df.columns if "PRIOR" in c]
    else:
        dec = ["Lo 10", *[f"Dec {i}" if f"Dec {i}" in df.columns else f"{i}-Dec" for i in range(2, 10)], "Hi 10"]
    if share == 20 and "Lo 20" in df.columns:
        return df["Lo 20" if side == "low" else "Hi 20"]
    n = share // 10
    return df[dec[:n] if side == "low" else dec[-n:]].mean(axis=1, skipna=False)


def _calendar(spec: dict, cache_dir: Path, delay: int = 0) -> tuple[pd.Series, pd.Series]:
    """Monthly excess return of holding the market only on chosen days, and the number of switches per month."""
    d = FF.load_factors("US", cache_dir)["Mkt-RF"].dropna()
    per = d.index.to_period("M")
    if spec.get("months"):
        on = pd.Series(np.isin(d.index.month, spec["months"]).astype(float), index=d.index)
    else:
        k = d.groupby(per).cumcount()
        left = d.groupby(per).cumcount(ascending=False)
        on = ((k < spec["first_days"]) | (left < spec["last_days"])).astype(float)
    on = on.shift(delay).fillna(0.0)
    return (1 + d * on).groupby(per).prod() - 1, on.diff().abs().fillna(0).groupby(per).sum()


def _timing(spec: dict, fac: pd.DataFrame) -> tuple[pd.Series, pd.Series]:
    """Monthly excess return of holding the market only after the signal, and the number of switches per month."""
    r = fac["Mkt-RF"] + fac["RF"]
    lvl, k, lim = (1 + r).cumprod(), spec["months"], spec["threshold"] / 100
    x = lvl / lvl.shift(k) - 1 if spec["when"].startswith("return") else lvl / lvl.rolling(k).mean() - 1
    hit = x < lim if spec["when"] == "return_below" else x > lim if spec["when"] == "return_above" else x < -lim if spec["when"] == "price_below_average" else x > lim
    on = hit.astype(float).rolling(spec["hold"], min_periods=1).max().shift(1)[x.first_valid_index():].dropna()
    return (fac["Mkt-RF"].reindex(on.index) * on), on.diff().abs().fillna(0)


def _neighbours(spec: dict) -> list[dict]:
    if spec["kind"] == "timing":
        lim = spec["threshold"]
        near = [{**spec, "months": max(1, round(spec["months"] * m))} for m in (0.5, 1.5)] + [{**spec, "hold": max(1, round(spec["hold"] * m))} for m in (0.5, 2)]
        near += [{**spec, "threshold": lim + d} for d in ((-abs(lim) * 0.3, abs(lim) * 0.3) if lim else (2, 5))]
        return [n for n in near if n != spec]
    if spec["kind"] == "sort":
        return [{**spec, "share": 10}, {**spec, "share": 40}]
    if spec["kind"] == "industries":
        return [{**spec, "long": [x for x in spec["long"] if x != out]} for out in spec["long"]] if len(spec["long"]) > 1 else []
    if spec["kind"] == "calendar":
        if spec.get("months"):
            return [{**spec, "months": sorted((m - 1 + s) % 12 + 1 for m in spec["months"])} for s in (-1, 1)]
        return [{**spec, "last_days": max(0, spec["last_days"] + a), "first_days": max(0, spec["first_days"] + b)} for a, b in ((1, 0), (-1, 0), (0, 1), (0, -1))
                if max(0, spec["last_days"] + a) + max(0, spec["first_days"] + b) > 0]
    return [{**spec, "tilts": {k: v * m for k, v in spec["tilts"].items()}} for m in (0.6, 1.4)]


def _returns(spec: dict, stage: str, cache_dir: Path, fac: pd.DataFrame) -> tuple[pd.Series, float]:
    """Monthly excess return of the strategy, and the yearly cost that was deducted."""
    real = stage == "real"
    k = spec["kind"]
    if k == "sort":
        file, _, turn = SORTS[spec["characteristic"]]
        df = _french_monthly(file, cache_dir)
        share = spec.get("share", 20)
        lo = _side(df, spec["long_side"], share)
        if not real:
            return (lo - _side(df, "high" if spec["long_side"] == "low" else "low", share)).dropna(), 0.0
        cost = FEE + 2 * turn * ST.TRADE_COST
        return (lo - fac["RF"]).dropna() - cost / 12, cost
    if k == "industries":
        df = _french_monthly("49_Industry_Portfolios", cache_dir)
        lo = df[spec["long"]].mean(axis=1, skipna=False)
        if not real:
            return (lo - (df[spec["short"]].mean(axis=1, skipna=False) if spec["short"] else fac["RF"])).dropna(), 0.0
        cost = FEE + 2 * 0.4 * ST.TRADE_COST
        return (lo - fac["RF"]).dropna() - cost / 12, cost
    if k == "calendar":
        y, switches = _calendar(spec, cache_dir, 1 if real and not spec.get("months") else 0)
        cost = switches * ST.TRADE_COST if real else switches * 0
        return y - cost, float(cost.mean() * 12)
    if k == "timing":
        y, switches = _timing(spec, fac)
        cost = switches * ST.TRADE_COST if real else switches * 0
        return y - cost, float(cost.mean() * 12)
    y = sum(fac[f] * v for f, v in spec["tilts"].items())
    cost = ST.TILT_DRAG if real else 0.0
    return y - cost / 12, cost


def edge_series(spec: dict, cache_dir: Path) -> pd.Series:
    """The long-only edge over the market at equal exposure, after costs. Used to check whether a fund carries it."""
    if spec["kind"] == "rank":
        from . import rules
        return rules.edge_series(spec, cache_dir)
    fac = _monthly_factors(cache_dir)
    y, _ = _returns(spec, "real", cache_dir, fac)
    a = ST.alpha(y, fac["Mkt-RF"])
    return (y - a["beta"] * fac["Mkt-RF"]).dropna()


# ---------------------------------------------------------------- the two tests
def _part(y, x, frm=None, to=None):
    s = y[(y.index >= frm) if frm is not None else slice(None)]
    s = s[s.index < to] if to is not None else s
    a = ST.alpha(s, *x)
    return {k: round(a[k], 4) for k in ("alpha", "t", "months")} if a else None


def _split(y: pd.Series, published: int | None) -> tuple[pd.Period, bool]:
    if published:
        p = pd.Period(f"{published + 1}-01", "M")
        if (y.index >= p).sum() >= 60:
            return p, True
    return y.index[len(y) // 2], False


def perfect(spec: dict, published: int | None, cache_dir: Path) -> dict:
    if spec["kind"] == "rank":
        from . import rules
        return rules.perfect(spec, published, cache_dir)
    fac = _monthly_factors(cache_dir)
    y, _ = _returns(spec, "perfect", cache_dir, fac)
    mkt, known = fac["Mkt-RF"], [fac[f] for f in FACTORS]
    a, k, m = ST.alpha(y, mkt), ST.alpha(y, *known), ST.alpha(y, mkt, fac["MOM"])
    if not a or not k or not m:
        return {"error": "too little data to test this"}
    split, is_pub = _split(y, published)
    tests = {"exists": a["alpha"] > 0 and a["t"] >= 2, "not_momentum": m["alpha"] > 0 and m["t"] >= 1.5}
    z = pd.concat([y, *known], axis=1, join="inner").dropna()
    b = np.linalg.lstsq(np.column_stack([np.ones(len(z)), z.iloc[:, 1:]]), z.iloc[:, 0], rcond=None)[0][1:]
    out = {"stage": "perfect", "spec": spec, "description": describe(spec), "start": str(y.index[0]), "end": str(y.index[-1]), "alpha": round(a["alpha"], 4), "t": round(a["t"], 2),
           "alpha_beyond_known": round(k["alpha"], 4), "t_beyond_known": round(k["t"], 2), "alpha_ex_momentum": round(m["alpha"], 4), "t_ex_momentum": round(m["t"], 2),
           "known_exposures": {f: round(float(v), 2) for f, v in zip(FACTORS, b)}, "before": _part(y, [mkt], None, split), "later": _part(y, [mkt], split),
           "later_from": str(split), "later_is_publication": is_pub, "tests": tests, "passed": all(tests.values()), "is_new": k["alpha"] > 0 and k["t"] >= 2}
    if spec["kind"] == "timing":
        on, sw = _timing(spec, fac)
        held = float((on != 0).mean())
        full = mkt.reindex(on.index)
        out["timing"] = {"share_of_time_held": round(held, 3), "times_bought": int(round(sw.sum() / 2)), "average_month_held": round(float(full[on != 0].mean()), 4) if held else None,
                         "average_month_not_held": round(float(full[on == 0].mean()), 4) if held < 1 else None}
    if spec["kind"] == "sort":
        df = _french_monthly(SORTS[spec["characteristic"]][0], cache_dir)
        cols = ["Lo 20", "Qnt 2", "Qnt 3", "Qnt 4", "Hi 20"]
        if all(c in df.columns for c in cols):
            out["average_return_low_to_high"] = [round(float(df[c].mean() * 12), 4) for c in cols]
    return out


def real(spec: dict, published: int | None, cache_dir: Path, tries: int) -> dict:
    if spec["kind"] == "rank":
        from . import rules
        return rules.real(spec, published, cache_dir, tries)
    fac = _monthly_factors(cache_dir)
    y, cost = _returns(spec, "real", cache_dir, fac)
    mkt = fac["Mkt-RF"]
    a = ST.alpha(y, mkt)
    split, is_pub = _split(y, published)
    later = _part(y, [mkt], split)
    near = [ST.alpha(_returns(n, "real", cache_dir, fac)[0], mkt) for n in _neighbours(spec)]
    near = [n["alpha"] > 0 for n in near if n]
    bar = ST.required_t(tries)
    tests = {"costs": a["alpha"] > 0 and a["t"] >= 2, "later": bool(later and later["alpha"] > 0),
             "settings": None if not near else float(np.mean(near)) >= 0.75, "many_tries": a["alpha"] > 0 and a["t"] >= bar}
    ok = all(v is not False for v in tests.values())
    weak = a["alpha"] > 0 and a["t"] >= 1 and tests["later"] and tests["settings"] is not False
    plan = max(0.0, min(ST.DECAY * a["alpha"], later["alpha"] if later else 0.0))
    return {"stage": "real", "spec": spec, "description": describe(spec), "start": str(y.index[0]), "end": str(y.index[-1]), "alpha": round(a["alpha"], 4), "t": round(a["t"], 2), "beta": round(a["beta"], 2),
            "te": round(a["te"], 4), "cost": round(cost, 4), "later": later, "later_from": str(split), "later_is_publication": is_pub,
            "settings_positive": round(float(np.mean(near)), 2) if near else None, "bar_t": round(bar, 2), "tries": tries, "tests": tests,
            "plan_edge": round(plan, 4), "passed": ok, "verdict": "supported" if ok else "promising" if weak else "rejected"}
