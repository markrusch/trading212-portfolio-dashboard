"""Test a raw hypothesis of the form "every so often, buy the N best (or worst) of a group by some measure and hold them".

Example: buy last year's single best S&P 500 share and hold it for a year.

One result a year proves little, so the test looks at it from several sides:
  - a new batch starts every month, so the outcome does not hang on the start date; the investor's own version (once a
    year) is shown year by year with the actual picks
  - the picks are compared with buying everything in the same group, which shares the same data gaps
  - and with hundreds of random picks of the same number, which shows what luck alone produces
  - every asked variation is reported, and the best one is judged against the best that random picking reaches when it
    gets as many attempts
"""
from __future__ import annotations

from pathlib import Path

import numpy as np
import pandas as pd

from . import factors as FF, strategies as ST, universes as U

SIGNALS = {"past_return": "return over the past {w}", "volatility": "price swings over the past {w}", "distance_from_high": "price against its high of the past {w}"}
COST = {"sp500": 0.003, "nasdaq100": 0.003, "tickers": 0.003, "countries": 0.0015, "industries": 0.0015}   # one way: spread, and currency fee for shares
FEE = {"countries": 0.004, "industries": 0.003}   # a year, for the funds needed to hold them
GOOD_COVER = 0.9
SIMS = 300
MAX_CELLS = 24


def clean(a: dict) -> dict:
    def ints(key, lo, hi, default, most=4):
        v = a.get(key) or default
        v = list(dict.fromkeys(int(x) for x in (v if isinstance(v, list) else [v])))
        if not 1 <= len(v) <= most or any(not lo <= x <= hi for x in v):
            raise ValueError(f"{key} needs 1 to {most} whole numbers from {lo} to {hi}, the investor's own choice first")
        return v
    unis = a.get("universes") or []
    unis = list(dict.fromkeys(unis if isinstance(unis, list) else [unis]))
    if not unis or len(unis) > 4 or not set(unis) <= set(U.LABELS):
        raise ValueError(f"universes needs 1 to 4 of: {', '.join(U.LABELS)}; the investor's own choice first")
    tick = sorted({str(t).strip().upper() for t in a.get("tickers") or [] if str(t).strip()})
    if "tickers" in unis and not 5 <= len(tick) <= 150:
        raise ValueError("universe tickers needs 5 to 150 Yahoo symbols in tickers")
    if a.get("signal") not in SIGNALS or a.get("pick") not in ("highest", "lowest"):
        raise ValueError(f"rank needs signal ({', '.join(SIGNALS)}) and pick (highest or lowest)")
    top, look, hold = ints("top", 1, 100, [1]), ints("lookback_months", 1, 60, [12]), ints("hold_months", 1, 60, [12])
    if a["signal"] == "volatility" and min(look) < 6:
        raise ValueError("volatility needs a lookback of at least 6 months")
    if len(top) * len(look) * len(hold) > MAX_CELLS:
        raise ValueError(f"at most {MAX_CELLS} combinations of top, lookback_months and hold_months per group")
    skip, month = int(a.get("skip_months") or 0), int(a.get("start_month") or 1)
    if not 0 <= skip <= 12 or not 1 <= month <= 12:
        raise ValueError("skip_months is 0 to 12 and start_month 1 to 12")
    out = {"kind": "rank", "universes": unis, "signal": a["signal"], "pick": a["pick"], "top": top, "lookback": look, "hold": hold, "skip": skip, "start_month": month}
    if "tickers" in unis:
        out["tickers"] = tick
    return out


def _span(m: int) -> str:
    return "month" if m == 1 else "year" if m == 12 else f"{m // 12} years" if m % 12 == 0 else f"{m} months"


def describe(spec: dict) -> str:
    n, h = spec["top"][0], spec["hold"][0]
    return (f"From the {U.LABELS[spec['universes'][0]]}, buy the {'one' if n == 1 else n} with the {spec['pick']} {SIGNALS[spec['signal']].format(w=_span(spec['lookback'][0]))}"
            + (f" (leaving out the last {_span(spec['skip'])})" if spec["skip"] else "") + f" and hold for {'a ' + _span(h) if h in (1, 12) else _span(h)}")


# ---------------------------------------------------------------- the machinery
class Bench:
    """One universe, prepared for many rules on the same data."""

    def __init__(self, u: U.Universe):
        self.u = u
        r, m = u.returns.to_numpy(float), u.member.to_numpy(bool)
        ok = m & np.isfinite(r)
        # what everything in the group earned, for members at the end of the month before
        prev = np.vstack([np.zeros((1, m.shape[1]), bool), m[:-1]]) & np.isfinite(r)
        n = prev.sum(axis=1)
        self.all = np.where(n >= 5, np.where(prev, r, 0).sum(axis=1) / np.maximum(n, 1), np.nan)
        # when a share stops trading, the money moves to the average of the group
        self.filled = np.where(np.isfinite(r), r, np.nan_to_num(self.all)[:, None])
        self.r, self.ok = r, ok
        self.index = u.returns.index

    def score(self, spec: dict, look: int) -> np.ndarray:
        """Higher is better; NaN where a member cannot be ranked."""
        r = pd.DataFrame(self.r)
        full = r.notna().rolling(look).sum() == look
        lvl = (1 + r.fillna(0)).cumprod()
        if spec["signal"] == "past_return":
            s = lvl / lvl.shift(look) - 1
            if look <= len(lvl):   # the first complete window has no level before it
                s.iloc[look - 1] = lvl.iloc[look - 1] - 1
        elif spec["signal"] == "volatility":
            s = r.rolling(look).std()
        else:
            s = lvl / lvl.rolling(look, min_periods=1).max() - 1
        s = s.where(full).shift(spec["skip"]).to_numpy()
        s = np.where(self.ok, s, np.nan)
        return s if spec["pick"] == "highest" else -s

    def choose(self, score: np.ndarray, top: int) -> tuple[np.ndarray, np.ndarray]:
        """The picks of every month: indices (months x top) and which months can choose at all."""
        n = np.isfinite(score).sum(axis=1)
        can = n >= max(2 * top, 5)
        return np.argsort(-np.nan_to_num(score, nan=-np.inf), axis=1, kind="stable")[:, :top], can

    def paths(self, idx: np.ndarray, can: np.ndarray, hold: int) -> np.ndarray:
        """Return of each batch in each of its months (months x hold); batch t is bought at the end of month t."""
        T = len(self.r)
        out, value, before = np.full((T, hold), np.nan), np.ones(idx.shape), 1.0
        for h in range(1, hold + 1):
            row = np.arange(T) + h
            good = can & (row < T)
            step = self.filled[np.minimum(row, T - 1)[:, None], idx]
            value = value * (1 + step)
            now = value.mean(axis=1)
            out[:, h - 1] = np.where(good, now / before - 1, np.nan)
            before = np.maximum(now, 1e-9)
        return out

    def monthly(self, batches: np.ndarray, hold: int, cost: float = 0.0) -> pd.Series:
        """Average over all batches running at the same time, once every batch slot is filled."""
        T = len(batches)
        lag = np.full((T, hold), np.nan)
        for h in range(1, hold + 1):
            b = batches[:, h - 1].copy()
            if h == 1:
                b = (1 + b) * (1 - cost) - 1
            if h == hold:
                b = (1 + b) * (1 - cost) - 1
            lag[h:, h - 1] = b[:T - h]
        full = np.isfinite(lag).all(axis=1)
        return pd.Series(np.where(full, np.where(np.isfinite(lag), lag, 0).mean(axis=1), np.nan), index=self.index).dropna()

    def rule(self, spec: dict, top: int, look: int, hold: int, cost: float = 0.0) -> pd.Series:
        idx, can = self.choose(self.score(spec, look), top)
        return self.monthly(self.paths(idx, can, hold), hold, cost)

    def group(self) -> pd.Series:
        return pd.Series(self.all, index=self.index).dropna()


def _growth(r: pd.Series) -> float:
    return float((1 + r).prod() ** (12 / len(r)) - 1) if len(r) else float("nan")


def _drawdown(r: pd.Series) -> float:
    v = (1 + r).cumprod()
    return float((v / v.cummax().clip(lower=1) - 1).min())


def _cash(cache_dir: Path) -> pd.DataFrame:
    from . import alphatest as AT
    return AT._monthly_factors(cache_dir)


def _against(y: pd.Series, x: pd.Series, rf: pd.Series) -> dict | None:
    """Yearly return beyond what the same market exposure gives."""
    rf = rf.reindex(y.index).fillna(0)
    return ST.alpha(y - rf, x - rf)


def _fast_excess(y: np.ndarray, x: np.ndarray) -> float:
    ok = np.isfinite(y) & np.isfinite(x)
    return float((y[ok] - x[ok]).mean() * 12) if ok.sum() >= 24 else np.nan


def _luck(b: Bench, spec: dict, cells: list[tuple], seed: int = 7) -> np.ndarray:
    """Yearly lead over the group for picks without any skill: simulations x cells.

    The fake ranking behaves like the real one in every other way: it changes just as slowly, because it adds up noise
    over the same number of months, and it favours the same wild shares, because the noise is scaled by each share's own
    swings. Without that, luck would look smaller than it is."""
    rng, out = np.random.default_rng(seed), np.full((SIMS, len(cells)), np.nan)
    looks = sorted({c[1] for c in cells})
    elig = {l: np.isfinite(b.score(spec, l)) for l in looks}
    T, N = b.r.shape
    scale = 1.0
    if spec["signal"] != "volatility":
        scale = pd.DataFrame(b.r).rolling(12, min_periods=min(6, looks[0])).std().bfill().fillna(0.1).to_numpy()
    most = min(max(c[0] for c in cells), N - 1)
    for s in range(SIMS):
        walk = np.vstack([np.zeros((1, N), np.float32), np.cumsum(rng.standard_normal((T + looks[-1], N), dtype=np.float32), axis=0)])
        for l in looks:
            noise = (walk[looks[-1] + 1:] - walk[looks[-1] + 1 - l:T + looks[-1] + 1 - l]) * scale
            z = np.where(elig[l], noise, -np.inf)
            part = np.argpartition(-z, most, axis=1)[:, :most]
            part = np.take_along_axis(part, np.argsort(-np.take_along_axis(z, part, 1), axis=1), 1)
            n = elig[l].sum(axis=1)
            for j, (top, look, hold) in enumerate(cells):
                if look == l:
                    y = b.monthly(b.paths(part[:, :top], n >= max(2 * top, 5), hold), hold)
                    out[s, j] = _fast_excess(y.to_numpy(), b.all[b.index.get_indexer(y.index)])
    return out


def _years(b: Bench, spec: dict, top: int, look: int, hold: int) -> dict:
    """The investor's literal version: buy once, hold, buy again. With the picks, so they can be checked."""
    idx, can = b.choose(b.score(spec, look), top)
    path = b.paths(idx, can, hold)
    allr = np.nan_to_num(b.all)
    buy_month = 12 if spec["start_month"] == 1 else spec["start_month"] - 1
    sc, names, starts = b.score(spec, look), [b.u.names[c] for c in b.u.returns.columns], []

    def run(first: int):
        rows, t = [], first
        while t < len(can):
            if can[t] and np.isfinite(path[t]).all():
                got, grp = float(np.prod(1 + path[t]) - 1), float(np.prod(1 + allr[t + 1:t + 1 + hold]) - 1)
                rows.append({"bought": str(b.index[t]), "picks": [names[i] for i in idx[t][:3]], "score": round(float(abs(sc[t][idx[t][0]])), 4), "return": round(got, 4), "group": round(grp, 4)})
            t += hold
        return rows
    firsts = [t for t in range(len(can)) if can[t]]
    if not firsts:
        return {}
    first = next((t for t in firsts if b.index[t].month == buy_month), firsts[0])
    rows = run(first)
    for k in range(hold):   # every other start month, to show how much the start date matters
        rr = run(firsts[0] + k)
        if len(rr) >= 3:
            starts.append((float(np.prod([1 + x["return"] for x in rr]) ** (12 / hold / len(rr)) - 1), float(np.prod([1 + x["group"] for x in rr]) ** (12 / hold / len(rr)) - 1)))
    if not rows:
        return {}
    ret, grp = np.array([x["return"] for x in rows]), np.array([x["group"] for x in rows])
    yrs = len(rows) * hold / 12
    return {"rows": rows[-60:], "periods": len(rows), "won": int((ret > grp).sum()), "lost_money": int((ret < 0).sum()), "worst": round(float(ret.min()), 4), "best": round(float(ret.max()), 4),
            "growth": round(float(np.prod(1 + ret) ** (1 / yrs) - 1), 4), "group_growth": round(float(np.prod(1 + grp) ** (1 / yrs) - 1), 4),
            "without_best": round(float(np.prod(1 + np.delete(ret, ret.argmax())) ** (1 / max(yrs - hold / 12, 1)) - 1), 4) if len(ret) > 3 else None,
            "starts": {"count": len(starts), "low": round(min(s[0] for s in starts), 4), "high": round(max(s[0] for s in starts), 4), "beat_group": sum(s[0] > s[1] for s in starts)} if len(starts) > 1 else None}


def _row(uni: str, cell: tuple, y: pd.Series, b: Bench, rf: pd.Series) -> dict | None:
    g = b.group()
    a = _against(y, g, rf)
    if not a:
        return None
    x = g.reindex(y.index)
    return {"universe": uni, "top": cell[0], "lookback": cell[1], "hold": cell[2], "alpha": round(a["alpha"], 4), "t": round(a["t"], 2), "beta": round(a["beta"], 2), "growth": round(_growth(y), 4),
            "group_growth": round(_growth(x), 4), "lead": round(float((y - x).mean() * 12), 4), "drawdown": round(_drawdown(y), 3), "start": str(y.index[0]), "end": str(y.index[-1])}


def _covered_from(u: U.Universe) -> pd.Period | None:
    """First month from which prices exist for nearly all real members."""
    c = u.coverage.dropna()
    low = c[c < GOOD_COVER]
    if c.empty:
        return None
    return c.index[0] if low.empty else (low.index[-1] + 1 if low.index[-1] < c.index[-1] else None)


def _broad(spec: dict, cache_dir: Path, fac: pd.DataFrame, start) -> dict | None:
    """All US shares since 1963 including every failed company: do the best tenth of the past year do better?"""
    if spec["signal"] != "past_return" or not set(spec["universes"]) & {"sp500", "nasdaq100"} or not 6 <= spec["lookback"][0] <= 18:
        return None
    from . import alphatest as AT
    try:
        d = AT._french_monthly("10_Portfolios_Prior_12_2", cache_dir)
        side = d["Hi PRIOR" if spec["pick"] == "highest" else "Lo PRIOR"]
    except Exception:
        return None
    mkt = fac["Mkt-RF"] + fac["RF"]
    out = {}
    for k, s in (("all", side), ("same_years", side[side.index >= start])):
        a = _against(s, mkt, fac["RF"])
        x = mkt.reindex(s.index).dropna()
        out[k] = {"alpha": round(a["alpha"], 4), "t": round(a["t"], 2), "growth": round(_growth(s.reindex(x.index)), 4), "market_growth": round(_growth(x), 4), "start": str(x.index[0])} if a else None
    return out


# ---------------------------------------------------------------- step 1: perfect world
def _cells(spec: dict) -> list[tuple]:
    return [(n, l, h) for n in spec["top"] for l in spec["lookback"] for h in spec["hold"]]


def perfect(spec: dict, published: int | None, cache_dir: Path) -> dict:
    fac = _cash(cache_dir)
    rf, cells, grid, luck, notes, bench = fac["RF"], _cells(spec), [], [], [], {}
    for uni in spec["universes"]:
        try:
            b = bench[uni] = Bench(U.load(uni, cache_dir, spec.get("tickers")))
        except Exception as exc:
            if uni == spec["universes"][0]:
                return {"error": f"{U.LABELS[uni]}: {exc}"}
            notes.append(f"{U.LABELS[uni]} could not be loaded")
            continue
        rows = []
        for c in cells:
            y = b.rule(spec, *c)
            row = _row(uni, c, y, b, rf) if len(y) >= 36 else None
            if row:
                rows.append((c, row))
            else:
                notes.append(f"{U.LABELS[uni]}: top {c[0]}, {c[1]} months back, {c[2]} months held has too little data")
        if not rows:
            continue
        sim = _luck(b, spec, [c for c, _ in rows])
        for j, (_, row) in enumerate(rows):
            row["beats_random"] = round(float(np.nanmean(sim[:, j] < row["lead"])), 3)
            grid.append(row)
        z = (sim - np.nanmean(sim, 0)) / np.nanstd(sim, 0)
        luck.append((z, np.array([(r["lead"] - np.nanmean(sim[:, j])) / np.nanstd(sim[:, j]) for j, (_, r) in enumerate(rows)])))
    first = (spec["universes"][0], *cells[0])
    main = next((g for g in grid if (g["universe"], g["top"], g["lookback"], g["hold"]) == first), None)
    if not main:
        return {"error": "too little data to test the main version of this rule"}
    b = bench[first[0]]
    y, g = b.rule(spec, *cells[0]), b.group()
    # how often would the best of all these variations look this good by luck alone?
    best_real, best_luck = max(float(np.nanmax(r)) for _, r in luck), np.nanmax(np.column_stack([np.nanmax(z, axis=1) for z, _ in luck]), axis=1)
    top = max(grid, key=lambda r: r["beats_random"] * 1e3 + r["t"])
    tests = {"exists": main["alpha"] > 0 and main["t"] >= 2, "beats_random": main["beats_random"] >= 0.95, "compounds": main["growth"] > main["group_growth"]}
    split = _split(y, published)
    since = _covered_from(b.u)
    out = {"stage": "perfect", "spec": spec, "description": describe(spec), "start": main["start"], "end": main["end"], "alpha": main["alpha"], "t": main["t"], "main": main, "grid": grid,
           "grid_positive": round(float(np.mean([r["alpha"] > 0 for r in grid])), 2), "best": top, "best_by_luck": round(float(np.mean(best_luck >= best_real)), 3),
           "years": _years(b, spec, *cells[0]), "before": _window(y, g, rf, None, split[0]), "later": _window(y, g, rf, split[0], None), "later_from": str(split[0]), "later_is_publication": split[1],
           "coverage": _coverage(b.u, y.index[0]), "well_covered": _window(y, g, rf, since, None) if since is not None and b.u.key in ("sp500", "nasdaq100") else None,
           "well_covered_from": str(since) if since is not None else None, "broad": _broad(spec, cache_dir, fac, y.index[0]), "notes": notes, "tests": tests, "passed": all(tests.values())}
    if first[0] in ("sp500", "nasdaq100", "industries"):
        m = ST.alpha(y - rf.reindex(y.index).fillna(0), g - rf.reindex(g.index).fillna(0), fac["MOM"])
        k = pd.concat([y - g, fac["Mkt-RF"], fac["MOM"]], axis=1, join="inner").dropna()
        if m and len(k) > 36:
            coef = np.linalg.lstsq(np.column_stack([np.ones(len(k)), k.iloc[:, 1:]]), k.iloc[:, 0], rcond=None)[0]
            out["momentum"] = {"exposure": round(float(coef[2]), 2), "alpha_without": round(m["alpha"], 4), "t_without": round(m["t"], 2)}
    return out


def _split(y: pd.Series, published: int | None) -> tuple[pd.Period, bool]:
    from . import alphatest as AT
    return AT._split(y, published)


def _window(y, g, rf, frm, to) -> dict | None:
    s = y[(y.index >= frm) if frm is not None else slice(None)]
    s = s[s.index < to] if to is not None else s
    a = _against(s, g, rf)
    return {"alpha": round(a["alpha"], 4), "t": round(a["t"], 2), "months": a["months"]} if a else None


def _coverage(u: U.Universe, start) -> dict | None:
    if u.key == "tickers":
        return {"survivors_only": True}
    c = u.coverage.dropna()
    c = c[c.index >= start]
    return {"start": round(float(c.iloc[:12].mean()), 2), "end": round(float(c.iloc[-12:].mean()), 2), "average": round(float(c.mean()), 2)} if len(c) and u.shares else None


# ---------------------------------------------------------------- step 2: real world
def _cost(spec: dict, hold: int) -> tuple[float, float]:
    uni = spec["universes"][0]
    return COST[uni], FEE.get(uni, 0.0)


def _net(b: Bench, spec: dict, cell: tuple) -> pd.Series:
    trade, fee = _cost(spec, cell[2])
    return b.rule(spec, *cell, cost=trade) - fee / 12


def _neighbours(cell: tuple) -> list[tuple]:
    n, l, h = cell
    near = [(max(1, round(n / 2)), l, h), (n * 2 if n > 1 else 3, l, h), (n, max(1, round(l * 0.5)), h), (n, min(60, round(l * 1.5)), h), (n, l, max(1, round(h * 0.5))), (n, l, min(60, round(h * 1.5)))]
    return [c for c in dict.fromkeys(near) if c != cell]


def real(spec: dict, published: int | None, cache_dir: Path, tries: int) -> dict:
    fac = _cash(cache_dir)
    b = Bench(U.load(spec["universes"][0], cache_dir, spec.get("tickers")))
    cell, rf, g = _cells(spec)[0], fac["RF"], b.group()
    us = b.u.key in ("sp500", "nasdaq100", "industries")
    index = (fac["Mkt-RF"] + fac["RF"]) if us else g     # what an index fund would have given
    y = _net(b, spec, cell)
    y = y[y.index.isin(index.dropna().index)]
    a = _against(y, index, rf)
    if not a:
        return {"error": "too little data for the real-world test"}
    split, is_pub = _split(y, published)
    later = _window(y, index, rf, split, None)
    near = [_against(_net(b, spec, c), index, rf) for c in _neighbours(cell) if spec["signal"] != "volatility" or c[1] >= 6]
    near = [n["alpha"] > 0 for n in near if n]
    since = _covered_from(b.u)
    clean_part = _window(y, index, rf, since, None) if since is not None and b.u.shares else None
    bar, x = ST.required_t(tries), index.reindex(y.index)
    trade, fee = _cost(spec, cell[2])
    tests = {"costs": a["alpha"] > 0 and a["t"] >= 2, "compounds": _growth(y) > _growth(x), "later": bool(later and later["alpha"] > 0), "settings": float(np.mean(near)) >= 0.75 if near else None,
             "clean_data": True if not b.u.shares else bool(clean_part and clean_part["alpha"] > 0), "many_tries": a["alpha"] > 0 and a["t"] >= bar}
    ok = all(v is not False for v in tests.values())
    weak = a["alpha"] > 0 and a["t"] >= 1 and tests["later"] and tests["compounds"]
    plan = max(0.0, min(ST.DECAY * a["alpha"], later["alpha"] if later else 0.0))
    return {"stage": "real", "spec": {**spec, "universes": spec["universes"][:1]}, "description": describe(spec), "start": str(y.index[0]), "end": str(y.index[-1]), "alpha": round(a["alpha"], 4),
            "t": round(a["t"], 2), "beta": round(a["beta"], 2), "te": round(a["te"], 4), "cost": round(2 * trade * 12 / cell[2] + fee, 4), "growth": round(_growth(y), 4), "index_growth": round(_growth(x), 4),
            "drawdown": round(_drawdown(y), 3), "index_drawdown": round(_drawdown(x), 3), "later": later, "later_from": str(split), "later_is_publication": is_pub,
            "clean_data": clean_part, "clean_data_from": str(since) if since is not None else None, "settings_positive": round(float(np.mean(near)), 2) if near else None, "bar_t": round(bar, 2),
            "tries": tries, "tests": tests, "plan_edge": round(plan, 4), "passed": ok, "verdict": "supported" if ok else "promising" if weak else "rejected",
            "fits_rules": {"position_if_capped_at_3pct": cell[0], "single_shares": b.u.shares, "momentum": spec["signal"] == "past_return" and spec["pick"] == "highest"}}


def edge_series(spec: dict, cache_dir: Path) -> pd.Series:
    fac = _cash(cache_dir)
    b = Bench(U.load(spec["universes"][0], cache_dir, spec.get("tickers")))
    y, g = _net(b, spec, _cells(spec)[0]), b.group()
    a = _against(y, g, fac["RF"])
    rf = fac["RF"].reindex(y.index).fillna(0)
    return ((y - rf) - a["beta"] * (g - rf)).dropna()
