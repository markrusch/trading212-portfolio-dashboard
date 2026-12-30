"""A fictional account in the Trading 212 API shape, used by --demo.

Three years of made-up deposits, card payments, trades, interest and dividends. Trades are priced with real market
closes from Yahoo, and positions and cash are derived from that ledger, so every tab has consistent data. The
generator is seeded: the same day always gives the same account. Merchants are invented.
"""
from __future__ import annotations

import random
from datetime import date, timedelta

import pandas as pd
import yfinance as yf

MONTHS = 35             # length of the fictional history
OPENING_DEPOSIT = 24_000.0
SALARY = 2_900.0        # deposited every month
MONTHLY_INVEST = 1_050.0

SAMPLE = [  # T212 ticker, Yahoo symbol, name, ISIN, instrument currency, type, share of each investment, dividend yield
    ("IWDAa_EQ", "IWDA.AS", "iShares Core MSCI World UCITS ETF (Acc)", "IE00B4L5Y983", "EUR", "ETF", 0.40, 0.0),
    ("SXR8d_EQ", "SXR8.DE", "iShares Core S&P 500 UCITS ETF (Acc)", "IE00B5BMR087", "EUR", "ETF", 0.16, 0.0),
    ("IS3Nd_EQ", "IS3N.DE", "iShares Core MSCI EM IMI UCITS ETF (Acc)", "IE00BKM4GZ66", "EUR", "ETF", 0.16, 0.0),
    ("ASMLa_EQ", "ASML.AS", "ASML Holding", "NL0010273215", "EUR", "STOCK", 0.05, 0.008),
    ("SAPd_EQ", "SAP.DE", "SAP", "DE0007164600", "EUR", "STOCK", 0.05, 0.010),
    ("SHELl_EQ", "SHEL.L", "Shell", "GB00BP6MXD84", "GBX", "STOCK", 0.06, 0.038),
    ("AAPL_US_EQ", "AAPL", "Apple", "US0378331005", "USD", "STOCK", 0.05, 0.005),
    ("MSFT_US_EQ", "MSFT", "Microsoft", "US5949181045", "USD", "STOCK", 0.05, 0.007),
    ("NVDA_US_EQ", "NVDA", "NVIDIA", "US67066G1040", "USD", "STOCK", 0.02, 0.0),
]
YAHOO = {row[0]: row[1] for row in SAMPLE}

# Used instead of the [rebalance] section of config.toml, so a demo never shows real targets.
REBALANCE = {
    "IWDAa_EQ": {"target": 42, "low": 36, "high": 48},
    "IS3Nd_EQ": {"target": 15, "low": 12, "high": 18},
    "EUNAd_EQ": {"target": 5, "low": 3, "high": 7, "name": "iShares Core Global Aggregate Bond EUR Hedged (Acc)",
                 "symbol": "EUNA.DE"},
}

MERCHANTS = [  # name, Trading 212 category, payments per month, lowest and highest amount
    ("Greenfield Supermarket", "RETAIL_STORES", 6, 14, 62),
    ("Northside Bakery", "RETAIL_STORES", 3, 4, 13),
    ("Cafe Meridian", "RESTAURANTS", 3, 5, 18),
    ("Trattoria Fontana", "RESTAURANTS", 2, 24, 68),
    ("City Transit", "TRANSPORT", 4, 3, 24),
    ("Fibrelink Internet", "UTILITIES", 1, 42, 42),
    ("Streamline TV", "UTILITIES", 1, 13, 13),
    ("Oak Street Pharmacy", "PERSONAL_SERVICES", 1, 8, 34),
    ("Riverside Climbing Gym", "ENTERTAINMENT", 1, 39, 39),
    ("Threadworks", "CLOTHING_STORES", 1, 25, 120),
    ("Homestead Living", "RETAIL_STORES", 1, 18, 140),
]
TRIPS = {2: ("Alpine Lodge Hotel", "Summit Airlines", 640), 7: ("Hotel Miramar", "Coastline Airways", 880),
         10: ("Old Town Hostel", "Coastline Airways", 310)}   # month of the year: hotel, airline, hotel bill


def _prices() -> pd.DataFrame:
    """Daily closes in EUR (split-adjusted, not dividend-adjusted), one column per Yahoo symbol."""
    syms = list(YAHOO.values())
    raw = yf.download(syms + ["USDEUR=X", "GBPEUR=X"], period="4y", auto_adjust=False, progress=False)["Close"].ffill().bfill()
    fx = {"EUR": 1.0, "USD": raw["USDEUR=X"], "GBX": raw["GBPEUR=X"] / 100}
    return pd.DataFrame({row[1]: raw[row[1]] * fx[row[4]] for row in SAMPLE})


def build_ledger(prices: pd.DataFrame, today: date | None = None, base: str = "EUR") -> dict:
    """The fictional account as of `today`. `prices` holds daily closes in the base currency per Yahoo symbol."""
    today = today or date.today()
    rng = random.Random(212)
    txns, orders, divs, exports = [], [], [], []
    qty = {row[0]: 0.0 for row in SAMPLE}
    cost = dict(qty)
    first_buy: dict[str, str] = {}
    cash = realised = 0.0
    n = 0

    def stamp(d: date, hour: int = 10) -> str:
        return f"{d.isoformat()}T{hour:02d}:00:00Z"

    def book(d: date, kind: str, amount: float, action: str = "", merchant: str = "", category: str = "") -> None:
        nonlocal cash, n
        if d > today:
            return
        n += 1
        ref, amount = f"demo-{n:05d}", round(amount, 2)
        cash += amount
        txns.append({"type": kind, "amount": amount, "currency": base, "dateTime": stamp(d), "reference": ref})
        if action:
            exports.append({"ID": ref, "Action": action, "Time (UTC)": f"{d.isoformat()} 10:00:00", "Notes": "",
                            "Merchant name": merchant, "Merchant category": category})

    def trade(d: date, row: tuple, eur: float) -> None:
        """Buy (eur > 0) or sell (eur < 0) at that day's close."""
        nonlocal cash, realised
        if d > today:
            return
        ticker, symbol, name, isin, ccy = row[:5]
        price = float(prices[symbol].asof(pd.Timestamp(d)))
        q = round(eur / price, 4)
        net, gain = abs(q * price), None
        if q > 0:
            cost[ticker] += net
            first_buy.setdefault(ticker, stamp(d))
        else:
            part = cost[ticker] * -q / qty[ticker]
            cost[ticker] -= part
            gain = net - part
            realised += gain
        qty[ticker] += q
        cash -= q * price
        orders.append({"order": {"ticker": ticker, "side": "BUY" if q > 0 else "SELL", "initiatedFrom": "DEMO",
                                 "instrument": {"name": name, "isin": isin, "currency": ccy}},
                       "fill": {"quantity": q, "filledAt": stamp(d, 14), "price": price, "type": "TRADE",
                                "walletImpact": {"currency": base, "netValue": net, "realisedProfitLoss": gain,
                                                 "fxRate": None, "taxes": []}}})

    start = (pd.Timestamp(today).to_period("M") - MONTHS).to_timestamp().date()
    book(start, "DEPOSIT", OPENING_DEPOSIT, "Deposit")
    for i in range(MONTHS + 1):
        first = (pd.Timestamp(start) + pd.DateOffset(months=i)).date()
        day = lambda k, first=first: first + timedelta(days=k - 1)
        book(day(1), "DEPOSIT", SALARY + 25 * (i // 6), "Deposit")
        amount = 17_000.0 if i == 0 else MONTHLY_INVEST
        for row in SAMPLE:
            trade(day(4), row, amount * row[6])
        if i == 22:     # one partial sale, so realised P/L has something to show
            nvda = SAMPLE[-1]
            trade(day(16), nvda, -0.4 * qty[nvda[0]] * float(prices[nvda[1]].asof(pd.Timestamp(day(16)))))
        for name, category, times, low, high in MERCHANTS:
            for _ in range(times):
                book(day(rng.randint(2, 28)), "WITHDRAW", -rng.uniform(low, high), "Card debit", name, category)
        if first.month in TRIPS:
            hotel, airline, bill = TRIPS[first.month]
            book(day(12), "WITHDRAW", -rng.uniform(140, 260), "Card debit", airline, "AIRLINES")
            book(day(15), "WITHDRAW", -bill * rng.uniform(0.9, 1.1), "Card debit", hotel, "HOTELS")
        book(day(3), "WITHDRAW", -760.0, "Withdrawal")      # rent, paid from a bank account
        book(day(28), "INTEREST_ON_FREE_CASH", max(cash, 0) * 0.02 / 12, "Interest on cash")
        if first.month % 3 == 0:
            for ticker, symbol, name, *_, dividend_yield in SAMPLE:
                paid = day(20)
                if dividend_yield and qty[ticker] > 0 and paid <= today:
                    price = float(prices[symbol].asof(pd.Timestamp(paid)))
                    value = round(qty[ticker] * price * dividend_yield / 4, 2)
                    cash += value
                    divs.append({"ticker": ticker, "instrument": {"name": name}, "amount": value, "currency": base,
                                 "paidOn": stamp(paid), "quantity": round(qty[ticker], 4),
                                 "reference": f"demo-div-{len(divs) + 1}", "type": "ORDINARY"})

    positions = []
    for ticker, symbol, name, isin, ccy, *_ in SAMPLE:
        price = float(prices[symbol].iloc[-1])
        value = qty[ticker] * price
        positions.append({
            "instrument": {"ticker": ticker, "name": name, "isin": isin, "currency": ccy},
            "quantity": qty[ticker], "averagePricePaid": cost[ticker] / qty[ticker], "currentPrice": price,
            "createdAt": first_buy[ticker],
            "walletImpact": {"currency": base, "currentValue": value, "totalCost": cost[ticker],
                             "unrealizedProfitLoss": value - cost[ticker], "fxImpact": None},
        })
    invested = sum(p["walletImpact"]["currentValue"] for p in positions)
    total_cost = sum(cost.values())
    summary = {"id": 0, "currency": base, "totalValue": invested + cash,
               "cash": {"availableToTrade": cash, "inPies": 0.0, "reservedForOrders": 0.0},
               "investments": {"currentValue": invested, "totalCost": total_cost,
                               "unrealizedProfitLoss": invested - total_cost, "realizedProfitLoss": realised}}
    instruments = {r[0]: {"ticker": r[0], "name": r[2], "isin": r[3], "currencyCode": r[4], "type": r[5]} for r in SAMPLE}
    return {"summary": summary, "positions": positions, "instruments": instruments, "transactions": txns,
            "dividends": divs, "orders": orders, "exports": pd.DataFrame(exports).set_index("ID"), "symbols": dict(YAHOO)}


def demo_account() -> dict:
    return build_ledger(_prices())
