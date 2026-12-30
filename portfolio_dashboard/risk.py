"""Standard portfolio risk metrics on daily returns."""
from __future__ import annotations

import numpy as np
import pandas as pd

TD = 252  # trading days per year
Z95, Z99 = 1.6449, 2.3263


def drawdown(r: pd.Series) -> pd.Series:
    wealth = (1 + r).cumprod()
    return wealth / wealth.cummax() - 1


def metrics(r: pd.Series, b: pd.Series, rf_annual: float) -> dict:
    """Return/risk statistics for portfolio returns r against benchmark returns b."""
    r, b = r.dropna(), b.reindex(r.index).fillna(0.0)
    n = len(r)
    if n < 20:
        return {}
    rf_d = (1 + rf_annual) ** (1 / TD) - 1
    ex = r - rf_d
    ann_ret = (1 + r).prod() ** (TD / n) - 1
    ann_b = (1 + b).prod() ** (TD / n) - 1
    vol = r.std() * np.sqrt(TD)
    downside = np.sqrt((np.minimum(ex, 0) ** 2).mean()) * np.sqrt(TD)
    mdd = drawdown(r).min()
    q05, q01 = np.percentile(r, 5), np.percentile(r, 1)
    beta = r.cov(b) / b.var() if b.var() > 0 else np.nan
    active = r - b
    te = active.std() * np.sqrt(TD)
    return {
        "ann_return": ann_ret,
        "bench_return": ann_b,
        "volatility": vol,
        "bench_volatility": b.std() * np.sqrt(TD),
        "sharpe": ex.mean() / r.std() * np.sqrt(TD) if r.std() > 0 else np.nan,
        "sortino": ex.mean() * TD / downside if downside > 0 else np.nan,
        "max_drawdown": mdd,
        "calmar": ann_ret / abs(mdd) if mdd < 0 else np.nan,
        "var95_hist": -q05,
        "var99_hist": -q01,
        "cvar95": -r[r <= q05].mean(),
        "cvar99": -r[r <= q01].mean(),
        "var95_param": -(r.mean() - Z95 * r.std()),
        "var99_param": -(r.mean() - Z99 * r.std()),
        "beta": beta,
        "correlation": r.corr(b),
        "alpha": ann_ret - (rf_annual + beta * (ann_b - rf_annual)),
        "tracking_error": te,
        "info_ratio": (ann_ret - ann_b) / te if te > 0 else np.nan,
        "skew": r.skew(),
        "kurtosis": r.kurt(),
        "best_day": r.max(),
        "worst_day": r.min(),
        "hit_rate": (r > 0).mean(),
        "obs": n,
    }


def risk_contributions(asset_returns: pd.DataFrame, weights: pd.Series, periods: int = TD) -> pd.DataFrame:
    """Each position's share of portfolio volatility (Euler decomposition)."""
    cols = [c for c in weights.index if c in asset_returns.columns]
    w = weights[cols] / weights[cols].sum()
    cov = asset_returns[cols].cov() * periods
    port_vol = float(np.sqrt(w @ cov @ w))
    mcr = cov @ w / port_vol
    contrib = w * mcr
    return pd.DataFrame({
        "weight": w,
        "vol": np.sqrt(np.diag(cov)),
        "marginal": mcr,
        "contribution": contrib,
        "pct_of_risk": contrib / port_vol,
    })


def concentration(weights: pd.Series) -> dict:
    w = weights / weights.sum()
    hhi = float((w ** 2).sum())
    s = w.sort_values(ascending=False)
    return {"hhi": hhi, "effective_n": 1 / hhi if hhi else np.nan,
            "top1": float(s.iloc[:1].sum()), "top5": float(s.iloc[:5].sum()),
            "top10": float(s.iloc[:10].sum()), "n": int((w > 0).sum())}


def worst_windows(r: pd.Series, days: int) -> tuple[float, pd.Timestamp | None]:
    roll = (1 + r).rolling(days).apply(np.prod, raw=True) - 1
    if roll.dropna().empty:
        return np.nan, None
    return float(roll.min()), roll.idxmin()


def rolling_vol(r: pd.Series, window: int = 63) -> pd.Series:
    return r.rolling(window).std() * np.sqrt(TD)
