"""Groups of shares, countries or industries to test a ranking rule on, as they really were at the time.

  sp500       S&P 500 members on each date since 1996 (github.com/fja05680/sp500, MIT), prices from Yahoo
  nasdaq100   Nasdaq-100 members on each date since 2003 (github.com/jmccarrell/n100tickers, MIT), prices from Yahoo
  countries   21 national stock markets in dollars since 1975 (Kenneth French), no survivor problem
  industries  49 US industries since 1926 (Kenneth French), no survivor problem
  tickers     a list you give; only today's survivors, so results look too good and never count as proof

Yahoo drops most companies that were taken over or went bust. `coverage` says which share of the real members has prices.
A ticker can be reused by another company and dead tickers carry junk prices, and a rule that buys the single best share
would pick exactly those errors. So a price history only counts when it belongs to the last user of a ticker, started
before the company joined, has no impossible jumps, does not live on after a takeover, and, for a company that left the
index, when the exchange still lists that same company under the ticker.
"""
from __future__ import annotations

import io
import logging
import re
import threading
import time
import zipfile
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
import pandas as pd
import requests

from . import factors as FF

log = logging.getLogger(__name__)
SP500 = "https://raw.githubusercontent.com/fja05680/sp500/master/inputs/"
N100 = "https://raw.githubusercontent.com/jmccarrell/n100tickers/main/src/nasdaq_100_ticker_history/n100-ticker-changes-{}.yaml"
LABELS = {"sp500": "S&P 500 shares", "nasdaq100": "Nasdaq-100 shares", "countries": "national stock markets", "industries": "US industries", "tickers": "shares on your list"}
MAX_AGE = 30 * 86400
JUMP = 4.0           # a month above +400% in a large company is a data error far more often than a fact
AFTER_EXIT = 24      # months a share may still be held after it left the index
COUNTRY = {"Austrlia": "Australia", "HongKong": "Hong Kong", "Nethrlnd": "Netherlands", "NewZland": "New Zealand", "Singapor": "Singapore", "Swtzrlnd": "Switzerland"}
_lock = threading.Lock()


@dataclass
class Universe:
    key: str
    returns: pd.DataFrame                 # months x members, total return
    member: pd.DataFrame                  # same shape, True when it could be bought at the end of that month
    coverage: pd.Series                   # share of the real members that has prices
    names: dict = field(default_factory=dict)
    dropped: int = 0                      # price histories refused as unreliable

    @property
    def shares(self) -> bool:
        return self.key in ("sp500", "nasdaq100", "tickers")


@dataclass
class Company:
    name: str
    ticker: str
    spells: list = field(default_factory=list)   # [[first day in, first day out or None]]
    gone: bool = False                           # taken over or bankrupt: nothing to hold afterwards


def _get(url: str) -> str:
    r = requests.get(url, headers={"User-Agent": "portfolio-dashboard"}, timeout=60)
    r.raise_for_status()
    return r.text


# ---------------------------------------------------------------- who was in the index, and when
def sp500_companies(start: pd.DataFrame, changes: pd.DataFrame) -> tuple[list[Company], dict]:
    """Follow each company through its ticker changes. Also returns the last company that used each ticker."""
    first = pd.Timestamp(start["date"].iloc[0])
    now = {r.ticker: Company(r.company, r.ticker, [[first, None]]) for r in start.itertuples()}
    every, user, left = list(now.values()), dict(now), {}
    for day, g in changes.groupby("date", sort=True):
        day, moved, before = pd.Timestamp(day), {}, set(now)
        for r in g[g["action"] == "remove"].itertuples():
            c = now.pop(r.ticker, None)
            if not c:
                continue
            c.spells[-1][1] = day
            if r.reason in ("rename", "domicile"):
                moved[r.ticker] = c
                if r.reason == "rename" and r.related in before and r.related in now and not ((g["action"] == "add") & (g["ticker"] == r.related)).any():
                    old = now[r.related]      # the buyer takes over the ticker of the company it bought (ACE became CB)
                    old.spells[-1][1], old.gone = day, True
                    c = moved.pop(r.ticker)
                    c.name, c.ticker = r.company, r.related
                    c.spells.append([day, None])
                    now[r.related] = user[r.related] = c
            else:
                c.gone = r.reason in ("acquired", "bankruptcy")
                left[(r.ticker, r.company)] = c
        for r in g[g["action"] == "add"].itertuples():
            c = moved.pop(r.related, None) if r.reason in ("rename", "domicile") and isinstance(r.related, str) else None
            c = c or left.pop((r.ticker, r.company), None)
            if not c:
                c = Company(r.company, r.ticker)
                every.append(c)
            c.name, c.ticker, c.gone = r.company, r.ticker, False
            c.spells.append([day, None])
            now[r.ticker] = user[r.ticker] = c
        left.update({(c.ticker, c.name): c for c in moved.values()})   # left through a move abroad; may come back
    return every, user


def nasdaq_companies(texts: list[str]) -> tuple[list[Company], dict]:
    now: dict[str, Company] = {}
    every, user = [], {}

    def add(t, day):
        c = user.get(t)
        if not c or (c.spells[-1][1] is not None and (day - c.spells[-1][1]).days > 730):   # probably another company by now
            c = Company(t, t)
            every.append(c)
        c.spells.append([day, None])
        now[t] = user[t] = c

    for text in texts:
        head, _, tail = text.partition("\nchanges:")
        first = pd.Timestamp(re.search(r"year: *(\d{4})", head).group(1) + "-01-01")
        listed = re.findall(r"^\s+- *['\"]?([A-Z.]+)", head, re.M)
        for t in [t for t in now if t not in listed]:
            now.pop(t).spells[-1][1] = first
        for t in listed:
            if t not in now:
                add(t, first)
        note, blocks = "", []
        for line in tail.splitlines():
            m = re.match(r"\s+['\"]?(\d{4}-\d\d-\d\d)['\"]?:", line)
            if m:
                blocks.append({"day": pd.Timestamp(m.group(1)), "note": note, "difference": [], "union": []})
                note = ""
            elif line.strip().startswith("#"):
                note += line.lower()
            elif blocks and (k := re.match(r"\s+(difference|union):", line)):
                part = blocks[-1][k.group(1)]
            elif blocks and (k := re.match(r"\s+- *['\"]?([A-Z.]+)", line)):
                part.append(k.group(1))
        for b in blocks:
            same = "ticker change" in b["note"] and len(b["difference"]) == len(b["union"]) == 1
            out = [now.pop(t) for t in b["difference"] if t in now]
            for c in out:
                c.spells[-1][1] = b["day"]
            if same and out:
                c, t = out[0], b["union"][0]
                c.name = c.ticker = t
                c.spells.append([b["day"], None])
                now[t] = user[t] = c
            else:
                for t in b["union"]:
                    if t not in now:
                        add(t, b["day"])
    return every, user


# ---------------------------------------------------------------- prices
GENERIC = {"the", "inc", "corp", "corporation", "company", "companies", "group", "holdings", "holding", "limited", "common", "stock", "shares", "class", "new", "and", "international",
           "ordinary", "american", "depositary", "united", "national", "general", "first", "systems", "technologies", "technology", "industries", "energy", "financial", "communications"}


def _words(name: str) -> set:
    return {w for w in re.findall(r"[a-z0-9]+", name.lower().replace("'", "")) if len(w) > 1 and w not in GENERIC}


def listed_names() -> dict[str, str]:
    """Ticker -> company, for everything listed in the US today (Nasdaq Trader symbol directory)."""
    out = {}
    for f in ("nasdaqlisted", "otherlisted"):
        for line in _get(f"https://www.nasdaqtrader.com/dynamic/SymDir/{f}.txt").splitlines()[1:]:
            p = line.split("|")
            if len(p) > 6:
                out[p[0].replace(".", "-")] = p[1]
    return out


def _download(tickers: list[str], start: str) -> pd.DataFrame:
    """Month-end total-return prices, and the first day with a price in `attrs`."""
    import yfinance as yf
    logging.getLogger("yfinance").setLevel(logging.CRITICAL)
    parts, first = [], {}
    for i in range(0, len(tickers), 150):
        d = yf.download(tickers[i:i + 150], start=start, auto_adjust=False, progress=False, threads=True)
        if d is None or d.empty:
            continue
        d = d["Adj Close"]
        d = (d if isinstance(d, pd.DataFrame) else d.to_frame(tickers[i])).dropna(axis=1, how="all")
        d.index = pd.to_datetime(d.index).tz_localize(None).normalize()
        first.update({c: d[c].first_valid_index() for c in d.columns})
        parts.append(d.groupby(d.index.to_period("M")).last())
    px = pd.concat(parts, axis=1) if parts else pd.DataFrame()
    px.attrs["first"] = first
    return px


def assemble(key: str, companies: list[Company], user: dict, px: pd.DataFrame, first: dict, last_month: pd.Period,
             listed: dict[str, str]) -> Universe:
    """Join membership and prices, refusing every price history that may belong to another company or is junk."""
    begin = min(s[0] for c in companies for s in c.spells).to_period("M")
    months = pd.period_range(max(begin - 13, px.index[0]), last_month, freq="M")
    ends = months.to_timestamp(how="end").normalize()
    px = px.reindex(months)
    real = np.zeros(len(months))
    rets, mem, names, dropped = {}, {}, {}, 0
    for i, c in enumerate(companies):
        inside = np.zeros(len(months), bool)
        for a, b in c.spells:
            inside |= (ends >= a) & ((ends < b) if b is not None else True)
        real += inside
        t = c.ticker.replace(".", "-")
        if t not in px.columns or not inside.any():
            continue
        # the last company to use the ticker owns the history, and it must have traded when it joined
        if user.get(c.ticker) is not c or first[t] > max(c.spells[0][0], pd.Timestamp(months[0].start_time)) + pd.Timedelta(days=45):
            dropped += 1
            continue
        out = c.spells[-1][1]
        p = px[t].copy()
        if out is not None:
            alive = p.last_valid_index() > out.to_period("M") + 2
            if alive and (c.gone or not _words(c.name) & _words(listed.get(t, ""))):
                dropped += 1
                continue
            p[months > out.to_period("M") + (0 if c.gone else AFTER_EXIT)] = np.nan
        r = p.pct_change(fill_method=None)
        bad = r.abs() > JUMP
        if bad.any():   # hide a year around it, so the error is neither picked nor earned
            dropped += 1
            for k in np.flatnonzero(bad.to_numpy()):
                p.iloc[max(0, k - 12):k + 13] = np.nan
            r = p.pct_change(fill_method=None)
        col = f"{i}"
        rets[col], mem[col], names[col] = r, inside & p.notna().to_numpy(), f"{c.name} ({c.ticker})" if c.name != c.ticker else c.ticker
    R, M = pd.DataFrame(rets, index=months), pd.DataFrame(mem, index=months)
    cov = pd.Series(np.where(real > 0, M.sum(axis=1) / np.maximum(real, 1), np.nan), index=months)
    return Universe(key, R, M, cov, names, dropped)


def _countries(cache_dir: Path) -> Universe:
    with zipfile.ZipFile(_file(cache_dir, "F-F_International_Countries.zip")) as z:
        cols = {}
        for n in z.namelist():
            rows, on = {}, False
            for line in z.read(n).decode("latin1").splitlines():
                p = line.split()
                if p and re.fullmatch(r"\d{6}", p[0]):
                    rows[p[0]], on = float(p[1]), True
                elif on:
                    break   # only the first table: value-weighted dollar returns
            s = pd.Series(rows)
            s.index = pd.PeriodIndex([f"{i[:4]}-{i[4:]}" for i in s.index], freq="M")
            name = n.rsplit(".", 1)[0]
            cols[COUNTRY.get(name, name)] = s.where(s > -99) / 100
    return _plain("countries", pd.DataFrame(cols).sort_index())


def _file(cache_dir: Path, name: str) -> Path:
    path = cache_dir / name
    if not path.exists() or time.time() - path.stat().st_mtime > MAX_AGE:
        r = requests.get(FF.BASE + name, headers={"User-Agent": "portfolio-dashboard"}, timeout=60)
        r.raise_for_status()
        path.write_bytes(r.content)
    return path


def _plain(key: str, df: pd.DataFrame) -> Universe:
    return Universe(key, df, df.notna(), pd.Series(1.0, index=df.index), {c: c for c in df.columns})


def load(key: str, cache_dir: Path, tickers: list[str] | None = None) -> Universe:
    """A universe, cached for a month. The first load of an index takes a few minutes: it downloads every former member."""
    if key == "countries":
        return _countries(cache_dir)
    if key == "industries":
        from . import alphatest as AT
        df = AT._french_monthly("49_Industry_Portfolios", cache_dir)
        return _plain(key, df)
    last = pd.Timestamp.today().to_period("M") - 1
    if key == "tickers":
        px = _download(sorted(tickers), "1990-01-01")
        if px.shape[1] < 2:
            raise ValueError("no prices found for these tickers; use Yahoo symbols such as ASML.AS")
        px = px[px.index <= last]
        r = px.pct_change(fill_method=None)
        r = r.where(r.abs() <= JUMP)
        return Universe(key, r, px.notna(), pd.Series(np.nan, index=r.index), {c: c for c in r.columns})
    if key not in ("sp500", "nasdaq100"):
        raise ValueError(f"unknown universe {key}")
    path = cache_dir / f"universe_{key}.pkl"
    with _lock:   # tools run in parallel; download once
        if path.exists() and time.time() - path.stat().st_mtime < MAX_AGE:
            try:
                return pd.read_pickle(path)
            except Exception:
                log.warning("Unreadable cache %s, downloading again", path.name)
        try:
            u = _build(key, last)
        except Exception:
            if path.exists():   # an older copy beats no answer
                log.exception("Could not refresh %s", key)
                return pd.read_pickle(path)
            raise
        pd.to_pickle(u, path)
        return u


def _build(key: str, last: pd.Period) -> Universe:
    if key == "sp500":
        start, changes = (pd.read_csv(io.StringIO(_get(SP500 + f"sp500_{n}.csv")), keep_default_na=False, na_values=[""]) for n in ("start", "changes"))
        companies, user = sp500_companies(start, changes)
        since = "1994-12-01"
    else:
        with ThreadPoolExecutor(8) as ex:
            texts = list(ex.map(lambda y: _get(N100.format(y)), range(2003, last.year + 1)))
        companies, user = nasdaq_companies(texts)
        # this list has no company names; take them from the S&P 500 history where the same ticker was in both at the time
        start, changes = (pd.read_csv(io.StringIO(_get(SP500 + f"sp500_{n}.csv")), keep_default_na=False, na_values=[""]) for n in ("start", "changes"))
        known = [(c.ticker, c.name, c.spells[0][0], c.spells[-1][1] or pd.Timestamp.max) for c in sp500_companies(start, changes)[0]]
        for c in companies:
            c.name = next((n for t, n, a, b in known if t == c.ticker and a <= (c.spells[-1][1] or pd.Timestamp.max) and b >= c.spells[0][0]), c.name)
        since = "2001-12-01"
    px = _download(sorted({c.ticker.replace(".", "-") for c in companies}), since)
    current = [c.ticker.replace(".", "-") for c in companies if c.spells[-1][1] is None]
    if sum(t in px.columns for t in current) < 0.9 * len(current):
        raise RuntimeError("Yahoo returned too few prices (it limits large downloads); try again in an hour")
    return assemble(key, companies, user, px[px.index <= last], px.attrs["first"], last, listed_names())
