"""The investor's trade plan and rebalancing targets, and the agent tools that edit them.

What the agent may change (and nothing else):
  - config.toml  [rebalance] and [rebalance_groups.*]  (targets, bands, sleeve budgets). The rest of the file is
    left byte-for-byte as it was.
  - data/trade_plan.json  (this month's trades and the recurring monthly plan shown on Overview > Trades).
Every write is validated, backed up first (data/agent/backups/), logged (data/agent/changes.jsonl) and can be undone
from the dashboard. The agent cannot edit code, other settings, or trade.
"""
from __future__ import annotations

import json
import os
import re
import threading
import tomllib
import uuid
from datetime import datetime
from pathlib import Path

from .config import CACHE_DIR, agent_dir, plan_file, report_file, targets_file

_lock = threading.RLock()

MONTH_RE = re.compile(r"^20\d\d-(0[1-9]|1[0-2])$")
TICKER_RE = re.compile(r"^[A-Za-z0-9_.]{2,30}$")
GROUP_RE = re.compile(r"^[a-z][a-z0-9_]{0,30}$")


def changes_file() -> Path:
    return agent_dir() / "changes.jsonl"


def backup_dir() -> Path:
    return agent_dir() / "backups"


def editable_files() -> dict[str, Path]:
    return {"config.toml": targets_file(), "trade_plan.json": plan_file()}


# ---------------------------------------------------------------- reading
def load_plan() -> dict | None:
    try:
        d = json.loads(plan_file().read_text(encoding="utf-8"))
        return d if isinstance(d, dict) else None
    except (FileNotFoundError, ValueError):
        return None


def read_config() -> dict:
    with open(targets_file(), "rb") as f:
        return tomllib.load(f)


def _instruments() -> dict:
    try:
        return json.loads((CACHE_DIR / "t212_instruments.json").read_text(encoding="utf-8"))
    except Exception:
        return {}


def _report() -> dict:
    try:
        return json.loads(report_file().read_text(encoding="utf-8"))
    except Exception:
        return {}


def _held() -> dict:
    return {h["ticker"]: h for h in _report().get("holdings") or []}


# ---------------------------------------------------------------- change log, backups, undo
def _atomic_write(path: Path, text: str) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)


def _log_change(fname: str, old_text: str | None, kind: str, summary: str, reason: str, source: str) -> dict:
    backup_dir().mkdir(parents=True, exist_ok=True)
    cid = datetime.now().strftime("%Y%m%d-%H%M%S") + "-" + uuid.uuid4().hex[:4]
    if old_text is not None:
        (backup_dir() / f"{cid}__{fname}").write_text(old_text, encoding="utf-8")
    entry = {"id": cid, "at": datetime.now().isoformat(timespec="seconds"), "kind": kind, "file": fname,
             "summary": summary[:400], "reason": (reason or "")[:600], "source": source, "existed_before": old_text is not None,
             "undone": False}
    with open(changes_file(), "a", encoding="utf-8") as f:
        f.write(json.dumps(entry) + "\n")
    return entry


def list_changes(limit: int = 30) -> list[dict]:
    if not changes_file().exists():
        return []
    rows = []
    for line in changes_file().read_text(encoding="utf-8").splitlines():
        try:
            rows.append(json.loads(line))
        except ValueError:
            continue
    return rows[::-1][:limit]


def undo_change(cid: str) -> dict:
    """Put the file back as it was before change `cid` (the undo is itself logged, so it can be undone too)."""
    with _lock:
        rows = list(reversed(list_changes(10_000)))
        e = next((r for r in rows if r.get("id") == cid), None)
        if not e:
            return {"error": "change not found"}
        if e.get("undone"):
            return {"error": "already undone"}
        path = editable_files().get(e.get("file"))
        if not path:
            return {"error": "unknown file"}
        later = [r for r in rows if r.get("file") == e["file"] and r["id"] > cid and not r.get("undone") and r.get("kind") != "undo"]
        if later:
            return {"error": "a later change to the same file exists; undo that one first"}
        cur = path.read_text(encoding="utf-8") if path.exists() else None
        if e.get("existed_before"):
            bk = backup_dir() / f"{cid}__{e['file']}"
            if not bk.exists():
                return {"error": "backup missing"}
            old = bk.read_text(encoding="utf-8")
            if path == targets_file():
                tomllib.loads(old)
            _atomic_write(path, old)
        elif path.exists():
            path.unlink()
        new = _log_change(e["file"], cur, "undo", f"Undid: {e.get('summary', '')}", "", "you")
        for r in rows:
            if r.get("id") == cid:
                r["undone"] = True
                r["undone_by"] = new["id"]
        changes_file().write_text("".join(json.dumps(r) + "\n" for r in rows + [new]), encoding="utf-8")
        return {"undone": cid, "file": e["file"], "refresh": path == targets_file()}


# ---------------------------------------------------------------- config.toml: rewrite only the rebalancing tables
_HEADER = re.compile(r"^\s*\[{1,2}\s*([^\]]+?)\s*\]{1,2}\s*(#.*)?$")


def _is_rebal_table(name: str) -> bool:
    name = name.strip().strip('"')
    return name == "rebalance" or name == "rebalance_groups" or name.startswith("rebalance_groups.")


def _toml_val(v) -> str:
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, int):
        return str(v)
    if isinstance(v, float):
        return str(int(v)) if v.is_integer() else repr(round(v, 4))
    if isinstance(v, (list, tuple)):
        return "[" + ", ".join(_toml_val(x) for x in v) + "]"
    return json.dumps(str(v), ensure_ascii=False)


def _render_rebal(rules: dict, groups: dict) -> list[str]:
    lines = ["[rebalance]"]
    for t, r in rules.items():
        body = ", ".join(f"{k} = {_toml_val(r[k])}" for k in ("target", "low", "high", "name", "symbol", "group", "note")
                         if r.get(k) not in (None, ""))
        lines.append(f"{json.dumps(t)} = {{ {body} }}")
    if groups:
        lines += ["", "# A sleeve of several funds with one target. Buys for its members are capped by the budget:",
                  "# initial_budget_eur until the sleeve holds anything, then monthly_budget_eur per month (split by member targets)."]
    for gid, g in groups.items():
        lines += [f"[rebalance_groups.{gid}]"]
        for k in ("name", "target", "low", "high", "members", "initial_budget_eur", "monthly_budget_eur", "note"):
            if g.get(k) not in (None, ""):
                lines.append(f"{k} = {_toml_val(g[k])}")
        lines.append("")
    return lines


def write_rebalance(rules: dict, groups: dict, summary: str, reason: str, source: str = "agent") -> dict:
    with _lock:
        old = targets_file().read_text(encoding="utf-8")
        lines, out, skip, insert_at = old.splitlines(), [], False, None
        for line in lines:
            m = _HEADER.match(line)
            if m:
                skip = _is_rebal_table(m.group(1))
                if skip and insert_at is None:
                    insert_at = len(out)
            if not skip:
                out.append(line)
        block = _render_rebal(rules, groups)
        if insert_at is None:
            out += [""] + block
        else:
            out = out[:insert_at] + block + out[insert_at:]
        while out and not out[-1].strip():
            out.pop()
        new = "\n".join(out) + "\n"
        parsed = tomllib.loads(new)  # never write a file the dashboard can't read
        if (parsed.get("rebalance") or {}) != rules or (parsed.get("rebalance_groups") or {}) != groups:
            raise ValueError("internal: rewritten config does not round-trip")
        entry = _log_change("config.toml", old, "targets", summary, reason, source)
        _atomic_write(targets_file(), new)
        return entry


def _refresh() -> str:
    """Rebuild the report so the new targets show up (runs in the background, ~10-30 s)."""
    try:
        from . import server
        started = server.start_refresh()
        return "dashboard refresh started" if started else "a refresh was already running; the next one picks this up"
    except Exception as exc:
        return f"could not start a refresh ({exc}); click Refresh in the dashboard"


# ---------------------------------------------------------------- validation helpers
def _num(x, lo, hi, field) -> float:
    if not isinstance(x, (int, float)) or isinstance(x, bool) or not (lo <= x <= hi):
        raise ValueError(f"{field} must be a number between {lo} and {hi}")
    return float(x)


def _clean_num(x: float):
    return int(x) if float(x).is_integer() else round(float(x), 4)


def _check_ticker(t: str, allow_unknown_if_held=True) -> dict:
    if not isinstance(t, str) or not TICKER_RE.match(t):
        raise ValueError(f"'{t}' is not a Trading 212 ticker (e.g. EUNAd_EQ)")
    inst = _instruments()
    held = _held()
    if inst and t not in inst and not (allow_unknown_if_held and t in held):
        raise ValueError(f"{t} is not in the Trading 212 instrument list; use search_securities / the exact T212 ticker")
    return inst.get(t) or {}


# ---------------------------------------------------------------- operations used by the agent tools
def set_rule(ticker: str, action: str, target, low, high, name: str, symbol: str, group: str, note: str, reason: str) -> dict:
    cfg = read_config()
    rules = dict(cfg.get("rebalance") or {})
    groups = dict(cfg.get("rebalance_groups") or {})
    before = rules.get(ticker)
    if action == "remove":
        if ticker not in rules:
            return {"error": f"no rule for {ticker}"}
        rules.pop(ticker)
        for g in groups.values():
            if ticker in (g.get("members") or []):
                g["members"] = [m for m in g["members"] if m != ticker]
        summary = f"Removed target for {before.get('name') or ticker} (was {before.get('target')}%)"
    else:
        info = _check_ticker(ticker)
        t = _num(target, 0.1, 60, "target_pct")
        lo = _num(low, 0, t, "low_pct (≤ target)")
        hi = _num(high, t, 100, "high_pct (≥ target)")
        if group and (not GROUP_RE.match(group) or group not in groups):
            return {"error": f"group '{group}' does not exist; create it first with set_rebalance_group"}
        held = ticker in _held()
        sym = (symbol or "").strip() or (before or {}).get("symbol") or (_held().get(ticker) or {}).get("symbol") or ""
        if not held and not sym:
            return {"error": "for a fund you don't hold yet, give its Yahoo symbol (e.g. EUNA.DE) so it can be priced"}
        rule = {"target": _clean_num(t), "low": _clean_num(lo), "high": _clean_num(hi),
                "name": (name or "").strip()[:80] or (before or {}).get("name") or info.get("name") or ticker,
                "symbol": sym, "group": group or "", "note": (note or "").strip()[:160]}
        rule = {k: v for k, v in rule.items() if v not in ("", None)}
        others = sum(float(r.get("target", 0)) for k, r in rules.items() if k != ticker)
        if others + t > 100:
            return {"error": f"targets would add up to {others + t:.1f}% of invested money (max 100%)"}
        rules[ticker] = rule
        if group and ticker not in groups[group].get("members", []):
            groups[group]["members"] = list(groups[group].get("members", [])) + [ticker]
        for gid, g in groups.items():
            if gid != group and ticker in (g.get("members") or []):
                g["members"] = [m for m in g["members"] if m != ticker]
        summary = (f"{rule['name']}: target {rule['target']}% (band {rule['low']}–{rule['high']}%)"
                   + (f", was {before.get('target')}% ({before.get('low')}–{before.get('high')}%)" if before else ", new"))
    entry = write_rebalance(rules, groups, summary, reason)
    return {"changed": summary, "change_id": entry["id"], "refresh": _refresh(), "undo": "the investor can undo this on Overview > Trades"}


def set_group(group_id: str, action: str, name: str, target, low, high, members: list, initial_budget, monthly_budget, note: str, reason: str) -> dict:
    if not GROUP_RE.match(group_id or ""):
        return {"error": "group_id must be lower-case letters, digits or _ (e.g. bonds)"}
    cfg = read_config()
    rules = dict(cfg.get("rebalance") or {})
    groups = dict(cfg.get("rebalance_groups") or {})
    before = groups.get(group_id)
    if action == "remove":
        if not before:
            return {"error": f"no group {group_id}"}
        groups.pop(group_id)
        for r in rules.values():
            if r.get("group") == group_id:
                r.pop("group", None)
        summary = f"Removed sleeve {before.get('name') or group_id}"
    else:
        t = _num(target, 0.5, 100, "target_pct")
        lo = _num(low, 0, t, "low_pct (≤ target)")
        hi = _num(high, t, 100, "high_pct (≥ target)")
        if not isinstance(members, list) or not members or len(members) > 12:
            return {"error": "members: 1-12 Trading 212 tickers"}
        for m in members:
            if m not in rules:
                return {"error": f"{m} has no rule yet; add it with set_rebalance_rule first (its own target sets its share of the sleeve)"}
        g = {"name": (name or "").strip()[:80] or group_id, "target": _clean_num(t), "low": _clean_num(lo), "high": _clean_num(hi),
             "members": list(dict.fromkeys(members))}
        if initial_budget and initial_budget > 0:
            g["initial_budget_eur"] = _clean_num(_num(initial_budget, 0, 1_000_000, "initial_budget_eur"))
        if monthly_budget and monthly_budget > 0:
            g["monthly_budget_eur"] = _clean_num(_num(monthly_budget, 0, 100_000, "monthly_budget_eur"))
        if note:
            g["note"] = note.strip()[:160]
        groups[group_id] = g
        for k, r in rules.items():
            if k in g["members"]:
                r["group"] = group_id
            elif r.get("group") == group_id:
                r.pop("group", None)
        summary = (f"Sleeve {g['name']}: target {g['target']}% (band {g['low']}–{g['high']}%), budget "
                   f"€{g.get('initial_budget_eur', 0):,} first, then €{g.get('monthly_budget_eur', 0):,}/month"
                   + (f"; was {before.get('target')}%" if before else ", new"))
    entry = write_rebalance(rules, groups, summary, reason)
    return {"changed": summary, "change_id": entry["id"], "refresh": _refresh(), "undo": "the investor can undo this on Overview > Trades"}


def set_plan(args: dict, source: str = "agent") -> dict:
    held = _held()
    rules = read_config().get("rebalance") or {}
    sym_of = lambda t: (held.get(t) or {}).get("symbol") or (rules.get(t) or {}).get("symbol") or ""

    def trade(x: dict, recurring: bool) -> dict:
        act = x.get("action")
        if act not in (("buy", "sell") if recurring else ("buy", "sell", "cash")):
            raise ValueError(f"bad action {act}")
        months = [x.get("from_month"), x.get("to_month")] if recurring else [x.get("month")]
        for m in months:
            if m and not MONTH_RE.match(m):
                raise ValueError(f"month '{m}' must look like 2027-01")
        if recurring and not x.get("from_month"):
            raise ValueError("recurring trades need from_month")
        out = {"action": act, "amount_eur": _clean_num(_num(x.get("amount_eur", 0), 0, 1_000_000, "amount_eur")),
               "note": str(x.get("note") or "")[:300]}
        if act != "cash":
            info = _check_ticker(x.get("ticker"))
            out.update(ticker=x["ticker"], name=(x.get("name") or "").strip()[:80] or (held.get(x["ticker"]) or {}).get("name")
                       or (rules.get(x["ticker"]) or {}).get("name") or info.get("name") or x["ticker"], symbol=sym_of(x["ticker"]))
        else:
            out.update(name=(x.get("name") or "Keep in cash")[:80])
        if recurring:
            out.update(from_month=x["from_month"], to_month=x.get("to_month") or "")
        else:
            out.update(month=x["month"], use_rule_amount=bool(x.get("use_rule_amount")) and act in ("buy", "sell"))
            if out["use_rule_amount"] and x.get("ticker") not in rules:
                raise ValueError(f"use_rule_amount needs a rebalancing rule for {x.get('ticker')}")
            if not out["use_rule_amount"] and act != "cash" and out["amount_eur"] <= 0:
                raise ValueError("amount_eur must be > 0 (or set use_rule_amount)")
        return out

    one = args.get("one_off") or []
    rec = args.get("recurring") or []
    if len(one) > 40 or len(rec) > 20:
        return {"error": "at most 40 one-off and 20 recurring trades"}
    try:
        plan = {
            "title": str(args.get("title") or "Trade plan")[:100],
            "summary": str(args.get("summary") or "")[:1500],
            "updated": datetime.now().isoformat(timespec="seconds"),
            "source": source,
            "one_off": [trade(x, False) for x in one],
            "recurring": [trade(x, True) for x in rec],
            "rest_of_savings": str(args.get("rest_of_savings") or "")[:300],
            "assumptions": {"equity_return": _num(args.get("equity_return_pct", 6), -20, 30, "equity_return_pct") / 100,
                            "bond_return": _num(args.get("bond_return_pct", 3), -10, 15, "bond_return_pct") / 100},
            "watch": [str(w)[:240] for w in (args.get("watch") or [])][:10],
        }
    except ValueError as exc:
        return {"error": str(exc)}
    with _lock:
        old = plan_file().read_text(encoding="utf-8") if plan_file().exists() else None
        prev = load_plan()
        summary = (f"Trade plan '{plan['title']}': {len(plan['one_off'])} one-off and {len(plan['recurring'])} monthly trades"
                   + (" (replaced the previous plan)" if prev else ""))
        entry = _log_change("trade_plan.json", old, "plan", summary, str(args.get("reason") or ""), source)
        _atomic_write(plan_file(), json.dumps(plan, indent=1, ensure_ascii=False))
    return {"changed": summary, "change_id": entry["id"], "shown_on": "Overview > Trades (live; no refresh needed)",
            "undo": "the investor can undo this on Overview > Trades"}


def dashboard_settings() -> dict:
    cfg = read_config()
    R = _report()
    return {
        "rebalance_rules_config": cfg.get("rebalance") or {},
        "rebalance_groups_config": cfg.get("rebalance_groups") or {},
        "rebalance_status_at_last_refresh": [{k: r.get(k) for k in ("ticker", "name", "symbol", "weight", "target", "low", "high", "status",
                                                                     "action", "trade_value", "capped", "max_buy", "group", "held")}
                                             for r in R.get("rebalance") or []],
        "groups_status_at_last_refresh": R.get("rebalance_groups") or [],
        "report_generated": (R.get("meta") or {}).get("generated"),
        "new_money_broker": (cfg.get("brokers") or {}).get("new_money"),
        "trade_plan": load_plan(),
        "recent_changes": list_changes(10),
        "how_it_works": "Weights are % of invested holdings (cash excluded). Rules are keyed by Trading 212 ticker. Group members' "
                        "buys are capped by the sleeve budget (initial until the sleeve holds anything, then monthly). The trade plan's "
                        "one-off trades with use_rule_amount=true take their € amount from the rule live (e.g. trim to target).",
    }


# ---------------------------------------------------------------- agent tool schemas (strict) and dispatch
_ONE = {"type": "object", "additionalProperties": False,
        "required": ["month", "action", "ticker", "name", "amount_eur", "use_rule_amount", "note"],
        "properties": {"month": {"type": "string", "description": "YYYY-MM"},
                       "action": {"type": "string", "enum": ["buy", "sell", "cash"]},
                       "ticker": {"type": "string", "description": "Trading 212 ticker, e.g. EUNAd_EQ ('' for cash)"},
                       "name": {"type": "string"}, "amount_eur": {"type": "number", "description": "0 when use_rule_amount"},
                       "use_rule_amount": {"type": "boolean", "description": "take the amount live from the rebalancing rule (trade to target, capped by sleeve budget)"},
                       "note": {"type": "string", "description": "why, in one short sentence"}}}
_REC = {"type": "object", "additionalProperties": False,
        "required": ["from_month", "to_month", "action", "ticker", "name", "amount_eur", "note"],
        "properties": {"from_month": {"type": "string", "description": "YYYY-MM"}, "to_month": {"type": "string", "description": "YYYY-MM or '' for open-ended"},
                       "action": {"type": "string", "enum": ["buy", "sell"]}, "ticker": {"type": "string"}, "name": {"type": "string"},
                       "amount_eur": {"type": "number"}, "note": {"type": "string"}}}

TOOLS = [
    {"name": "get_dashboard_settings",
     "description": "The investor's rebalancing rules and sleeves exactly as in config.toml, their status at the last refresh, the trade "
                    "plan shown on Overview > Trades, and the most recent edits (yours and undos). Read this before changing anything.",
     "input_schema": {"type": "object", "properties": {}, "required": [], "additionalProperties": False}},
    {"name": "set_rebalance_rule",
     "description": "Add, change or remove ONE rebalancing target in config.toml (weight in % of invested money, with a band). Only use "
                    "when the investor asked for it or agreed to your proposal in this conversation. Funds not held yet need their Yahoo "
                    "symbol. Validated, backed up and undoable; the dashboard refreshes itself.",
     "input_schema": {"type": "object", "additionalProperties": False,
                      "required": ["ticker", "action", "target_pct", "low_pct", "high_pct", "name", "symbol", "group", "note", "reason"],
                      "properties": {"ticker": {"type": "string", "description": "Trading 212 ticker, e.g. IWDAa_EQ, EUNAd_EQ"},
                                     "action": {"type": "string", "enum": ["set", "remove"]},
                                     "target_pct": {"type": "number"}, "low_pct": {"type": "number"}, "high_pct": {"type": "number"},
                                     "name": {"type": "string"}, "symbol": {"type": "string", "description": "Yahoo symbol, '' to keep/derive"},
                                     "group": {"type": "string", "description": "sleeve id (e.g. bonds) or ''"},
                                     "note": {"type": "string", "description": "short label shown in the dashboard"},
                                     "reason": {"type": "string", "description": "why, incl. that the investor asked/agreed"}}}},
    {"name": "set_rebalance_group",
     "description": "Create, change or remove a sleeve of several funds with one total target and an optional budget "
                    "(initial_budget_eur until the sleeve holds anything, then monthly_budget_eur). Members must already have rules; "
                    "their own targets set their share of the sleeve. Only with the investor's agreement. Backed up and undoable.",
     "input_schema": {"type": "object", "additionalProperties": False,
                      "required": ["group_id", "action", "name", "target_pct", "low_pct", "high_pct", "members", "initial_budget_eur", "monthly_budget_eur", "note", "reason"],
                      "properties": {"group_id": {"type": "string"}, "action": {"type": "string", "enum": ["set", "remove"]},
                                     "name": {"type": "string"}, "target_pct": {"type": "number"}, "low_pct": {"type": "number"},
                                     "high_pct": {"type": "number"}, "members": {"type": "array", "items": {"type": "string"}},
                                     "initial_budget_eur": {"type": "number", "description": "0 for none"},
                                     "monthly_budget_eur": {"type": "number", "description": "0 for none"},
                                     "note": {"type": "string"}, "reason": {"type": "string"}}}},
    {"name": "set_trade_plan",
     "description": "Replace the trade plan shown on Overview > Trades: one-off trades per month (this month's orders) and recurring "
                    "monthly buys, plus the projection assumptions and what to watch. Use after the investor agrees on a plan. The page "
                    "projects weights month by month and ticks trades off when Trading 212 shows the fill. Backed up and undoable.",
     "input_schema": {"type": "object", "additionalProperties": False,
                      "required": ["title", "summary", "one_off", "recurring", "rest_of_savings", "equity_return_pct", "bond_return_pct", "watch", "reason"],
                      "properties": {"title": {"type": "string"}, "summary": {"type": "string", "description": "2-4 sentences: the plan and why"},
                                     "one_off": {"type": "array", "items": _ONE}, "recurring": {"type": "array", "items": _REC},
                                     "rest_of_savings": {"type": "string", "description": "what happens with savings not in the plan"},
                                     "equity_return_pct": {"type": "number", "description": "projection assumption, e.g. 6"},
                                     "bond_return_pct": {"type": "number", "description": "projection assumption, e.g. 3"},
                                     "watch": {"type": "array", "items": {"type": "string"}}, "reason": {"type": "string"}}}},
]


def run(name: str, args: dict):
    try:
        if name == "get_dashboard_settings":
            return dashboard_settings()
        if name == "set_rebalance_rule":
            return set_rule(args["ticker"].strip(), args["action"], args.get("target_pct"), args.get("low_pct"), args.get("high_pct"),
                            args.get("name", ""), args.get("symbol", ""), args.get("group", "").strip(), args.get("note", ""), args.get("reason", ""))
        if name == "set_rebalance_group":
            return set_group(args["group_id"].strip(), args["action"], args.get("name", ""), args.get("target_pct"), args.get("low_pct"),
                             args.get("high_pct"), args.get("members") or [], args.get("initial_budget_eur") or 0,
                             args.get("monthly_budget_eur") or 0, args.get("note", ""), args.get("reason", ""))
        if name == "set_trade_plan":
            return set_plan(args)
    except ValueError as exc:
        return {"error": str(exc)}
    return None
