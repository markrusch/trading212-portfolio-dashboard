"""Card spending buckets, net savings and CFD-account transfers.

Amounts come from the Trading 212 API transactions; merchant names and categories come from the
CSV exports (joined on the transaction ID). Rules are simple keyword matches, editable in
config.toml under [spending.merchants].
"""
from __future__ import annotations

import csv
from pathlib import Path

import pandas as pd

from .history import _local_date, _to_base, conversion_refs

BUCKETS = ["Groceries", "Eating & drinking out", "Holidays & travel", "Transport", "Clothing", "Shopping & home",
           "Sport & entertainment", "Health & personal care", "Bills & subscriptions", "Other accounts (Revolut etc.)",
           "Other"]

# Keyword rules on the merchant name (lower-case substring), checked in order.
KEYWORDS: list[tuple[str, tuple[str, ...]]] = [
    ("Other accounts (Revolut etc.)", ("revolut", "wise ", "paypal", "tikkie", "bunq")),
    ("Groceries", ("albert heijn", "ah to go", "jumbo", "lidl", "aldi", "vomar", "dirk", "plus ", "spar", "coop",
                   "hoogvliet", "dekamarkt", "picnic", "ekoplaza", "waitrose", "morrisons", "tesco",
                   "sainsbury", "co-op", "marks & spencer", "m&s", "conad", "carrefour", "rewe", "edeka", "billa",
                   "bakker", "bakery", "butcher", "markt", "groente", "supermarkt",
                   "supermarket", "migros", "denner", "monoprix", "esselunga", "despar", "mercadona")),
    ("Holidays & travel", ("easyjet", "ryanair", "transavia", "klm", "lufthansa", "british airways", "vueling",
                           "wizz", "eurostar", "booking.com", "airbnb", "expedia", "hotel", "hostel", "yha",
                           "bergbahn", "seilbahn", "skipass", "ski ", "dolomiti", "rifugio", "hütte", "huette",
                           "gondel", "trainpal", "headout",
                           "camping", "getyourguide", "hertz", "sixt", "europcar",
                           "flixbus", "omio", "trainline")),
    ("Transport", ("transport for london", "tfl", "ns-", "ns ", "bck*ns", "gvb", "ret ", "htm", "arriva", "uber",
                   "bolt", "ov-chip", "shell", "bp ", "esso", "tango", "tinq", "total", "parking", "q-park",
                   "swapfiets", "fiets")),
    ("Bills & subscriptions", ("claude", "anthropic", "openai", "chatgpt", "netflix", "spotify", "apple.com",
                               "google", "microsoft", "adobe", "disney", "videoland", "kpn", "odido", "vodafone",
                               "ziggo", "t-mobile", "simyo", "eneco", "vattenfall", "essent")),
    ("Health & personal care", ("etos", "kruidvat", "apotheek", "pharmacy", "boots", "salon", "barber", "kapper",
                                "grooming", "tandarts", "dentist", "fysio", "huisarts")),
    ("Sport & entertainment", ("basic-fit", "basic fit", "playtomic", "padel",
                               "pathe", "pathé", "vue ", "cinema", "theatre", "theater", "ticketmaster",
                               "museum", "concert", "festival")),
    ("Clothing", ("uniqlo", "zara", "h&m", "arket", "cos ", "g-star", "mango", "foot locker", "nike", "adidas",
                  "fillingpieces", "filling pieces", "suitsupply", "zalando")),
    ("Shopping & home", ("amazon", "bol.com", "coolblue", "mediamarkt", "hema", "action", "ikea", "hubo", "gamma",
                         "praxis", "blokker", "kickstarter", "decathlon", "primark")),
]

CATEGORY_BUCKET = {
    "RETAIL_STORES": "Shopping & home", "RESTAURANTS": "Eating & drinking out", "SERVICE_PROVIDERS": "Other",
    "ENTERTAINMENT": "Sport & entertainment", "TRANSPORT": "Transport", "AUTOMOBILE": "Transport",
    "AUTOMOBILE_RENTAL": "Holidays & travel", "CLOTHING_STORES": "Clothing", "UTILITIES": "Bills & subscriptions",
    "HOTELS": "Holidays & travel", "AIRLINES": "Holidays & travel", "PERSONAL_SERVICES": "Health & personal care",
    "GOVERNMENT_SERVICES": "Bills & subscriptions", "BUSINESS_SERVICES": "Other", "CONTRACTED_SERVICES": "Other",
    "MISCELLANEOUS": "Other", "OTHER": "Other",
}
# Canteens / food courts are filed as "service providers" by the card network
FOOD_WORDS = ("food", "kantine", "canteen", "cafe", "café", "coffee", "lunch", "bar ", "restaurant", "doner", "döner",
              "pizza", "sushi", "burger", "kitchen", "grill")
TRAVEL_ANCHOR = "Holidays & travel"
TRIP_REBUCKET = {"Eating & drinking out", "Groceries", "Transport", "Sport & entertainment"}


def load_exports(folder: Path) -> pd.DataFrame:
    rows = []
    for f in sorted(folder.glob("export_*.csv")):
        with open(f, encoding="utf-8-sig", newline="") as fh:
            rows += list(csv.DictReader(fh))
    if not rows:
        return pd.DataFrame(columns=["ID", "Action", "Merchant name", "Merchant category"])
    df = pd.DataFrame(rows).drop_duplicates("ID", keep="last")
    return df.set_index("ID")


def bucket_for(merchant: str, category: str, overrides: dict[str, str]) -> str:
    m = (merchant or "").lower()
    for key, bucket in overrides.items():
        if key.lower() in m:
            return bucket
    padded = f" {m} "
    for bucket, words in KEYWORDS:
        if any(w in padded for w in words):
            return bucket
    if category == "SERVICE_PROVIDERS" and any(w in padded for w in FOOD_WORDS):
        return "Eating & drinking out"
    return CATEGORY_BUCKET.get(category or "", "Other")


def _detect_trips(card: pd.DataFrame, max_gap: int = 4, max_span: int = 16) -> list[dict]:
    """Groups days with travel spending (flights, hotels, ski lifts, ...) into trips."""
    anchors = card[card["bucket"] == TRAVEL_ANCHOR].sort_values("date")
    trips, cur = [], None
    for _, r in anchors.iterrows():
        if cur and (r["date"] - cur["end"]).days <= max_gap and (r["date"] - cur["start"]).days <= max_span:
            cur["end"] = r["date"]
            cur["anchors"].append(r["merchant"])
        else:
            if cur:
                trips.append(cur)
            cur = {"start": r["date"], "end": r["date"], "anchors": [r["merchant"]]}
    if cur:
        trips.append(cur)
    # a trip needs at least two travel signals on different days, or one big one
    out = []
    for t in trips:
        days = card[(card["date"] >= t["start"]) & (card["date"] <= t["end"]) & (card["bucket"] == TRAVEL_ANCHOR)]
        if t["end"] > t["start"] or days["spend"].sum() > 250:
            out.append(t)
    return out


def build(transactions: list[dict], exports: pd.DataFrame, dividends_by_month: pd.Series, base: str,
          fx: dict[str, pd.Series], overrides: dict[str, str]) -> dict:
    rows = []
    conv = conversion_refs(transactions)
    for t in transactions or []:
        if t.get("reference") in conv:
            continue  # EUR <-> GBP conversions inside the account
        d = _local_date(t["dateTime"])
        amt = _to_base(float(t["amount"]), t.get("currency"), d, base, fx)
        ex = exports.loc[t["reference"]] if t.get("reference") in exports.index else None
        action = ex["Action"] if ex is not None else None
        kind = t["type"]
        if kind == "TRANSFER":
            group = "CFD account"
        elif kind == "DEPOSIT":
            group = {"Spending cashback": "Cashback", "Card credit": "Refunds"}.get(action, "Deposits")
        elif kind == "WITHDRAW":
            if action == "Card debit":
                group = "Card spending"
            elif action == "Withdrawal":
                group = "To bank account"
            elif ex is None and abs(amt) < 2500:
                group = "Card spending"   # newer than the latest export: no merchant yet
            else:
                group = "To bank account"
        elif kind in ("INTEREST_ON_FREE_CASH", "LENDING_INTEREST"):
            group = "Interest"
        elif kind == "FEE":
            group = "Fees"
        else:
            group = kind.title()
        merchant = ex["Merchant name"] if ex is not None else ""
        category = ex["Merchant category"] if ex is not None else ""
        rows.append({"date": d, "ref": t.get("reference"), "group": group, "amount": amt, "currency": t.get("currency"),
                     "merchant": merchant or "", "category": category or "", "notes": (ex["Notes"] if ex is not None else "") or ""})
    df = pd.DataFrame(rows)
    if df.empty:
        return {}
    df["month"] = df["date"].dt.to_period("M").astype(str)

    card = df[df["group"].isin(["Card spending", "Refunds"])].copy()
    card["spend"] = -card["amount"]
    card["bucket"] = [bucket_for(m, c, overrides) if m else "Not yet categorised"
                      for m, c in zip(card["merchant"], card["category"])]
    trips = _detect_trips(card[card["group"] == "Card spending"])
    card["trip"] = None
    for i, t in enumerate(trips):
        inside = (card["date"] >= t["start"] - pd.Timedelta(days=2)) & (card["date"] <= t["end"] + pd.Timedelta(days=2))
        card.loc[inside, "trip"] = i
        card.loc[inside & card["bucket"].isin(TRIP_REBUCKET), "bucket"] = "Holidays & travel"
        t["spend"] = float(card.loc[inside, "spend"].sum())
        t["transactions"] = int(inside.sum())

    # monthly table
    m = df.pivot_table(index="month", columns="group", values="amount", aggfunc="sum").fillna(0.0)
    for c in ("Deposits", "Cashback", "Refunds", "Card spending", "To bank account", "CFD account", "Interest", "Fees"):
        if c not in m:
            m[c] = 0.0
    m["Dividends"] = dividends_by_month.reindex(m.index).fillna(0.0) if dividends_by_month is not None else 0.0
    m["money_in"] = m["Deposits"] + m["Cashback"] + m["Refunds"]
    m["spending"] = -m["Card spending"]
    m["net_saving"] = m["Deposits"] + m["Cashback"] + m["Refunds"] + m["Card spending"] + m["To bank account"]
    m["cfd_in"] = df[(df["group"] == "CFD account") & (df["amount"] > 0)].groupby("month")["amount"].sum().reindex(m.index).fillna(0.0)
    m["cfd_out"] = df[(df["group"] == "CFD account") & (df["amount"] < 0)].groupby("month")["amount"].sum().reindex(m.index).fillna(0.0)
    by_bucket = card.pivot_table(index="month", columns="bucket", values="spend", aggfunc="sum").reindex(m.index).fillna(0.0)

    cfd = df[df["group"] == "CFD account"].sort_values("date")
    merchants = (card[card["group"] == "Card spending"].groupby("merchant")
                 .agg(spend=("spend", "sum"), count=("spend", "size"), bucket=("bucket", lambda s: s.mode().iat[0]),
                      last=("date", "max")).sort_values("spend", ascending=False))
    return {
        "monthly": m.sort_index(), "by_bucket": by_bucket, "card": card.sort_values("date", ascending=False),
        "cfd": cfd, "trips": trips, "merchants": merchants,
        "export_coverage": (exports.index.size, exports["Time (UTC)"].max() if "Time (UTC)" in exports else None),
    }
