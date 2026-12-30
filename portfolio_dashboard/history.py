"""Reconstructs the real account history from Trading 212 orders, transactions and dividends.

Holdings and cash are rebuilt backwards from today's actual quantities and cash balance, so the
latest point always matches the account exactly and earlier points are as good as the history data.
"""
from __future__ import annotations

from datetime import datetime

import numpy as np
import pandas as pd

EXTERNAL = {"DEPOSIT", "WITHDRAW", "TRANSFER"}          # money moving into / out of the account
INCOME = {"INTEREST_ON_FREE_CASH", "LENDING_INTEREST"}


def _local_date(ts: str) -> pd.Timestamp:
    return pd.Timestamp(ts).tz_convert("Europe/Amsterdam").tz_localize(None).normalize()


def fills_frame(orders: list[dict]) -> pd.DataFrame:
    """One row per fill, with quantities restated in today's (post-split) share units."""
    rows = []
    for it in orders:
        f = it.get("fill")
        if not f or f.get("quantity") is None:
            continue
        o = it["order"]
        wi = f.get("walletImpact") or {}
        rows.append({"date": _local_date(f["filledAt"]), "ts": f["filledAt"], "ticker": o["ticker"],
                     "name": (o.get("instrument") or {}).get("name", o["ticker"]),
                     "isin": (o.get("instrument") or {}).get("isin"),
                     "currency": (o.get("instrument") or {}).get("currency"),
                     "side": o["side"], "type": f.get("type"), "qty": float(f["quantity"]), "wallet_ccy": wi.get("currency"),
                     "price": f.get("price"), "net_value": float(wi.get("netValue") or 0),
                     "realised": wi.get("realisedProfitLoss"), "fx": wi.get("fxRate"),
                     "taxes": sum(float(t.get("quantity") or 0) for t in wi.get("taxes") or []),
                     "source": o.get("initiatedFrom")})
    df = pd.DataFrame(rows)
    if df.empty:
        return df
    df = df.sort_values("ts").reset_index(drop=True)
    # Stock splits arrive as a SELL of the old quantity and a BUY of the new one at the same time.
    df["adj_qty"] = df["qty"]
    for (t, ts), g in df[df["type"] == "STOCK_SPLIT"].groupby(["ticker", "ts"]):
        old = -g.loc[g["qty"] < 0, "qty"].sum()
        new = g.loc[g["qty"] > 0, "qty"].sum()
        if old > 0 and new > 0:
            ratio = new / old
            earlier = (df["ticker"] == t) & (df["ts"] < ts)
            df.loc[earlier, "adj_qty"] *= ratio
    return df


def _to_base(amount: float, ccy: str, date: pd.Timestamp, base: str, fx: dict[str, pd.Series]) -> float:
    if not ccy or ccy == base:
        return amount
    s = fx.get(ccy)
    if s is None or s.empty:
        return amount
    rate = s.asof(date) if date >= s.index[0] else s.iloc[0]
    return amount * float(rate)


def conversion_refs(transactions: list[dict]) -> set[str]:
    """Currency conversions inside the account show up as a WITHDRAW in one currency and a DEPOSIT
    in another at the same timestamp. They are internal, not deposits or spending."""
    by_time: dict[str, list[dict]] = {}
    for t in transactions or []:
        if t.get("type") in ("DEPOSIT", "WITHDRAW"):
            by_time.setdefault(t["dateTime"], []).append(t)
    refs = set()
    for group in by_time.values():
        kinds = {(t["type"], t.get("currency")) for t in group}
        ccys = {c for _, c in kinds}
        if len(ccys) > 1 and {k for k, _ in kinds} == {"DEPOSIT", "WITHDRAW"}:
            refs |= {t["reference"] for t in group}
    return refs


def cash_events(transactions: list[dict], dividends: list[dict], fills: pd.DataFrame,
                base: str, fx: dict[str, pd.Series]) -> pd.DataFrame:
    """Every cash movement in account currency: kind, date, amount (+ in, - out)."""
    rows = []
    conv = conversion_refs(transactions)
    for t in transactions or []:
        d = _local_date(t["dateTime"])
        kind = "FX_CONVERSION" if t.get("reference") in conv else t["type"]
        rows.append({"date": d, "kind": kind, "amount": _to_base(float(t["amount"]), t.get("currency"), d, base, fx)})
    for dv in dividends or []:
        d = _local_date(dv["paidOn"])
        rows.append({"date": d, "kind": "DIVIDEND", "amount": _to_base(float(dv.get("amount") or 0), dv.get("currency"), d, base, fx),
                     "ticker": dv.get("ticker")})
    if not fills.empty:
        trades = fills[fills["type"] != "STOCK_SPLIT"]
        for r in trades.itertuples():
            sign = -1 if r.side == "BUY" else 1
            amt = sign * abs(r.net_value)
            ccy = getattr(r, "wallet_ccy", None)
            if isinstance(ccy, str) and ccy and ccy != base:
                amt = _to_base(amt, ccy, r.date, base, fx)
            rows.append({"date": r.date, "kind": r.side, "amount": amt, "ticker": r.ticker})
    return pd.DataFrame(rows)


def reconstruct(fills: pd.DataFrame, events: pd.DataFrame, qty_now: dict[str, float], cash_now: float,
                prices_base: pd.DataFrame, sym_of: dict[str, str], cash_pending: float = 0.0) -> pd.DataFrame | None:
    """Daily account value, holdings value, cash and external flows.

    cash_now is the API's cash; cash_pending is money Trading 212 still counts in the account value but not in
    cash (card payments approved but not yet booked). When the transaction history is complete (the ledger
    summed forward from zero never goes meaningfully negative), cash is built FORWARD from the account's
    opening, so every past day is exact; whatever today's balance doesn't match is booked as a flow today.
    Otherwise cash is rebuilt backwards from today's balance (older history missing)."""
    if fills.empty and events.empty:
        return None
    start = min(fills["date"].min() if not fills.empty else pd.Timestamp.max,
                events["date"].min() if not events.empty else pd.Timestamp.max)
    today = pd.Timestamp(datetime.now().date())
    idx = pd.date_range(start, today, freq="D")

    tickers = sorted(set(qty_now) | set(fills["ticker"] if not fills.empty else []))
    trade_fills = fills[fills["type"] != "STOCK_SPLIT"] if not fills.empty else fills
    q_change = (trade_fills.pivot_table(index="date", columns="ticker", values="adj_qty", aggfunc="sum")
                .reindex(index=idx, columns=tickers).fillna(0.0)) if not fills.empty else pd.DataFrame(0.0, idx, tickers)
    # quantity at end of day d = today's quantity - changes that happened after d
    after = q_change[::-1].cumsum()[::-1].shift(-1).fillna(0.0)
    qty = pd.DataFrame({t: qty_now.get(t, 0.0) for t in tickers}, index=idx) - after
    qty = qty.where(qty.abs() > 1e-6, 0.0)

    # price per share in account currency; fall back to fill prices for unmapped instruments
    px = pd.DataFrame(index=idx)
    for t in tickers:
        s = sym_of.get(t)
        if s and s in prices_base.columns:
            px[t] = prices_base[s].reindex(idx).ffill()
        if t not in px or px[t].isna().all():
            f = trade_fills[trade_fills["ticker"] == t] if not fills.empty else pd.DataFrame()
            if len(f):
                per_share = (f["net_value"].abs() / f["adj_qty"].abs()).replace([np.inf], np.nan)
                px[t] = pd.Series(per_share.values, index=f["date"]).groupby(level=0).last().reindex(idx).ffill()
        if t in px:
            px[t] = px[t].bfill()
            # Calibrate against actual fill prices: corrects later reverse splits that Yahoo applies retroactively
            f = trade_fills[trade_fills["ticker"] == t] if not fills.empty else pd.DataFrame()
            if len(f):
                fill_px = f["net_value"].abs() / f["adj_qty"].abs()
                ratio = float(np.nanmedian(px[t].reindex(f["date"]).values / fill_px.values))
                if np.isfinite(ratio) and not 0.8 < ratio < 1.25:
                    px[t] = px[t] / ratio
    holdings_value = (qty[px.columns] * px).sum(axis=1, min_count=1).fillna(0.0)

    if events.empty:
        cash_change = pd.Series(0.0, index=idx)
        flows = pd.Series(0.0, index=idx)
    else:
        cash_change = events.groupby("date")["amount"].sum().reindex(idx).fillna(0.0)
        ext = events[events["kind"].isin(EXTERNAL)]
        flows = ext.groupby("date")["amount"].sum().reindex(idx).fillna(0.0)
    target_now = cash_now + cash_pending
    ledger = cash_change.cumsum()
    forward = (not events.empty) and float(ledger.min()) > -100.0
    residual = 0.0
    if forward:
        residual = target_now - float(ledger.iloc[-1])
        cash = ledger.copy()
        cash.iloc[-1] += residual
        flows = flows.copy()
        flows.iloc[-1] += residual          # unmatched difference: money in/out today, not a gain or loss
    else:
        cash = target_now - cash_change[::-1].cumsum()[::-1].shift(-1).fillna(0.0)

    out = pd.DataFrame({"value": holdings_value + cash, "invested": holdings_value, "cash": cash, "flow": flows})
    out["net_deposits"] = flows.cumsum()
    # Profit split: trading P/L = holdings value minus the net cash spent buying them (realised + unrealised)
    if not events.empty:
        by_kind = events.pivot_table(index="date", columns="kind", values="amount", aggfunc="sum").reindex(idx).fillna(0.0)
        col = lambda *k: sum((by_kind[c] for c in k if c in by_kind), pd.Series(0.0, index=idx))
        net_bought = -(col("BUY", "SELL")).cumsum()
        out["trading_pnl"] = holdings_value - net_bought
        out["income"] = col("INTEREST_ON_FREE_CASH", "LENDING_INTEREST", "DIVIDEND").cumsum()
        out["fees"] = col("FEE").cumsum()
    else:
        out["trading_pnl"] = out["income"] = out["fees"] = 0.0
    out["total_gain"] = out["value"] - out["net_deposits"]
    # Time-weighted return: flows assumed at the end of the day
    prev = out["value"].shift(1)
    r = (out["value"] - out["flow"]) / prev - 1
    r[(prev < 50) | prev.isna()] = np.nan
    out["ret"] = r.clip(-0.5, 0.5)
    out.attrs["cash_residual"] = residual
    out.attrs["forward_ledger"] = forward
    out.attrs["cash_pending"] = cash_pending
    return out


def xirr(flows: pd.Series, final_value: float, final_date: pd.Timestamp) -> float | None:
    """Money-weighted annual return. flows: + deposits into the account, indexed by date."""
    cf = (-flows[flows != 0]).groupby(level=0).sum()
    cf.loc[final_date] = cf.get(final_date, 0.0) + final_value
    if cf.empty or (cf > 0).all() or (cf < 0).all():
        return None
    t = (cf.index - cf.index[0]).days.values / 365.25
    v = cf.values

    def npv(rate):
        return float(np.sum(v / (1 + rate) ** t))

    lo, hi = -0.95, 5.0
    if npv(lo) * npv(hi) > 0:
        return None
    for _ in range(200):
        mid = (lo + hi) / 2
        if npv(lo) * npv(mid) <= 0:
            hi = mid
        else:
            lo = mid
    return (lo + hi) / 2


def monthly_activity(events: pd.DataFrame) -> pd.DataFrame:
    if events.empty:
        return pd.DataFrame()
    e = events.copy()
    e["month"] = e["date"].dt.to_period("M").astype(str)
    group = {"DEPOSIT": "deposits", "WITHDRAW": "withdrawals", "TRANSFER": "transfers",
             "INTEREST_ON_FREE_CASH": "interest", "LENDING_INTEREST": "interest", "FEE": "fees",
             "DIVIDEND": "dividends", "BUY": "bought", "SELL": "sold"}
    e["group"] = e["kind"].map(group).fillna("other")
    m = e.pivot_table(index="month", columns="group", values="amount", aggfunc="sum").fillna(0.0)
    for c in group.values():
        if c not in m:
            m[c] = 0.0
    m["net_flow"] = m["deposits"] + m["withdrawals"] + m["transfers"]
    m["income"] = m["interest"] + m["dividends"]
    return m.sort_index()


def closed_and_realised(fills: pd.DataFrame, qty_now: dict[str, float]) -> pd.DataFrame:
    if fills.empty:
        return pd.DataFrame()
    t = fills[fills["type"] == "TRADE"].copy()
    t["realised"] = pd.to_numeric(t["realised"], errors="coerce").fillna(0.0)
    g = t.groupby("ticker").agg(name=("name", "last"), first=("date", "min"), last=("date", "max"),
                                trades=("qty", "size"), realised=("realised", "sum"),
                                bought=("net_value", lambda s: s[t.loc[s.index, "side"] == "BUY"].abs().sum()),
                                sold=("net_value", lambda s: s[t.loc[s.index, "side"] == "SELL"].abs().sum()))
    g["open"] = [qty_now.get(k, 0) > 0 for k in g.index]
    return g.sort_values("last", ascending=False)
