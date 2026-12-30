"""Country look-through exposure and country risk (Damodaran country risk premiums)."""
from __future__ import annotations

import re
import time
from pathlib import Path

import pandas as pd
import requests

DAMODARAN_URL = "https://pages.stern.nyu.edu/~adamodar/pc/datasets/ctryprem.xlsx"

# Approximate index country weights (%), used to look through diversified ETFs.
# Rounded index composition as of late 2025; good enough for risk attribution.
TEMPLATES: dict[str, dict[str, float]] = {
    "ACWI": {"United States": 64, "Japan": 4.8, "United Kingdom": 3.2, "China": 3.0, "Canada": 2.9,
             "France": 2.3, "Taiwan": 2.2, "Switzerland": 2.1, "Germany": 2.1, "India": 1.8,
             "Australia": 1.6, "Korea": 1.2, "Netherlands": 1.1, "Sweden": 0.8, "Spain": 0.7,
             "Italy": 0.7, "Denmark": 0.5, "Brazil": 0.5, "Other": 5.5},
    "WORLD": {"United States": 72, "Japan": 5.3, "United Kingdom": 3.4, "Canada": 3.1, "France": 2.5,
              "Switzerland": 2.3, "Germany": 2.3, "Australia": 1.7, "Netherlands": 1.2, "Sweden": 0.9,
              "Spain": 0.8, "Italy": 0.8, "Denmark": 0.6, "Hong Kong": 0.5, "Singapore": 0.4, "Other": 2.2},
    "EM": {"China": 27, "Taiwan": 20, "India": 17, "Korea": 11, "Brazil": 4.2, "Saudi Arabia": 3.4,
           "South Africa": 3.2, "Mexico": 1.9, "United Arab Emirates": 1.4, "Malaysia": 1.3,
           "Indonesia": 1.3, "Thailand": 1.2, "Poland": 0.9, "Other": 6.2},
    "EUROPE": {"United Kingdom": 22, "France": 16, "Switzerland": 15, "Germany": 14, "Netherlands": 7,
               "Spain": 5, "Sweden": 5, "Italy": 4.5, "Denmark": 4, "Finland": 1.5, "Belgium": 1.5,
               "Other": 4.5},
    "EUROZONE": {"France": 32, "Germany": 29, "Netherlands": 14, "Spain": 10, "Italy": 8,
                 "Finland": 2.5, "Belgium": 2.5, "Other": 2},
    "US": {"United States": 100},
    "UK": {"United Kingdom": 100},
    "JAPAN": {"Japan": 100},
    "CHINA": {"China": 100},
    "INDIA": {"India": 100},
    "PACIFIC": {"Japan": 65, "Australia": 22, "Hong Kong": 7, "Singapore": 4, "Other": 2},
    # Sector / style indices with their own country mix
    "SEMICONDUCTORS": {"United States": 74, "Taiwan": 12, "Netherlands": 6, "Japan": 4, "Korea": 2, "Other": 2},
    "ROBOTICS": {"United States": 52, "Japan": 20, "Taiwan": 6, "Switzerland": 4, "Korea": 4, "Germany": 3,
                 "Netherlands": 2, "Other": 9},
    "WORLD_SMALL": {"United States": 60, "Japan": 11, "United Kingdom": 4.5, "Canada": 3.5, "Australia": 3,
                    "Switzerland": 2, "Sweden": 2, "Germany": 2, "France": 1.5, "Italy": 1.5, "Other": 9},
    "EM_SMALL": {"India": 26, "Taiwan": 22, "Korea": 12, "China": 10, "Saudi Arabia": 4, "South Africa": 4,
                 "Brazil": 4, "Malaysia": 3, "Thailand": 3, "Other": 12},
    "EURO_BANKS": {"Spain": 27, "Italy": 22, "France": 20, "Germany": 12, "Netherlands": 10, "Belgium": 4,
                   "Other": 5},
}

# Equity index names that pin a fund to one country
INDEX_COUNTRY = {"AEX": "Netherlands", "DAX": "Germany", "MDAX": "Germany", "CAC 40": "France", "CAC40": "France",
                 "FTSE MIB": "Italy", "IBEX": "Spain", "SMI": "Switzerland", "OMX": "Sweden", "KOSPI": "Korea",
                 "HANG SENG": "China", "CSI 300": "China", "NIFTY": "India", "SENSEX": "India", "BEL 20": "Belgium",
                 "ATX": "Austria", "PSI": "Portugal", "WIG": "Poland", "BOVESPA": "Brazil", "TASE": "Israel"}
# Countries recognised by name in single-country fund names (name in fund -> Damodaran name)
COUNTRY_NAMES = {c: c for c in (
    "Taiwan", "Poland", "Malaysia", "Indonesia", "Thailand", "Philippines", "Vietnam", "Korea", "Brazil",
    "Mexico", "Chile", "Peru", "Colombia", "Argentina", "Turkey", "Greece", "South Africa", "Saudi Arabia",
    "Qatar", "Kuwait", "Israel", "Egypt", "Nigeria", "Australia", "Canada", "Germany", "France", "Italy",
    "Spain", "Netherlands", "Switzerland", "Sweden", "Norway", "Denmark", "Finland", "Belgium", "Austria",
    "Portugal", "Ireland", "Singapore", "Hong Kong", "New Zealand", "Pakistan", "Hungary", "Czech Republic")}
COUNTRY_NAMES.update({"UAE": "United Arab Emirates", "EMIRATES": "United Arab Emirates", "SOUTH KOREA": "Korea"})

KEYWORDS = [  # first match wins, checked against the upper-cased instrument name
    (("SEMICONDUCTOR",), "SEMICONDUCTORS"),
    (("ROBOTIC", "AUTOMATION"), "ROBOTICS"),
    (("WORLD SMALL", "GLOBAL SMALL", "DEVELOPED SMALL"), "WORLD_SMALL"),
    (("EMERGING MARKETS SMALL", "EM SMALL"), "EM_SMALL"),
    (("STOXX BANKS", "EUROZONE BANKS", "EURO BANKS"), "EURO_BANKS"),
    (("ALL-WORLD", "ALL WORLD", "ACWI", "ALL COUNTRY", "GLOBAL ALL CAP"), "ACWI"),
    (("EMERGING", " EM ", "EM IMI"), "EM"),
    (("S&P 500", "S&P500", "NASDAQ", "DOW JONES", "RUSSELL", "USA", " US ", "U.S.", "AMERICA",
      "TREASURY", "US EQUITY"), "US"),
    (("EURO STOXX", "EUROSTOXX", "EMU", "EUROZONE", "EURO AREA"), "EUROZONE"),
    (("EUROPE", "STOXX"), "EUROPE"),
    (("FTSE 100", "FTSE 250", "UK ", "UNITED KINGDOM"), "UK"),
    (("JAPAN", "NIKKEI", "TOPIX"), "JAPAN"),
    (("CHINA", "CSI 300"), "CHINA"),
    (("INDIA", "NIFTY"), "INDIA"),
    (("PACIFIC",), "PACIFIC"),
    (("WORLD", "DEVELOPED", "GLOBAL"), "WORLD"),
]

# Yahoo country names -> Damodaran naming
ALIASES = {"South Korea": "Korea", "Korea, Republic of": "Korea", "Czechia": "Czech Republic",
           "Türkiye": "Turkey", "Russian Federation": "Russia", "Macau": "Macao"}

EURO = {"Austria", "Belgium", "Croatia", "Cyprus", "Estonia", "Finland", "France", "Germany", "Greece",
        "Ireland", "Italy", "Latvia", "Lithuania", "Luxembourg", "Malta", "Netherlands", "Portugal",
        "Slovakia", "Slovenia", "Spain"}
CURRENCY = {"United States": "USD", "United Kingdom": "GBP", "Switzerland": "CHF", "Japan": "JPY",
            "Canada": "CAD", "Australia": "AUD", "Sweden": "SEK", "Denmark": "DKK", "Norway": "NOK",
            "China": "CNY", "Hong Kong": "HKD", "Taiwan": "TWD", "India": "INR", "Korea": "KRW",
            "Brazil": "BRL", "Singapore": "SGD", "South Africa": "ZAR", "Mexico": "MXN",
            "Saudi Arabia": "SAR", "Israel": "ILS", "Poland": "PLN", "Bermuda": "USD", "Cayman Islands": "USD",
            "Malaysia": "MYR", "Indonesia": "IDR", "Thailand": "THB", "Philippines": "PHP", "Vietnam": "VND",
            "Turkey": "TRY", "Chile": "CLP", "Peru": "PEN", "Colombia": "COP", "Hungary": "HUF",
            "Czech Republic": "CZK", "United Arab Emirates": "AED", "Qatar": "QAR", "Kuwait": "KWD",
            "New Zealand": "NZD", "Egypt": "EGP", "Pakistan": "PKR"}


def currency_of(country: str) -> str:
    return "EUR" if country in EURO else CURRENCY.get(country, "Other")


def _template(tpl: str) -> tuple[dict[str, float], str]:
    w = TEMPLATES[tpl]
    tot = sum(w.values())
    return {k: v / tot for k, v in w.items()}, f"index template ({tpl})"


def exposure_for(holding: dict, overrides: dict[str, dict[str, float]]) -> tuple[dict[str, float], str]:
    """Country weights (summing to 1) for one holding, and how they were derived."""
    if holding["ticker"] in overrides:
        w = overrides[holding["ticker"]]
        tot = sum(w.values())
        return {ALIASES.get(k, k): v / tot for k, v in w.items()}, "config"
    if holding.get("type") != "ETF" and holding.get("country"):
        return {ALIASES.get(holding["country"], holding["country"]): 1.0}, "domicile"
    raw_name = (holding.get("name") or "").upper()
    name = f" {raw_name} "
    has_word = lambda k: re.search(rf"(?<![A-Z]){re.escape(k.upper())}(?![A-Z])", raw_name) is not None
    for keys, tpl in KEYWORDS[:5]:  # thematic / style templates first
        if any(k in name for k in keys):
            return _template(tpl)
    for idx, country in INDEX_COUNTRY.items():
        if has_word(idx):
            return {country: 1.0}, f"single-country index ({idx.title()})"
    for word, country in COUNTRY_NAMES.items():
        if has_word(word):
            return {country: 1.0}, "single-country fund"
    for keys, tpl in KEYWORDS[5:]:
        if any(k in name for k in keys):
            return _template(tpl)
    if holding.get("country"):
        return {ALIASES.get(holding["country"], holding["country"]): 1.0}, "domicile"
    return {"Unclassified": 1.0}, "unknown"


def load_country_risk(cache_dir: Path, max_age_days: int = 30) -> tuple[pd.DataFrame, dict]:
    path = cache_dir / "ctryprem.xlsx"
    if not path.exists() or time.time() - path.stat().st_mtime > max_age_days * 86400:
        r = requests.get(DAMODARAN_URL, headers={"User-Agent": "Mozilla/5.0 (portfolio-dashboard)"}, timeout=60)
        r.raise_for_status()
        path.write_bytes(r.content)
    raw = pd.read_excel(path, sheet_name="ERPs by country", header=None)
    hdr = raw.index[raw.iloc[:, 0].astype(str).str.strip() == "Country"][0]
    df = raw.iloc[hdr + 1:, :6].copy()
    df.columns = ["country", "region", "rating", "default_spread", "total_erp", "crp"]
    df = df.dropna(subset=["country", "total_erp"])
    df["country"] = df["country"].astype(str).str.strip()
    for c in ("default_spread", "total_erp", "crp"):
        df[c] = pd.to_numeric(df[c], errors="coerce")
    meta = {"updated": raw.iloc[1, 1], "mature_erp": raw.iloc[2, 4]}
    return df.set_index("country"), meta


def country_table(exposure: pd.Series, risk: pd.DataFrame) -> pd.DataFrame:
    """Exposure by country joined with ratings and country risk premiums."""
    t = exposure.rename("weight").to_frame()
    t = t.join(risk[["region", "rating", "default_spread", "crp", "total_erp"]], how="left")
    t["crp_contribution"] = t["weight"] * t["crp"]
    t["currency"] = [currency_of(c) for c in t.index]
    return t.sort_values("weight", ascending=False)
