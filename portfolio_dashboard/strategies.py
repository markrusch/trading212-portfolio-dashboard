"""Strategy lab: investment strategies that start from an economic reason and then have to survive hard tests.

Every strategy states why the return should exist, who is on the other side and what would prove it wrong. Its rule and
settings are fixed in advance, not fitted. It is then simulated on decades of daily Fama-French factor returns, after
costs, and judged on six tests:

  edge         alpha against a fair rival is positive with t >= 2 (Newey-West, monthly)
  later        alpha is positive in data the idea's authors had not seen (after publication, or the later half)
  regions      alpha is positive in at least two of three regions (Developed, US, Europe)
  settings     alpha stays positive for at least 80% of nearby settings
  not_momentum alpha is still positive after controlling for the momentum factor
  many_tries   t clears a bar that rises with the number of strategies tried, including every one the agent tried

The rival matters: alpha is what remains after giving the rival the same market exposure, so a strategy earns nothing
for simply holding more or less of the market. Everything is long-only and unleveraged. Taxes are ignored.
"""
from __future__ import annotations

import json
import time
from pathlib import Path
from statistics import NormalDist

import numpy as np
import pandas as pd

from . import factors as FF

TD = 252
TILTS = ["SMB", "HML", "RMW", "CMA"]     # momentum is a control, never a building block
REGIONS = ["Developed", "US", "Europe"]
TILT_DRAG = 0.004        # per year: extra fund fee (~0.2%) plus trading inside the fund (~0.2%); French factors are gross
TRADE_COST = 0.0015      # one-way, per euro traded, when a rule changes exposure
DECAY = 0.5              # planning haircut; McLean & Pontiff (2016) find premiums ~58% lower after publication
MIN_MONTHS = 96

STRATEGIES = [
    {"id": "quality_value", "name": "Cheap and profitable", "kind": "tilt", "since": 2013,
     "tilts": {"HML": 0.35, "RMW": 0.35},
     "logic": "Cheap companies are often cheap for a reason. Requiring profitability removes many value traps, and the two "
              "tilts tend to disappoint at different times, so together they are easier to hold.",
     "other_side": "Investors who overpay for exciting growth stories, and those who avoid dull or troubled-looking companies.",
     "persists": "The payoff is slow. Professional managers can be fired after a few poor years, so few can wait for it.",
     "rule": "Hold the market with a 0.35 tilt to value and a 0.35 tilt to profitability, through low-cost funds.",
     "kill": "Drop it if the funds' measured value and profitability loadings fall below half the target for two years.",
     "source": "Novy-Marx (2013), The Other Side of Value",
     "nearby": [{"tilts": {"HML": a, "RMW": b}} for a, b in ((0.2, 0.35), (0.35, 0.2), (0.5, 0.35), (0.35, 0.5), (0.2, 0.2), (0.5, 0.5))]},
    {"id": "small_value_quality", "name": "Small value without the junk", "kind": "tilt", "since": 2018,
     "tilts": {"SMB": 0.5, "HML": 0.35, "RMW": 0.2},
     "logic": "Mispricing should be largest where few analysts look and trading is costly: small, cheap companies. Small "
              "caps also contain many unprofitable firms, so a quality screen is part of the idea.",
     "other_side": "Large institutions that cannot buy enough of a small company, and buyers of lottery-like small caps.",
     "persists": "Limited capacity keeps big money out. The price is higher volatility and long dry spells.",
     "rule": "Hold the market with tilts of 0.5 to small, 0.35 to value and 0.2 to profitability.",
     "kill": "Drop it if fund costs rise above 0.6% a year or the profitability loading turns clearly negative.",
     "source": "Asness, Frazzini, Israel, Moskowitz & Pedersen (2018), Size Matters, If You Control Your Junk",
     "nearby": [{"tilts": {"SMB": a, "HML": b, "RMW": c}} for a, b, c in
                ((0.3, 0.35, 0.2), (0.7, 0.35, 0.2), (0.5, 0.2, 0.2), (0.5, 0.5, 0.2), (0.5, 0.35, 0.0), (0.5, 0.35, 0.35))]},
    {"id": "balanced_premia", "name": "Four premiums, equal risk", "kind": "balanced", "since": 2015, "budget": 0.8, "window": 3,
     "logic": "Nobody knows which premium will pay next. Giving each one the same risk avoids a hidden bet on the most "
              "volatile factor and shortens the bad stretches.",
     "other_side": "The same investors as for each single premium; the gain here comes from spreading, not from forecasting.",
     "persists": "It needs no forecast. It stops working only if the premiums disappear or start failing together.",
     "rule": "Split a total tilt of 0.8 over size, value, profitability and investment, in inverse proportion to three-year volatility. Update monthly.",
     "kill": "Drop it if the average correlation between the four premiums stays above 0.5 for three years.",
     "source": "Fama & French (2015), A Five-Factor Asset Pricing Model",
     "nearby": [{"budget": b, "window": w} for b, w in ((0.5, 3), (1.0, 3), (0.8, 1), (0.8, 2), (0.8, 5))]},
    {"id": "contrarian_premia", "name": "Lean into unloved premiums", "kind": "contrarian", "since": 2016, "budget": 0.8, "window": 5,
     "logic": "A factor that has lagged for five years has often become cheap relative to its history. If prices overreact, "
              "the laggards should do better from there.",
     "other_side": "Investors who sell a style after it disappoints and move to the last winner.",
     "persists": "Buying what has just hurt is uncomfortable. But price falls alone do not prove something is cheap.",
     "rule": "Each month put the full 0.8 tilt in the two factors with the worst five-year return. The rival holds all four equally.",
     "kill": "Do not use it unless it beats the simple equal split; timing has to earn its extra trading.",
     "source": "De Bondt & Thaler (1985); Arnott et al. (2016); sceptical view in Asness (2016), The Siren Song of Factor Timing",
     "nearby": [{"budget": 0.8, "window": w} for w in (3, 4, 6, 7)] + [{"budget": 0.5, "window": 5}]},
    {"id": "calm_markets", "name": "Less equity in rough markets", "kind": "vol", "since": 2017, "target": 0.12, "window": 63,
     "logic": "Volatility is persistent: rough months follow rough months. Expected return does not rise as reliably, so risk "
              "taken in rough markets has been paid less per unit.",
     "other_side": "Investors who hold a constant amount of equity and accept much more risk at some times than others.",
     "persists": "Many institutions cannot vary their equity share. A sharp rebound straight after a crash is the main danger.",
     "rule": "Each month hold 12% divided by the last quarter's volatility in equities, at most 100%, and the rest in cash.",
     "kill": "Drop it if trading costs exceed 0.3% a year or it misses two full rebounds in a row.",
     "source": "Moreira & Muir (2017), Volatility-Managed Portfolios; challenged by Cederburg et al. (2020)",
     "nearby": [{"target": t, "window": w} for t, w in ((0.10, 63), (0.15, 63), (0.12, 21), (0.12, 42), (0.12, 126), (0.12, 252))]},
    {"id": "dip_reserve", "name": "Keep cash to buy the dip", "kind": "dip", "since": None, "reserve": 0.2, "steps": (0.1, 0.2, 0.3),
     "logic": "After a large fall, prices are lower relative to long-run earnings, so expected returns should be higher. A "
              "written plan also prevents freezing in a crash.",
     "other_side": "Forced and frightened sellers in a crash.",
     "persists": "Buying in a crash is hard. But the reserve misses the equity premium while it waits, often for years.",
     "rule": "Hold 80% equities. Invest a third of the reserve at each of -10%, -20% and -30%, and rebuild it at a new high.",
     "kill": "Do not use it unless it beats simply holding the same average amount of equity.",
     "source": "Common practice; no published rule, so the later half of the data is the check",
     "nearby": [{"reserve": r, "steps": s} for r, s in ((0.1, (0.1, 0.2, 0.3)), (0.3, (0.1, 0.2, 0.3)), (0.2, (0.05, 0.1, 0.15)),
                                                        (0.2, (0.15, 0.25, 0.35)), (0.2, (0.2, 0.3, 0.4)))]},
    {"id": "shock_balance", "name": "Balance growth and inflation shocks", "kind": "assets", "since": None,
     "weights": {"BOND": 0.25, "GOLD": 0.15},
     "logic": "Shares suffer from both recessions and inflation. Government bonds usually help in a recession and gold has "
              "often held up when inflation or distrust hurts bonds, so each covers a different failure.",
     "other_side": "Nobody has to lose: this is diversification, not mispricing. The price is lower return in strong share markets.",
     "persists": "The causes of the shocks differ. 2022 showed that shares and bonds can still fall together.",
     "rule": "Hold 60% equities, 25% intermediate government bonds and 15% gold, kept in balance.",
     "kill": "Rethink it if bonds and shares stay positively correlated for three years and gold does not offset it.",
     "source": "Diversification across economic regimes; Baur & Lucey (2010) on gold",
     "nearby": [{"weights": {"BOND": b, "GOLD": g}} for b, g in ((0.2, 0.1), (0.3, 0.2), (0.4, 0.0), (0.0, 0.25), (0.15, 0.15), (0.35, 0.1))]},
]


# ---------------------------------------------------------------- data
def load_assets(cache_dir: Path, max_age_days: int = 7) -> pd.DataFrame | None:
    """Daily USD returns of US intermediate Treasuries (IEF) and gold (GLD), the longest clean fund histories."""
    path = cache_dir / "strategy_assets.csv"
    if not path.exists() or time.time() - path.stat().st_mtime > max_age_days * 86400:
        try:
            import yfinance as yf
            px = yf.download(["IEF", "GLD"], start="2004-11-01", auto_adjust=True, progress=False)["Close"].dropna()
            if len(px) > 1000:
                px.rename(columns={"IEF": "BOND", "GLD": "GOLD"})[["BOND", "GOLD"]].pct_change().dropna().to_csv(path)
        except Exception:
            pass
    return pd.read_csv(path, index_col=0, parse_dates=True) if path.exists() else None


def load_regions(cache_dir: Path) -> dict[str, pd.DataFrame]:
    out = {}
    for region in REGIONS:
        try:
            out[region] = FF.load_factors(region, cache_dir).dropna()
        except Exception:
            continue
    return out


# ---------------------------------------------------------------- simulation (daily, decisions use earlier data only)
def _hold_monthly(signal: pd.DataFrame | pd.Series):
    """Value at each month-end, applied from the first trading day of the next month."""
    per = signal.index.to_period("M")
    last = signal.groupby(per).last().shift(1)
    out = last.reindex(per)
    out.index = signal.index
    return out


def _tilt_weights(spec: dict, fac: pd.DataFrame) -> pd.DataFrame:
    kind = spec["kind"]
    if kind == "balanced":
        vol = fac[TILTS].rolling(int(spec["window"] * TD)).std()
        w = (1 / vol).div((1 / vol).sum(axis=1, min_count=4), axis=0) * spec["budget"]
        return _hold_monthly(w)
    if kind == "contrarian":
        past = fac[TILTS].rolling(int(spec["window"] * TD)).sum()
        rank = past.rank(axis=1, method="first")
        return _hold_monthly((rank <= 2).where(past.notna()).astype(float) * spec["budget"] / 2)
    t = spec.get("tilts") or {}
    return pd.DataFrame({k: float(t.get(k, 0.0)) for k in TILTS}, index=fac.index)


def _exposure(spec: dict, fac: pd.DataFrame) -> pd.Series:
    """Share of the portfolio in equities, between 0 and 1."""
    mkt = fac["Mkt-RF"] + fac["RF"]
    if spec.get("target"):
        vol = fac["Mkt-RF"].rolling(int(spec["window"])).std() * np.sqrt(TD)
        return _hold_monthly((spec["target"] / vol).clip(upper=1.0))
    if spec.get("reserve"):
        level = (1 + mkt).cumprod().to_numpy()
        steps, reserve = sorted(spec["steps"]), spec["reserve"]
        out, peak, used = np.empty(len(level)), 1.0, 0
        for i, v in enumerate(level):
            out[i] = 1 - reserve + reserve * used / len(steps)      # decided on yesterday's close
            if v >= peak:
                peak, used = v, 0
            else:
                used = max(used, sum(v / peak - 1 <= -s for s in steps))
        return pd.Series(out, index=fac.index)
    return pd.Series(1.0, index=fac.index)


def simulate(spec: dict, fac: pd.DataFrame, assets: pd.DataFrame | None = None) -> tuple[pd.Series, pd.Series]:
    """Monthly returns above cash of the strategy (after costs) and of its rival."""
    mkt = fac["Mkt-RF"]
    if spec["kind"] == "assets":
        if assets is None:
            return pd.Series(dtype=float), pd.Series(dtype=float)
        d = fac.join(assets, how="inner")
        w = spec["weights"]
        r = (1 - sum(w.values())) * d["Mkt-RF"] + sum(v * (d[k] - d["RF"]) for k, v in w.items())
        # keeping fixed weights trades roughly a quarter of the portfolio a year
        return _monthly(r - 0.25 * TRADE_COST / TD, d["RF"]), _monthly(d["Mkt-RF"], d["RF"])
    W, e = _tilt_weights(spec, fac), _exposure(spec, fac)
    tilt = (W * fac[TILTS]).sum(axis=1, min_count=len(TILTS))
    drag = TILT_DRAG / TD * (W.abs().sum(axis=1) > 0)
    traded = e.diff().abs().fillna(0) + (W.diff().abs().sum(axis=1).fillna(0) if spec["kind"] in ("balanced", "contrarian") else 0)
    r = e * (mkt + tilt - drag) - traded * TRADE_COST
    rival = mkt
    if spec["kind"] == "contrarian":    # timing must beat the same tilt budget held evenly, at the same cost
        rival = mkt + spec["budget"] / 4 * fac[TILTS].sum(axis=1) - TILT_DRAG / TD
    ok = r.notna()
    return _monthly(r[ok], fac["RF"][ok]), _monthly(rival[ok], fac["RF"][ok])


def _monthly(excess: pd.Series, rf: pd.Series) -> pd.Series:
    per = excess.index.to_period("M")
    total = (1 + excess + rf).groupby(per).prod()
    out = total - (1 + rf).groupby(per).prod()
    n = excess.groupby(per).size()
    return out[n >= 15]


# ---------------------------------------------------------------- statistics
def alpha(y: pd.Series, *x: pd.Series) -> dict | None:
    """Annualised alpha of y on the regressors, with Newey-West t-statistic."""
    d = pd.concat([y, *x], axis=1, join="inner").dropna()
    if len(d) < 36:
        return None
    X = np.column_stack([np.ones(len(d)), d.iloc[:, 1:].to_numpy()])
    b, se, _ = FF._ols_hac(d.iloc[:, 0].to_numpy(), X, lags=6)
    resid = d.iloc[:, 0].to_numpy() - X @ b
    te = float(resid.std(ddof=X.shape[1]) * np.sqrt(12))
    return {"alpha": float(12 * b[0]), "t": float(b[0] / se[0]) if se[0] > 0 else 0.0, "beta": float(b[1]),
            "te": te, "months": len(d)}


def _max_drawdown(excess: pd.Series) -> float:
    v = (1 + excess).cumprod()
    return float((v / v.cummax().clip(lower=1.0) - 1).min())


def _longest_wait(edge: pd.Series) -> float:
    """Longest stretch, in years, that the cumulative edge stayed below an earlier high."""
    c = edge.cumsum().to_numpy()
    best, longest, run = 0.0, 0, 0
    for v in c:
        if v >= best:
            best, run = v, 0
        else:
            run += 1
            longest = max(longest, run)
    return longest / 12


def required_t(tries: int) -> float:
    """Two-sided 5% bar after a Bonferroni correction for the number of strategies tried."""
    return NormalDist().inv_cdf(1 - 0.025 / max(tries, 1))


def evaluate(spec: dict, regions: dict[str, pd.DataFrame], assets: pd.DataFrame | None, home: str, tries: int) -> dict | None:
    """Run one strategy through all tests. `home` is the region used for the headline numbers."""
    if home not in regions:
        return None
    y, rival = simulate(spec, regions[home], assets)
    full = alpha(y, rival) if len(y) else None
    if not full or full["months"] < MIN_MONTHS:
        return None
    mom = _monthly(regions[home]["MOM"], regions[home]["RF"])
    split = pd.Period(f"{spec['since'] + 1}-01", "M") if spec.get("since") else y.index[len(y) // 2]
    later = alpha(y[y.index >= split], rival[rival.index >= split])
    by_region = {}
    for name, fac in regions.items():
        a = full if name == home else (lambda s: alpha(*s) if len(s[0]) else None)(simulate(spec, fac, assets))
        if a:
            by_region[name] = {k: a[k] for k in ("alpha", "t", "months")}
    near = [alpha(*simulate({**spec, **n}, regions[home], assets)) for n in spec.get("nearby", [])]
    near = [a["alpha"] for a in near if a]
    ctrl = alpha(y, rival, mom)
    bar = required_t(tries)
    share = float(np.mean([a > 0 for a in near])) if near else None
    positive = sum(v["alpha"] > 0 for v in by_region.values())
    tests = {
        "edge": bool(full["alpha"] > 0 and full["t"] >= 2),
        "later": None if not later else bool(later["alpha"] > 0),
        "regions": None if len(by_region) < 2 else bool(positive >= 2),
        "settings": None if share is None else bool(share >= 0.8),
        "not_momentum": None if not ctrl else bool(ctrl["alpha"] > 0),
        "many_tries": bool(full["alpha"] > 0 and full["t"] >= bar),
    }
    if all(v is True for v in tests.values()):
        verdict = "supported"
    elif full["alpha"] > 0 and full["t"] >= 1 and all(tests[k] is True for k in ("later", "regions", "settings", "not_momentum")):
        verdict = "promising"
    else:
        verdict = "rejected"
    edge = (y - full["beta"] * rival).dropna()
    # planning edge: half the long-run alpha, and never more than what the later data shows
    plan = max(0.0, min(DECAY * full["alpha"], later["alpha"] if later else np.inf))
    ir = plan / full["te"] if full["te"] > 0 else 0.0
    curve = edge.cumsum().iloc[::3]
    sharpe = lambda s: float(s.mean() / s.std() * np.sqrt(12))
    common = rival.reindex(y.index)
    return {
        "verdict": verdict, "tests": tests, "region": home, "start": str(y.index[0]), "end": str(y.index[-1]),
        "alpha": full["alpha"], "t": full["t"], "beta": full["beta"], "te": full["te"], "bar_t": bar, "tries": tries,
        "later_alpha": later and later["alpha"], "later_t": later and later["t"], "later_from": str(split),
        "later_is_publication": bool(spec.get("since")), "regions": by_region, "settings_positive": share,
        "settings_n": len(near), "alpha_ex_momentum": ctrl and ctrl["alpha"], "plan_edge": plan,
        "years_to_know": float((2 / ir) ** 2) if ir > 0.02 else None, "longest_wait": _longest_wait(edge),
        "vol": float(y.std() * np.sqrt(12)), "rival_vol": float(common.std() * np.sqrt(12)),
        "sharpe": sharpe(y), "rival_sharpe": sharpe(common), "max_dd": _max_drawdown(y), "rival_max_dd": _max_drawdown(common),
        "curve": {"dates": [str(p.to_timestamp("M").date()) for p in curve.index], "edge": [round(float(v), 5) for v in curve]},
    }


# ---------------------------------------------------------------- strategies proposed by the agent
def trials_file() -> Path:
    from .config import agent_dir
    return agent_dir() / "strategy_trials.jsonl"


def read_trials() -> list[dict]:
    p = trials_file()
    if not p.exists():
        return []
    out = []
    for line in p.read_text(encoding="utf-8").splitlines():
        try:
            out.append(json.loads(line))
        except ValueError:
            continue
    return out


def _signature(spec: dict) -> str:
    return json.dumps({k: spec.get(k) for k in ("tilts", "target", "window", "reserve", "steps", "weights")}, sort_keys=True)


def total_tries(extra: dict | None = None) -> int:
    seen = {t.get("signature") for t in read_trials()}
    if extra:
        seen.add(_signature(extra))
    return len(STRATEGIES) + len(seen)


def custom_spec(args: dict) -> dict:
    """Validate a strategy proposed by the agent and add nearby settings to test. Raises ValueError with a clear reason."""
    text = {k: str(args.get(k) or "").strip() for k in ("name", "logic", "other_side", "kill")}
    for k, label in (("logic", "why the return should exist"), ("other_side", "who is on the other side"), ("kill", "what would prove it wrong")):
        if len(text[k]) < 30:
            raise ValueError(f"{k}: explain {label} in a full sentence before testing")
    num = lambda v: float(v or 0)
    tilts = {f: num(args.get(k)) for f, k in (("SMB", "size_tilt"), ("HML", "value_tilt"), ("RMW", "profitability_tilt"), ("CMA", "investment_tilt"))}
    if any(not -0.3 <= v <= 0.7 for v in tilts.values()) or sum(abs(v) for v in tilts.values()) > 1.5:
        raise ValueError("tilts must be between -0.3 and 0.7 each and at most 1.5 in total; long-only funds cannot reach more")
    overlay, spec = args.get("overlay") or "none", {**text, "kind": "tilt", "tilts": tilts, "since": None}
    has_tilt = any(tilts.values())
    if overlay == "volatility":
        target = num(args.get("volatility_target"))
        if not 0.05 <= target <= 0.25:
            raise ValueError("volatility_target must be between 0.05 and 0.25")
        spec.update(target=target, window=63)
        spec["nearby"] = [{"target": round(target * f, 4), "window": w} for f, w in ((0.8, 63), (1.25, 63), (1, 21), (1, 126), (1, 252))]
    elif overlay == "dip_reserve":
        reserve = num(args.get("reserve"))
        if not 0.05 <= reserve <= 0.5:
            raise ValueError("reserve must be between 0.05 and 0.5")
        spec.update(reserve=reserve, steps=[0.1, 0.2, 0.3])
        spec["nearby"] = [{"reserve": reserve, "steps": s} for s in ([0.05, 0.1, 0.15], [0.15, 0.25, 0.35], [0.2, 0.3, 0.4])] + \
                         [{"reserve": round(reserve * f, 3), "steps": [0.1, 0.2, 0.3]} for f in (0.5, 1.5)]
    elif overlay != "none":
        raise ValueError("overlay must be none, volatility or dip_reserve")
    elif not has_tilt:
        raise ValueError("nothing to test: give at least one tilt or an overlay")
    if has_tilt:
        vary = [{"tilts": {**tilts, k: round(v * f, 3)}} for k, v in tilts.items() if v for f in (0.5, 1.5)]
        spec["nearby"] = spec.get("nearby", []) + vary
    return spec


def test_custom(args: dict, cache_dir: Path, home: str) -> dict:
    """Agent tool: test a proposed strategy. Every distinct attempt is logged and raises the bar for all strategies."""
    try:
        spec = custom_spec(args)
    except (ValueError, TypeError) as exc:
        return {"error": str(exc)}
    tries = total_tries(spec)
    res = evaluate(spec, load_regions(cache_dir), None, home, tries)
    if not res:
        return {"error": "factor data is unavailable right now; try again later"}
    sig = _signature(spec)
    if sig not in {t.get("signature") for t in read_trials()}:
        with trials_file().open("a", encoding="utf-8") as f:
            f.write(json.dumps({"at": time.strftime("%Y-%m-%dT%H:%M:%S"), "signature": sig, "name": spec["name"], "logic": spec["logic"],
                                "other_side": spec["other_side"], "kill": spec["kill"], "verdict": res["verdict"],
                                "alpha": res["alpha"], "t": res["t"], "later_alpha": res["later_alpha"]}) + "\n")
    return {"name": spec["name"], **{k: v for k, v in res.items() if k != "curve"},
            "note": "alpha is per year, after costs, against the market at equal exposure. tries counts every strategy tested so far."}


# ---------------------------------------------------------------- the page
def _fit(spec: dict, factor_res: dict | None, funds: dict[str, str]) -> dict | None:
    """How much of a tilt the portfolio already has, and which funds carry it (1 = the full target tilt).

    A fund qualifies when its loadings point mostly in the target direction (cosine >= 0.5) and none of the targeted
    loadings points clearly the wrong way. Large loadings the strategy did not ask for are reported as side bets."""
    if spec["kind"] == "assets" or spec["kind"] in ("vol", "dip") or not factor_res:
        return None
    t = spec.get("tilts") or {k: spec["budget"] / 4 for k in TILTS}
    size = sum(v * v for v in t.values())
    project = lambda L: sum(v * L.get(k, 0.0) for k, v in t.items()) / size
    main = (factor_res["portfolio"].get("FF5 + Momentum") or {}).get("loadings")
    if not main:
        return None
    found = []
    for sym, name in funds.items():
        u = (factor_res.get("universe") or {}).get(sym)
        if not u:
            continue
        L = {k: u["loadings"].get(k, 0.0) for k in TILTS}
        s = project(L)
        norm = np.sqrt(sum(v * v for v in L.values()) * size)
        match = sum(v * L[k] for k, v in t.items()) / norm if norm else 0.0
        if match < 0.5 or any(L[k] * np.sign(v) < -0.1 for k, v in t.items() if v):
            continue
        clear = any(abs(u["t_stats"].get(k, 0)) >= 2 and u["loadings"].get(k, 0) * v > 0 for k, v in t.items())
        if s >= 0.4 and clear:
            found.append({"symbol": sym, "name": name, "share": round(s, 2), "match": round(match, 2),
                          "loadings": {k: round(L[k], 2) for k in t},
                          "side_bets": {k: round(v, 2) for k, v in L.items() if not t.get(k) and abs(v) >= 0.3}})
    return {"have": round(project(main), 2), "loadings": {k: round(main.get(k, 0.0), 2) for k in t}, "target": t,
            "funds": sorted(found, key=lambda f: -f["match"])[:3]}


def build(cache_dir: Path, home: str, factor_res: dict | None = None, funds: dict[str, str] | None = None,
          bench: pd.Series | None = None) -> dict | None:
    """Everything the Ideas page needs. `funds` maps Yahoo symbols to names; `bench` is the daily benchmark return."""
    regions = load_regions(cache_dir)
    if home not in regions:
        return None
    assets, tries, rows = load_assets(cache_dir), total_tries(), []
    for spec in STRATEGIES:
        res = evaluate(spec, regions, assets, home, tries)
        if not res:
            continue
        now = None
        if spec["kind"] == "vol" and bench is not None and len(bench) > spec["window"]:
            v = float(bench.iloc[-spec["window"]:].std() * np.sqrt(TD))
            now = {"volatility": v, "equity_share": min(1.0, spec["target"] / v) if v else 1.0}
        elif spec["kind"] == "dip" and bench is not None and len(bench) > 60:
            level = (1 + bench).cumprod()
            now = {"drawdown": float(level.iloc[-1] / level.max() - 1)}
        elif spec["kind"] == "contrarian":
            past = regions[home][TILTS].iloc[-int(spec["window"] * TD):].sum().sort_values()
            now = {"laggards": list(past.index[:2])}
        rows.append({k: spec.get(k) for k in ("id", "name", "kind", "logic", "other_side", "persists", "rule", "kill", "source", "since")}
                    | res | {"fit": _fit(spec, factor_res, funds or {}), "now": now})
    order = {"supported": 0, "promising": 1, "rejected": 2}
    rows.sort(key=lambda r: (order[r["verdict"]], -r["t"]))
    return {"strategies": rows, "tries": tries, "bar_t": required_t(tries), "home": home,
            "trials": [{k: t.get(k) for k in ("at", "name", "logic", "verdict", "alpha", "t", "later_alpha")} for t in read_trials() if not t.get("topic")][::-1][:20]}
