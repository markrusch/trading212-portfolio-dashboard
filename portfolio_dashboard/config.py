"""Loads config.toml and secrets from .env."""
from __future__ import annotations

import json
import math
import os
import shutil
import time
import tomllib
from dataclasses import dataclass, field
from pathlib import Path

from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
CACHE_DIR = DATA_DIR / "cache"
OUTPUT_DIR = ROOT / "output"
LOG_DIR = ROOT / "logs"
CONFIG_FILE = ROOT / "config.toml"
CONFIG_EXAMPLE = ROOT / "config.example.toml"

# Demo mode is a process-wide switch. Everything tied to an account goes through the functions below, so a demo reads
# and writes only data/demo/ and never sees the live account's report, conversations, targets or trade plan.
_demo = False


def set_demo(on: bool) -> None:
    global _demo
    _demo = bool(on)


def is_demo() -> bool:
    return _demo


def account_dir() -> Path:
    return DATA_DIR / ("demo" if _demo else "live")


def private_dir() -> Path:
    """Bank keys, bank data and phone passkeys. Kept outside the project folder, which may sync to a cloud drive (OneDrive) or
    be shared, and which the research agent, the email and the saved dashboard file are built from."""
    base = os.getenv("PORTFOLIO_PRIVATE_DIR") or os.getenv("LOCALAPPDATA") or Path.home() / ".local" / "share"
    d = Path(base) / "portfolio-dashboard" / ("demo" if _demo else "live")
    d.mkdir(parents=True, exist_ok=True, mode=0o700)
    return d


def plain_json(obj, **kw) -> str:
    """JSON every browser can read. A gap in price data is NaN in Python, which json.dumps writes as is and a browser refuses
    together with everything around it. It becomes null here."""
    try:
        return json.dumps(obj, default=str, allow_nan=False, **kw)
    except ValueError:
        def fix(o):
            if isinstance(o, dict):
                return {k: fix(v) for k, v in o.items()}
            if isinstance(o, (list, tuple)):
                return [fix(v) for v in o]
            return None if isinstance(o, float) and not math.isfinite(o) else o
        return json.dumps(fix(obj), default=str, allow_nan=False, **kw)


def replace_file(tmp: Path, path: Path) -> None:
    """os.replace that waits a moment when OneDrive or a virus scanner has the file open (Windows refuses it then)."""
    for wait in (0.05, 0.1, 0.2, 0.4, 0.8, 1.5, None):
        try:
            return os.replace(tmp, path)
        except PermissionError:
            if wait is None:
                raise
            time.sleep(wait)


def write_private(path: Path, text: str) -> None:
    """Replace a private file in one step, readable by this user only."""
    tmp = path.with_suffix(path.suffix + ".tmp")
    with os.fdopen(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w", encoding="utf-8") as f:
        f.write(text)
    replace_file(tmp, path)


def agent_dir() -> Path:
    d = DATA_DIR / "demo" / "agent" if _demo else DATA_DIR / "agent"
    d.mkdir(parents=True, exist_ok=True)
    return d


def report_file() -> Path:
    return OUTPUT_DIR / ("report_demo.json" if _demo else "report.json")


def plan_file() -> Path:
    return DATA_DIR / "demo" / "trade_plan.json" if _demo else DATA_DIR / "trade_plan.json"


def targets_file() -> Path:
    """The TOML file holding [rebalance] and [rebalance_groups]: config.toml, or the demo's own copy."""
    if not _demo:
        return CONFIG_FILE
    p = DATA_DIR / "demo" / "targets.toml"
    if not p.exists():
        from .demo import TARGETS_TOML
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(TARGETS_TOML, encoding="utf-8")
    return p


@dataclass
class Settings:
    t212_key: str | None
    t212_secret: str | None
    t212_env: str
    recipients: list[str]
    sender: str
    smtp_host: str
    smtp_port: int
    smtp_password: str | None
    attach_dashboard: bool
    benchmark: str
    benchmark_name: str
    lookback_years: int
    risk_free_rate: float
    factor_region: str
    benchmarks: dict[str, str] = field(default_factory=dict)
    symbol_overrides: dict[str, str] = field(default_factory=dict)
    spending_overrides: dict[str, str] = field(default_factory=dict)
    rebalance: dict[str, dict] = field(default_factory=dict)
    rebalance_groups: dict[str, dict] = field(default_factory=dict)
    etf_lookthrough: dict[str, dict[str, float]] = field(default_factory=dict)
    candidates: dict[str, dict] = field(default_factory=dict)
    saxo_key: str | None = None
    saxo_secret: str | None = None
    saxo_env: str = "sim"
    saxo_redirect: str = "http://localhost:8765/callback"
    own_transfers: list[str] = field(default_factory=list)   # names that mean "my own money moving", not spending
    phone_backend: str = "local"   # where the iPhone app gets its figures: this computer, a locked copy at Supabase, or both
    new_money: str | None = None   # broker that new savings go to, as named on the dashboard

    @property
    def phone_local(self) -> bool:
        return self.phone_backend in ("local", "both")

    @property
    def phone_cloud(self) -> bool:
        return self.phone_backend in ("supabase", "both")

    @property
    def saxo_on(self) -> bool:
        """Add Saxo to the dashboard? Only a live account: Saxo's simulation holds play money."""
        return bool(self.saxo_key and self.saxo_secret and self.saxo_env == "live")


PHONE_BACKENDS = ("local", "supabase", "both")
BROKERS = ("Trading 212", "Saxo")

# Funds the optimiser may use besides your holdings and the benchmarks (EUR listings on Xetra).
DEFAULT_CANDIDATES = {
    "MSCI World Value factor": {"symbol": "IS3S.DE", "group": "Factor"},
    "MSCI World Quality factor": {"symbol": "IS3Q.DE", "group": "Factor"},
    "MSCI World Momentum factor": {"symbol": "IS3R.DE", "group": "Factor"},
    "MSCI World Minimum Volatility": {"symbol": "IQQ0.DE", "group": "Factor"},
    "MSCI USA Small Cap Value": {"symbol": "ZPRV.DE", "group": "Factor"},
    "MSCI Europe Small Cap Value": {"symbol": "ZPRX.DE", "group": "Factor"},
    "Euro government bonds": {"symbol": "EUNH.DE", "group": "Bonds"},
    "Global aggregate bonds (EUR hedged)": {"symbol": "EUNA.DE", "group": "Bonds"},
    "Gold (Xetra-Gold)": {"symbol": "4GLD.DE", "group": "Gold"},
}


def ensure_local_files() -> None:
    """Create what a fresh clone doesn't have: data folders and a config.toml copied from the example."""
    for d in (DATA_DIR, CACHE_DIR, OUTPUT_DIR, LOG_DIR):
        d.mkdir(parents=True, exist_ok=True)
    if not CONFIG_FILE.exists():
        shutil.copyfile(CONFIG_EXAMPLE, CONFIG_FILE)


def load_settings() -> Settings:
    ensure_local_files()
    load_dotenv(ROOT / ".env")
    with open(CONFIG_FILE, "rb") as f:
        cfg = tomllib.load(f)
    if _demo:
        targets = tomllib.loads(targets_file().read_text(encoding="utf-8"))
        cfg["rebalance"], cfg["rebalance_groups"] = targets.get("rebalance"), targets.get("rebalance_groups")

    t212 = cfg.get("trading212", {})
    email = cfg.get("email", {})
    analysis = cfg.get("analysis", {})
    saxo = cfg.get("saxo", {}) or {}
    new_money = (cfg.get("brokers", {}) or {}).get("new_money") or None
    if new_money not in (None, *BROKERS):
        raise ValueError(f"[brokers] new_money must be one of {', '.join(BROKERS)}, not '{new_money}'")
    phone_backend = str((cfg.get("phone", {}) or {}).get("backend") or "local").lower()
    if phone_backend not in PHONE_BACKENDS:
        raise ValueError(f"[phone] backend must be one of {', '.join(PHONE_BACKENDS)}, not '{phone_backend}'")
    return Settings(
        t212_key=os.getenv("TRADING_212_API_KEY"),
        t212_secret=os.getenv("TRADING_212_API_SECRET"),
        t212_env=t212.get("environment", "live"),
        recipients=email.get("recipients", []),
        sender=email.get("sender", ""),
        smtp_host=email.get("smtp_host", "smtp.gmail.com"),
        smtp_port=int(email.get("smtp_port", 587)),
        smtp_password=(os.getenv("GMAIL_APP_PASSWORD") or "").replace(" ", "") or None,
        attach_dashboard=bool(email.get("attach_dashboard", True)),
        benchmark=analysis.get("benchmark", "IWDA.AS"),
        benchmark_name=analysis.get("benchmark_name", "MSCI World"),
        lookback_years=int(analysis.get("lookback_years", 3)),
        risk_free_rate=float(analysis.get("risk_free_rate", 0.02)),
        factor_region=analysis.get("factor_region", "Developed"),
        benchmarks={analysis.get("benchmark_name", "MSCI World"): analysis.get("benchmark", "IWDA.AS"),
                    **(analysis.get("benchmarks") or {})},
        symbol_overrides=cfg.get("symbols", {}) or {},
        spending_overrides=(cfg.get("spending", {}) or {}).get("merchants", {}) or {},
        rebalance=cfg.get("rebalance", {}) or {},
        rebalance_groups=cfg.get("rebalance_groups", {}) or {},
        etf_lookthrough=cfg.get("etf_lookthrough", {}) or {},
        candidates={k: (v if isinstance(v, dict) else {"symbol": v, "group": "Other"})
                    for k, v in ((analysis.get("candidates") or DEFAULT_CANDIDATES).items())},
        saxo_key=(os.getenv("SAXO_APP_KEY") or "").strip() or None,
        saxo_secret=(os.getenv("SAXO_APP_SECRET") or "").strip() or None,
        saxo_env=str(saxo.get("environment", "sim")).lower(),
        saxo_redirect=saxo.get("redirect_url", "http://localhost:8765/callback"),
        own_transfers=[str(x) for x in (cfg.get("bank", {}) or {}).get("own_transfers", []) or []],
        phone_backend=phone_backend,
        new_money=None if _demo else new_money,
    )
