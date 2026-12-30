"""The research pipeline: every investment idea has a stage, and it can only move forward on evidence.

  idea      written down with its logic, the other side, the best counter-argument and a kill rule; not tested yet
  watch     tested, but waiting for something named (a result, a valuation, a clearer test)
  ready     passed every check below; the investor may decide to buy a small pilot
  pilot     the investor bought it (checked against the account, not taken on the agent's word)
  rejected  failed, or the argument did not hold
  closed    a finished pilot or an idea that no longer matters

The checks run here, on the server, each time an idea moves. The agent proposes; it cannot vouch for its own evidence.
Nothing in this module trades or changes targets.
"""
from __future__ import annotations

import json
import re
import threading
import time
from datetime import date, datetime, timedelta
from pathlib import Path

from .config import agent_dir

STAGES = ("idea", "watch", "ready", "pilot", "rejected", "closed")
OPEN = ("idea", "watch", "ready", "pilot")
MOVES = {"idea": {"watch", "ready", "rejected"}, "watch": {"ready", "rejected", "watch"}, "ready": {"pilot", "watch", "rejected", "ready"},
         "pilot": {"closed", "pilot"}, "rejected": {"idea"}, "closed": {"idea"}}
MAX_SIZE = {"stock": 3.0, "fund": 5.0}  # % of invested money, for a first position
MAX_REVIEW_DAYS = 180
EVIDENCE_DAYS = 45  # a "ready" idea with older evidence has to be checked again
SYMBOL_RE = re.compile(r"^[A-Za-z0-9.\-=^]{1,20}$")
TEXTS = {"logic": "why the return should exist", "other_side": "who is on the other side and why they keep doing it",
         "counter": "the strongest argument against it", "kill": "what observation would prove it wrong"}

_lock = threading.RLock()


def pipeline_file() -> Path:
    return agent_dir() / "pipeline.json"


def _load() -> list[dict]:
    p = pipeline_file()
    return json.loads(p.read_text(encoding="utf-8"))["ideas"] if p.exists() else []


def _save(ideas: list[dict]) -> None:
    from .plan_tools import _atomic_write
    _atomic_write(pipeline_file(), json.dumps({"ideas": ideas}, indent=1, ensure_ascii=False))


def _now() -> str:
    return datetime.now().strftime("%Y-%m-%dT%H:%M:%S")


def _review_date(days) -> str:
    return (date.today() + timedelta(days=max(1, min(int(days or 90), MAX_REVIEW_DAYS)))).isoformat()


def _view(e: dict) -> dict:
    is_open = e["stage"] in OPEN
    ev = e.get("evidence") or {}
    stale = bool(e["stage"] == "ready" and str(ev.get("at", ""))[:10] < (date.today() - timedelta(days=EVIDENCE_DAYS)).isoformat())
    return {**e, "due": bool(is_open and e["review_on"] <= date.today().isoformat()), "stale": stale}


def list_ideas() -> list[dict]:
    """Open ideas first: due for review, then those that need a decision; newest change first within each."""
    rows = sorted((_view(e) for e in _load()), key=lambda e: e["updated"], reverse=True)
    order = {"ready": 0, "pilot": 1, "idea": 2, "watch": 3, "rejected": 4, "closed": 4}
    return sorted(rows, key=lambda e: (e["stage"] not in OPEN, not (e["due"] or e["stale"]), order[e["stage"]]))


# ---------------------------------------------------------------- evidence, gathered by the server
def _strategy_verdict(name: str) -> dict:
    """Verdict from the strategy lab or from the log of agent tests, held against today's evidence bar."""
    from . import research_tools as RT, strategies as ST
    want = name.strip().lower()
    bar = ST.required_t(ST.total_tries())
    lab = (RT.report().get("strategies") or {}).get("strategies") or []
    hit = next((s for s in lab if want in (s["id"].lower(), s["name"].lower())), None)
    hit = hit or next((t for t in reversed(ST.read_trials()) if t["name"].lower() == want), None)
    if not hit:
        return {"found": False}
    return {"found": True, "name": hit["name"], "verdict": hit["verdict"], "stage": hit.get("stage"), "alpha": hit["alpha"], "t": hit["t"], "bar_t": round(bar, 2),
            "supported": hit["verdict"] == "supported" and hit["t"] >= bar}


def _carries(symbol: str, strategy: str) -> dict | None:
    """For a strategy from the research desk: does the fund's return over the world index move with the strategy's edge?"""
    from . import alphatest as AT, marketdata as md, research_tools as RT, strategies as ST
    from .config import CACHE_DIR
    row = next((t for t in reversed(ST.read_trials()) if t["name"].lower() == strategy.strip().lower()), None)
    if not row or not str(row.get("signature", "")).startswith("alphatest:"):
        return None
    try:
        edge = AT.edge_series(json.loads(row["signature"].split(":", 1)[1]), CACHE_DIR)
        R = RT.report()
        bench = R["meta"]["benchmark_symbols"][R["meta"]["default_benchmark"]]
        px = md.download_prices([symbol, bench], 10, adjusted=True)
        px = md.to_base_currency(px, {s: md._quote(s)[1] or R["meta"]["base"] for s in (symbol, bench)}, R["meta"]["base"], 10)
        m = px.groupby(px.index.to_period("M")).last().pct_change(fill_method=None)
        fit = ST.alpha(m[symbol] - m[bench], edge)
    except Exception as exc:
        return {"ok": None, "detail": f"could not be checked: {type(exc).__name__}"}
    if not fit:
        return {"ok": None, "detail": "less than three years of shared data"}
    import numpy as np
    both = (m[symbol] - m[bench]).to_frame("f").join(edge.rename("e"), how="inner").dropna()
    r = float(np.corrcoef(both["f"], both["e"])[0, 1])
    t = r * ((len(both) - 2) / max(1 - r * r, 1e-9)) ** 0.5
    return {"ok": bool(t >= 1.7), "detail": f"correlation {r:.2f} between the fund's return over the index and the strategy's edge, {len(both)} months"}


def _position(symbol: str) -> dict:
    from . import research_tools as RT
    R = RT.report()
    h = [x for x in R.get("holdings") or [] if x.get("symbol") == symbol]
    rule = next((r for r in R.get("rebalance") or [] if r.get("symbol") == symbol), None)
    return {"quantity": sum(x.get("quantity") or 0 for x in h), "weight": sum(x.get("weight") or 0 for x in h) * 100,
            "band_high": rule["high"] * 100 if rule and rule.get("high") is not None else None}


def _fundamental_detail(a: dict, verdict: bool | None) -> str:
    if verdict is None:
        return "no valuation data, for example a bond or commodity fund"
    mine = a.get("your_portfolio_fundamentals") or {}
    ey, ey0 = (a.get("fundamentals") or {}).get("earn_yield"), mine.get("earn_yield")
    roe, roe0 = (a.get("look_through_quality") or {}).get("roe"), mine.get("roe")
    parts = [f"P/E {1 / ey:.0f} against {1 / ey0:.0f} for your holdings"] if ey and ey0 else []
    parts += [f"return on equity {roe:.0%} against {roe0:.0%}"] if roe is not None and roe0 else []
    return "; ".join(parts) or "compared with what you hold"


def gather(idea: dict, size_pct: float) -> dict:
    """Run every check for one idea. A check is True, False or None (could not be judged; None never counts as a pass
    for the checks marked as required)."""
    from . import research_tools as RT
    checks = []

    def add(key, label, ok, detail, required=True):
        checks.append({"key": key, "label": label, "ok": ok, "detail": detail, "required": required})

    if idea["kind"] == "strategy":
        v = _strategy_verdict(idea["strategy"])
        add("strategy", "The strategy survives its tests", bool(v.get("supported")),
            f"{'only tested in a perfect world' if v.get('stage') == 'perfect' else v['verdict']}, t {v['t']:.1f} against {v['bar_t']:.1f} needed" if v["found"]
            else "not found in the strategy lab; run test_topic (real) or test_strategy first and use the same name")
        c = _carries(idea["symbol"], idea["strategy"])
        if c:
            add("carrier", "The fund really follows the strategy", c["ok"], c["detail"])
    a = RT.analyze_security(idea["symbol"], size_pct)
    if "error" in a:
        add("sharpe", "Improves your portfolio", None, a["error"])
        return {"at": _now(), "size_pct": size_pct, "checks": checks, "passed": False}
    n = int(a["improves_sharpe_under_models"].split("/")[0])
    add("sharpe", "Improves your portfolio", n >= 2, f"better return for its risk in {n} of 3 models at {size_pct:g}%")
    f = a["lenses"]["fundamental"]
    add("fundamental", "Valuation and quality together beat what you hold", f, _fundamental_detail(a, f), required=f is not None)
    kind = "stock" if a.get("kind") == "stock" else "fund"
    pos = _position(idea["symbol"])
    cap, total = MAX_SIZE[kind], size_pct + (pos["weight"] if kind == "stock" else 0)
    add("size", "Small enough for a pilot", 0 < size_pct and total <= cap + 1e-9,
        f"{total:.1f}% of holdings, at most {cap:g}% for a {kind}" + (" including what you hold" if kind == "stock" and pos["weight"] else ""))
    if pos["band_high"] is not None:
        after = (pos["weight"] + size_pct) / (100 + size_pct) * 100
        add("targets", "Fits your own targets", after <= pos["band_high"] + 1e-9, f"{after:.1f}% afterwards; your band ends at {pos['band_high']:.1f}%")
    weeks = a.get("history_weeks_overlap") or 0
    add("history", "Enough price history to judge risk", weeks >= 104, f"{weeks} weeks", required=False)
    cash = (RT.get_framework_snapshot("cash").get("cash") or {}).get("investable_above_buffer")
    if cash is not None:
        need = size_pct / 100 * (RT.report()["account"].get("invested") or 0)
        add("cash", "Spare cash above your buffer covers it", cash >= need,
            f"needs about €{need:,.0f}, spare €{max(cash, 0):,.0f}" + ("" if cash >= need else "; fund it from new savings or a sale you want anyway"), required=False)
    return {"at": _now(), "size_pct": size_pct, "checks": checks, "passed": all(c["ok"] is True for c in checks if c["required"]),
            "name": a.get("name"), "correlation": a["quant"]["correlation_with_your_portfolio"], "volatility": a["quant"]["volatility_pa"],
            "alpha_by_model": a["alpha_vs_your_portfolio_by_model"], "data_flags": a.get("data_flags")}


# ---------------------------------------------------------------- what the agent can do
def file_idea(args: dict) -> dict:
    title, symbol = str(args.get("title") or "").strip()[:160], str(args.get("symbol") or "").strip()
    kind, strategy = args.get("kind"), str(args.get("strategy") or "").strip()
    text = {k: str(args.get(k) or "").strip()[:1500] for k in TEXTS}
    if len(title) < 5:
        return {"error": "give the idea a clear title"}
    if kind not in ("strategy", "security"):
        return {"error": "kind must be strategy or security"}
    if not SYMBOL_RE.match(symbol):
        return {"error": "symbol must be one Yahoo symbol: the security, or the fund that carries the strategy"}
    if kind == "strategy" and not strategy:
        return {"error": "strategy must name the strategy lab entry or the name used in test_strategy"}
    for k, label in TEXTS.items():
        if len(text[k]) < 30:
            return {"error": f"{k} is missing or too thin: write down {label}"}
    with _lock:
        ideas = _load()
        same = [e for e in ideas if e["symbol"].lower() == symbol.lower() and e["kind"] == kind and (e.get("strategy") or "").lower() == strategy.lower()]
        dup = next((e for e in same if e["stage"] in OPEN), None)
        if dup:
            return {"error": f"already in the pipeline as {dup['id']} ({dup['stage']}); update that one with move_idea", "id": dup["id"]}
        old = next((e for e in reversed(same)), None)
        if old:
            return {"error": f"{old['id']} was {old['stage']} on {old['updated'][:10]}: {old['history'][-1]['reason']} "
                             f"To try again, use move_idea to 'idea' and say what is new.", "id": old["id"]}
        now = _now()
        e = {"id": f"i{int(time.time() * 1000)}{len(ideas) % 10}", "title": title, "kind": kind, "symbol": symbol, "strategy": strategy or None, "stage": "idea", **text,
             "topic_id": str(args.get("topic_id") or "").strip() or None, "next_step": str(args.get("next_step") or "Test it.").strip()[:300], "review_on": _review_date(args.get("review_in_days")),
             "created": now, "updated": now, "evidence": None, "history": [{"at": now, "stage": "idea", "reason": "Filed"}]}
        ideas.append(e)
        _save(ideas)
    return {"id": e["id"], "stage": "idea", "review_on": e["review_on"]}


def move_idea(args: dict) -> dict:
    to, reason = args.get("stage"), str(args.get("reason") or "").strip()[:800]
    size = float(args.get("size_pct") or 0)
    if to not in STAGES:
        return {"error": f"stage must be one of {', '.join(STAGES)}"}
    if len(reason) < 20:
        return {"error": "give a reason of at least a sentence"}
    idea = next((e for e in _load() if e["id"] == args.get("id")), None)
    if not idea:
        return {"error": "no idea with that id; read get_pipeline"}
    if to not in MOVES[idea["stage"]]:
        return {"error": f"an idea at '{idea['stage']}' can move to: {', '.join(sorted(MOVES[idea['stage']]))}"}
    evidence, extra = None, {}
    if to in ("watch", "ready"):
        if not size:
            return {"error": "size_pct is needed: the size to test, in % of invested money"}
        evidence = gather(idea, size)
        if to == "ready" and not evidence["passed"]:
            fails = [f"{c['label']}: {c['detail']}" for c in evidence["checks"] if c["required"] and c["ok"] is not True]
            back = "watch" if idea["stage"] == "ready" else None  # it no longer qualifies
            with _lock:  # keep the failed evidence, so the page and the next review can see it
                _update(idea["id"], {"evidence": evidence, **({"stage": back} if back else {})}, back, "No longer passes: " + "; ".join(fails))
            return {"moved": False, "stage": back or idea["stage"], "failed": fails, "evidence": evidence,
                    "hint": "move it to watch with the event you wait for, or reject it. Do not adjust the size or the logic just to pass."}
        if to == "ready":
            extra["quantity_when_ready"] = _position(idea["symbol"])["quantity"]
    if to == "pilot" and idea["stage"] == "ready":
        pos = _position(idea["symbol"])
        if pos["quantity"] <= (idea.get("quantity_when_ready") or 0) + 1e-9:
            return {"moved": False, "stage": "ready", "failed": [f"the account shows no new purchase of {idea['symbol']}; "
                                                                "an idea becomes a pilot after the investor buys it and the dashboard refreshes"]}
        from . import marketdata as md, research_tools as RT
        R = RT.report()
        bench = R["meta"]["benchmark_symbols"][R["meta"]["default_benchmark"]]
        extra["pilot_start"] = {"at": _now(), "weight": round(pos["weight"], 2), "prices": {s: md._quote(s)[0] for s in (idea["symbol"], bench)}, "benchmark": bench}
    with _lock:
        e = _update(idea["id"], {**extra, **({"evidence": evidence} if evidence else {}), "stage": to, "review_on": _review_date(args.get("review_in_days")),
                                 "next_step": str(args.get("next_step") or "").strip()[:300]}, to, reason)
    if not e:
        return {"error": "the idea was removed while it was being checked"}
    return {"moved": True, "id": e["id"], "stage": to, "review_on": e["review_on"] if to in OPEN else None, "evidence": evidence}


def _update(iid: str, fields: dict, stage: str | None, reason: str | None) -> dict | None:
    ideas = _load()
    e = next((x for x in ideas if x["id"] == iid), None)
    if not e:
        return None
    e.update(fields)
    e["updated"] = _now()
    if stage:
        e["history"] = (e["history"] + [{"at": e["updated"], "stage": stage, "reason": reason}])[-40:]
    _save(ideas)
    return e


def dismiss(iid: str) -> bool:
    """The investor drops an idea from the page."""
    with _lock:
        e = next((x for x in _load() if x["id"] == iid), None)
        if not e or e["stage"] not in OPEN:
            return False
        to = "closed" if e["stage"] == "pilot" else "rejected"
        return bool(_update(iid, {"stage": to}, to, "Dropped by the investor on the dashboard."))


def get_pipeline() -> dict:
    from . import marketdata as md
    rows = list_ideas()
    for e in rows:
        p = e.get("pilot_start")
        if e["stage"] == "pilot" and p:
            r = {s: md._quote(s)[0] / v - 1 for s, v in p["prices"].items() if v and md._quote(s)[0]}
            if len(r) == 2:
                e["since_pilot"] = {"return": round(r[e["symbol"]], 4), "vs_benchmark": round(r[e["symbol"]] - r[p["benchmark"]], 4)}
    return {"needs_review": [e["id"] for e in rows if e["due"] or e["stale"]], "ideas": rows,
            "rules": {"max_pilot_pct": MAX_SIZE, "max_review_days": MAX_REVIEW_DAYS, "moves": {k: sorted(v) for k, v in MOVES.items()}},
            "note": "since_pilot is price only and is not a reason to buy or sell by itself; judge a pilot by its kill rule."}


TOOLS = [
    {"name": "get_pipeline",
     "description": "The research pipeline: every idea with its stage (idea, watch, ready, pilot, rejected, closed), logic, counter-argument, "
                    "kill rule, latest evidence, history, and which ones need review now. Read it at the start of any idea work.",
     "input_schema": {"type": "object", "properties": {}, "required": [], "additionalProperties": False}},
    {"name": "file_idea",
     "description": "Put a new investment idea in the pipeline at stage 'idea'. Refused without a real argument, or when the same idea is "
                    "already there. symbol is one Yahoo symbol: the security itself, or the fund that carries the strategy.",
     "input_schema": {"type": "object", "properties": {
         "title": {"type": "string"}, "kind": {"type": "string", "enum": ["strategy", "security"]}, "symbol": {"type": "string"},
         "strategy": {"type": "string", "description": "For kind strategy: the strategy lab id or name, or the exact name used in test_strategy or test_topic; otherwise empty"},
         "logic": {"type": "string", "description": "Why the return should exist: the risk being paid for or the mistake being exploited"},
         "other_side": {"type": "string", "description": "Who loses or pays, and why they keep doing it"},
         "counter": {"type": "string", "description": "The strongest argument against the idea"},
         "kill": {"type": "string", "description": "The observation that would prove it wrong. A price fall alone is not one"},
         "next_step": {"type": "string"}, "review_in_days": {"type": "integer"},
         "topic_id": {"type": "string", "description": "The research desk topic this comes from, if any"}},
         "required": ["title", "kind", "symbol", "strategy", "logic", "other_side", "counter", "kill", "next_step", "review_in_days"], "additionalProperties": False}},
    {"name": "move_idea",
     "description": "Move an idea to another stage, or keep its stage and set a new review date (watch, ready, pilot). For watch and ready the "
                    "server reruns the evidence itself: the strategy verdict, the effect on the portfolio in three models, valuation and quality, "
                    "size and the investor's own targets. 'ready' is refused if a required check fails. 'pilot' is refused until the account "
                    "shows the purchase. Takes 5-10 s for watch and ready.",
     "input_schema": {"type": "object", "properties": {
         "id": {"type": "string"}, "stage": {"type": "string", "enum": list(STAGES)}, "reason": {"type": "string"},
         "size_pct": {"type": "number", "description": "Pilot size to test in % of invested money (watch and ready); otherwise 0"},
         "next_step": {"type": "string", "description": "What happens next, or the event you wait for"}, "review_in_days": {"type": "integer"}},
         "required": ["id", "stage", "reason", "size_pct", "next_step", "review_in_days"], "additionalProperties": False}},
]


def run(name: str, args: dict) -> dict:
    return {"get_pipeline": lambda a: get_pipeline(), "file_idea": file_idea, "move_idea": move_idea}[name](args)
