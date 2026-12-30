"""Number formatting shared by the dashboard and the email."""
from __future__ import annotations

import html
import math

SYMBOLS = {"EUR": "€", "USD": "$", "GBP": "£", "CHF": "CHF ", "GBX": "GBX "}


def _bad(x) -> bool:
    return x is None or (isinstance(x, float) and (math.isnan(x) or math.isinf(x)))


def money(x, ccy: str = "EUR", decimals: int = 0, sign: bool = False) -> str:
    if _bad(x):
        return "–"
    s = SYMBOLS.get(ccy, ccy + " ")
    neg = x < 0
    body = f"{abs(x):,.{decimals}f}"
    prefix = "−" if neg else ("+" if sign and x > 0 else "")
    return f"{prefix}{s}{body}"


def pct(x, decimals: int = 1, sign: bool = False) -> str:
    if _bad(x):
        return "–"
    v = x * 100
    prefix = "−" if v < 0 else ("+" if sign and v > 0 else "")
    return f"{prefix}{abs(v):.{decimals}f}%"


def num(x, decimals: int = 2, sign: bool = False) -> str:
    if _bad(x):
        return "–"
    prefix = "−" if x < 0 else ("+" if sign and x > 0 else "")
    return f"{prefix}{abs(x):,.{decimals}f}"


def tone(x) -> str:
    """CSS class for gain/loss colouring of text."""
    if _bad(x) or x == 0:
        return ""
    return "pos" if x > 0 else "neg"


def esc(s) -> str:
    return html.escape(str(s if s is not None else ""))


METRIC_ROWS = [  # key, label, formatter, help text
    ("ann_return", "Annualised return", "pct", "Compound annual growth of the current holdings"),
    ("bench_return", "Benchmark return", "pct", ""),
    ("volatility", "Volatility", "pct", "Annualised standard deviation of daily returns"),
    ("sharpe", "Sharpe ratio", "num", "Excess return per unit of volatility"),
    ("sortino", "Sortino ratio", "num", "Excess return per unit of downside volatility"),
    ("max_drawdown", "Max drawdown", "pct", "Largest peak-to-trough fall"),
    ("calmar", "Calmar ratio", "num", "Annual return / |max drawdown|"),
    ("var95_hist", "1-day VaR 95% (historical)", "pct", "Loss exceeded on 1 day in 20"),
    ("var99_hist", "1-day VaR 99% (historical)", "pct", "Loss exceeded on 1 day in 100"),
    ("var95_param", "1-day VaR 95% (parametric)", "pct", "Normal-distribution VaR"),
    ("cvar95", "Expected shortfall 95%", "pct", "Average loss on the worst 5% of days"),
    ("cvar99", "Expected shortfall 99%", "pct", "Average loss on the worst 1% of days"),
    ("beta", "Beta", "num", "Sensitivity to the benchmark"),
    ("correlation", "Correlation", "num", ""),
    ("alpha", "Jensen's alpha", "pct", "Return above what beta explains"),
    ("tracking_error", "Tracking error", "pct", "Volatility of returns relative to the benchmark"),
    ("info_ratio", "Information ratio", "num", "Active return / tracking error"),
    ("skew", "Skewness", "num", ""),
    ("kurtosis", "Excess kurtosis", "num", "Fat tails if > 0"),
    ("worst_day", "Worst day", "pct", ""),
    ("best_day", "Best day", "pct", ""),
    ("hit_rate", "Positive days", "pct", ""),
]


def metric(value, kind: str) -> str:
    return pct(value, 2 if kind == "pct" and abs(value or 0) < 0.1 else 1) if kind == "pct" else num(value)
