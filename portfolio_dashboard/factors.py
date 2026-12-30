"""Fama-French factor loadings using the Kenneth French data library."""
from __future__ import annotations

import io
import time
import zipfile
from pathlib import Path

import numpy as np
import pandas as pd
import requests

BASE = "https://mba.tuck.dartmouth.edu/pages/faculty/ken.french/ftp/"
FILES = {
    "Developed": ("Developed_5_Factors_Daily_CSV.zip", "Developed_Mom_Factor_Daily_CSV.zip"),
    "US": ("F-F_Research_Data_5_Factors_2x3_daily_CSV.zip", "F-F_Momentum_Factor_daily_CSV.zip"),
    "Europe": ("Europe_5_Factors_Daily_CSV.zip", "Europe_Mom_Factor_Daily_CSV.zip"),
}
MODELS = {
    "CAPM": ["Mkt-RF"],
    "Fama-French 3": ["Mkt-RF", "SMB", "HML"],
    "FF5 + Momentum": ["Mkt-RF", "SMB", "HML", "RMW", "CMA", "MOM"],
}
FACTOR_LABELS = {"Mkt-RF": "Market", "SMB": "Size (small-minus-big)", "HML": "Value (high-minus-low)",
                 "RMW": "Profitability", "CMA": "Investment (conservative)", "MOM": "Momentum"}


def _read_french_zip(name: str, cache_dir: Path, max_age_days: int = 7) -> pd.DataFrame:
    path = cache_dir / name
    if not path.exists() or time.time() - path.stat().st_mtime > max_age_days * 86400:
        r = requests.get(BASE + name, headers={"User-Agent": "Mozilla/5.0 (portfolio-dashboard)"}, timeout=60)
        r.raise_for_status()
        path.write_bytes(r.content)
    with zipfile.ZipFile(path) as z:
        text = z.read(z.namelist()[0]).decode("latin1")
    lines = text.splitlines()
    start = next(i for i, l in enumerate(lines) if l.strip().startswith(","))
    rows = []
    for l in lines[start + 1:]:
        parts = [p.strip() for p in l.split(",")]
        if not parts[0].isdigit() or len(parts[0]) != 8:
            break
        rows.append(parts)
    header = ["date"] + [h.strip() for h in lines[start].split(",")[1:]]
    df = pd.DataFrame(rows, columns=header[: len(rows[0])])
    df["date"] = pd.to_datetime(df["date"], format="%Y%m%d")
    df = df.set_index("date").astype(float)
    df = df.where(df > -99.0) / 100.0
    return df


def load_factors(region: str, cache_dir: Path) -> pd.DataFrame:
    f5, mom = FILES.get(region, FILES["Developed"])
    ff = _read_french_zip(f5, cache_dir)
    m = _read_french_zip(mom, cache_dir)
    m.columns = ["MOM"]
    return ff.join(m, how="inner")


def _weekly(daily: pd.DataFrame | pd.Series):
    return (1 + daily).resample("W-FRI").prod() - 1


def _ols_hac(y: np.ndarray, X: np.ndarray, lags: int = 4):
    """OLS with Newey-West standard errors."""
    n, k = X.shape
    beta, *_ = np.linalg.lstsq(X, y, rcond=None)
    u = y - X @ beta
    xtx_inv = np.linalg.inv(X.T @ X)
    xu = X * u[:, None]
    S = xu.T @ xu
    for l in range(1, lags + 1):
        g = xu[l:].T @ xu[:-l]
        S += (1 - l / (lags + 1)) * (g + g.T)
    cov = xtx_inv @ S @ xtx_inv * n / (n - k)
    se = np.sqrt(np.diag(cov))
    r2 = 1 - (u @ u) / ((y - y.mean()) @ (y - y.mean()))
    return beta, se, r2


def _weekly_frame(returns_usd: pd.Series, factors: pd.DataFrame) -> pd.DataFrame | None:
    df = pd.concat([returns_usd.rename("r"), factors], axis=1, join="inner").dropna()
    if len(df) < 120:
        return None
    w = _weekly(df)
    w = w[w.index <= df.index.max()]
    w.attrs["start"], w.attrs["end"] = df.index.min(), df.index.max()
    return w


def regress(returns_usd: pd.Series, factors: pd.DataFrame, model: str, detail: bool = False) -> dict | None:
    cols = MODELS[model]
    w = _weekly_frame(returns_usd, factors)
    if w is None:
        return None
    y = (w["r"] - w["RF"]).to_numpy()
    X = np.column_stack([np.ones(len(w))] + [w[c].to_numpy() for c in cols])
    beta, se, r2 = _ols_hac(y, X)
    out = {
        "model": model,
        "alpha_ann": float((1 + beta[0]) ** 52 - 1),
        "alpha_t": float(beta[0] / se[0]),
        "loadings": {c: float(b) for c, b in zip(cols, beta[1:])},
        "t_stats": {c: float(b / s) for c, b, s in zip(cols, beta[1:], se[1:])},
        "se": {c: float(s) for c, s in zip(cols, se[1:])},
        "r2": float(r2),
        "resid_var": float(np.var(y - X @ beta, ddof=X.shape[1])),  # weekly residual variance
        "obs": int(len(w)),
        "start": w.attrs["start"],
        "end": w.attrs["end"],
    }
    if detail:
        b = beta[1:]
        F = w[cols].to_numpy()
        resid = y - X @ beta
        var_y = float(np.var(y, ddof=1))
        cov_f = np.cov(F, rowvar=False).reshape(len(cols), len(cols))
        # Share of variance from each factor (Euler split of the fitted variance) and from stock-specific noise
        out["variance_share"] = {c: float(b[i] * (cov_f @ b)[i] / var_y) for i, c in enumerate(cols)}
        out["variance_share"]["Specific"] = float(np.var(resid, ddof=1) / var_y)
        # Return attribution over the last 52 weeks (arithmetic sums of weekly returns)
        last = slice(-52, None)
        out["attribution"] = {c: float(b[i] * F[last, i].sum()) for i, c in enumerate(cols)}
        out["attribution"]["Alpha"] = float(beta[0] * len(y[last]))
        out["attribution"]["Risk-free"] = float(w["RF"].to_numpy()[last].sum())
        out["attribution"]["Residual"] = float(resid[last].sum())
        out["attribution_total"] = float(w["r"].to_numpy()[last].sum())
        out["factor_returns_52w"] = {c: float(F[last, i].sum()) for i, c in enumerate(cols)}
    return out


def rolling(returns_usd: pd.Series, factors: pd.DataFrame, window: int = 52,
            cols: tuple[str, ...] = ("Mkt-RF", "SMB", "HML", "MOM")) -> pd.DataFrame:
    """Rolling OLS loadings on weekly returns (Carhart 4-factor by default)."""
    w = _weekly_frame(returns_usd, factors)
    if w is None or len(w) < window + 4:
        return pd.DataFrame()
    y = (w["r"] - w["RF"]).to_numpy()
    X = np.column_stack([np.ones(len(w))] + [w[c].to_numpy() for c in cols])
    rows = {}
    for end in range(window, len(w) + 1):
        b, *_ = np.linalg.lstsq(X[end - window:end], y[end - window:end], rcond=None)
        rows[w.index[end - 1]] = b[1:]
    return pd.DataFrame.from_dict(rows, orient="index", columns=list(cols))


def analyse(port_usd: pd.Series, assets_usd: pd.DataFrame, factors: pd.DataFrame,
            extra_usd: pd.DataFrame | None = None) -> dict:
    """Portfolio regressions for every model; FF5 + Momentum per holding and per extra asset
    (benchmarks and optimiser candidates)."""
    portfolio = {m: regress(port_usd, factors, m, detail=True) for m in MODELS}
    holdings, universe = {}, {}
    for col in assets_usd.columns:
        res = regress(assets_usd[col].dropna(), factors, "FF5 + Momentum")
        if res:
            holdings[col] = universe[col] = res
    if extra_usd is not None:
        for col in extra_usd.columns:
            if col in universe:
                continue
            res = regress(extra_usd[col].dropna(), factors, "FF5 + Momentum")
            if res:
                universe[col] = res
    return {"portfolio": portfolio, "holdings": holdings, "universe": universe, "rolling": rolling(port_usd, factors),
            "factor_end": factors.index.max(), "labels": FACTOR_LABELS}
