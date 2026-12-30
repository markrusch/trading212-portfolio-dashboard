"""Quant inputs computed once per refresh: GARCH(1,1) volatility, long-run factor premia and
historical crisis windows of the Fama-French factors. Everything interactive (covariance
shrinkage, optimisation, PCA, Monte Carlo) runs in the browser on top of these."""
from __future__ import annotations

import numpy as np
import pandas as pd
from scipy.optimize import minimize

TD = 252

# Historical episodes replayed through factor loadings (start = market peak / trigger, end = trough / end of move)
EPISODES = [
    ("dotcom", "Dot-com bust", "2000-03-24", "2002-10-09", "Tech bubble bursts; growth and large caps fall for 2½ years."),
    ("gfc", "Global financial crisis", "2007-10-09", "2009-03-09", "Lehman, bank failures and a global recession."),
    ("momcrash", "Momentum crash", "2009-03-09", "2009-06-30", "Rebound led by the previous losers; momentum strategies lose heavily."),
    ("euro", "Euro debt crisis", "2011-05-02", "2011-10-03", "Greece, Italy and Spain under pressure; US downgrade."),
    ("taper", "Taper tantrum", "2013-05-22", "2013-06-24", "The Fed signals less bond buying; emerging markets hit."),
    ("china", "China and oil sell-off", "2015-08-10", "2016-02-11", "Yuan devaluation, oil below $30, EM outflows."),
    ("q4_2018", "Q4 2018 sell-off", "2018-09-20", "2018-12-24", "Rate hikes and trade war; a 20% fall in three months."),
    ("covid", "Covid crash", "2020-02-19", "2020-03-23", "The fastest bear market on record."),
    ("covid_up", "Covid rebound", "2020-03-23", "2020-08-31", "Stimulus rally led by tech and growth."),
    ("value_rot", "Value rotation", "2020-11-06", "2021-03-12", "Vaccine news; cheap and cyclical stocks beat growth."),
    ("rates22", "2022 rate shock", "2022-01-03", "2022-10-12", "Inflation and the fastest rate hikes in 40 years."),
]
FACTOR_COLS = ["Mkt-RF", "SMB", "HML", "RMW", "CMA", "MOM"]


def _weekly(daily: pd.DataFrame) -> pd.DataFrame:
    return (1 + daily).resample("W-FRI").prod(min_count=1) - 1


def garch11(r: pd.Series) -> dict | None:
    """Gaussian QMLE of a GARCH(1,1) on daily returns; returns annualised volatilities."""
    r = r.dropna()
    if len(r) < 250:
        return None
    x = (r - r.mean()).to_numpy() * 100.0  # percent: better conditioned
    n, var0 = len(x), float(np.var(x))

    def filt(p):
        w, a, b = p
        s2 = np.empty(n + 1)
        s2[0] = var0
        for t in range(n):
            s2[t + 1] = w + a * x[t] ** 2 + b * s2[t]
        return s2

    def nll(p):
        w, a, b = p
        if w <= 0 or a < 0 or b < 0 or a + b >= 0.9995:
            return 1e12
        s2 = filt(p)[:-1]
        return 0.5 * float(np.sum(np.log(s2) + x ** 2 / s2))

    best = None
    for a0, b0 in ((0.08, 0.90), (0.05, 0.93), (0.12, 0.85)):
        p0 = (var0 * (1 - a0 - b0), a0, b0)
        res = minimize(nll, p0, method="Nelder-Mead", options={"xatol": 1e-7, "fatol": 1e-7, "maxiter": 4000})
        if best is None or res.fun < best.fun:
            best = res
    w, a, b = best.x
    pers = a + b
    if not (w > 0 and a >= 0 and b >= 0 and pers < 1):
        return None
    s2 = filt(best.x)
    vl = w / (1 - pers)
    nxt = s2[-1]
    h = np.arange(1, TD + 1)
    path = vl + pers ** (h - 1) * (nxt - vl)                    # daily variance forecast for day t+h
    avg = np.cumsum(path) / h                                    # average variance over the next h days
    ann = lambda v: np.sqrt(v * TD) / 100.0
    return {
        "omega": float(w), "alpha": float(a), "beta": float(b), "persistence": float(pers),
        "half_life": float(np.log(0.5) / np.log(pers)) if 0 < pers < 1 else None,
        "long_run_vol": float(ann(vl)), "next_day_vol": float(ann(nxt)),
        "dates": [d.strftime("%Y-%m-%d") for d in r.index],
        "cond_vol": [round(float(v), 5) for v in ann(s2[:-1])],
        "forecast_path": [round(float(v), 5) for v in ann(path)],     # instantaneous vol at day t+h
        "forecast_avg": [round(float(v), 5) for v in ann(avg)],       # average vol over the next h days
        "loglik": float(-best.fun), "obs": int(n),
    }


def premia(fac: pd.DataFrame) -> dict:
    """Long-run annualised factor premia (arithmetic) with t-stats, over the full French history."""
    out = {}
    for c in FACTOR_COLS + ["RF"]:
        s = fac[c].dropna()
        if len(s) < 500:
            continue
        m, sd = s.mean(), s.std()
        out[c] = {"ann": float(m * TD), "vol": float(sd * np.sqrt(TD)), "t": float(m / sd * np.sqrt(len(s)))}
    return {"factors": out, "start": fac.index.min().strftime("%Y-%m-%d"), "end": fac.index.max().strftime("%Y-%m-%d"),
            "years": round((fac.index.max() - fac.index.min()).days / 365.25, 1)}


def episodes(fac: pd.DataFrame) -> list[dict]:
    """Weekly factor returns inside each historical episode (compounded from daily)."""
    out = []
    lo, hi = fac.index.min(), fac.index.max()
    for key, name, start, end, desc in EPISODES:
        s, e = pd.Timestamp(start), pd.Timestamp(end)
        if s < lo or e > hi:
            continue
        d = fac.loc[(fac.index > s) & (fac.index <= e), FACTOR_COLS + ["RF"]].dropna()
        if len(d) < 3:
            continue
        w = _weekly(d).dropna()
        out.append({"key": key, "name": name, "start": start, "end": end, "desc": desc,
                    "dates": [x.strftime("%Y-%m-%d") for x in w.index],
                    "f": {c: [round(float(v), 6) for v in w[c].values] for c in w.columns},
                    "total": {c: float((1 + d[c]).prod() - 1) for c in d.columns}})
    return out


def weekly_factors(fac: pd.DataFrame, index: pd.DatetimeIndex, fx: pd.Series | None = None) -> dict:
    """Weekly factor returns on the dashboard's weekly calendar (null where French data has not caught up).
    FX = weekly change of the account currency against USD (0 for a USD account)."""
    w = _weekly(fac[FACTOR_COLS + ["RF"]]).reindex(index)
    if fx is not None:
        w["FX"] = _weekly(fx.to_frame("FX"))["FX"].reindex(index)
    return {"dates": [d.strftime("%Y-%m-%d") for d in index],
            "cols": {c: [None if not np.isfinite(v) else round(float(v), 6) for v in w[c].values] for c in w.columns}}
