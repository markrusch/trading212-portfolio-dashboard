"""Ideas may only move forward on evidence the server gathered itself."""
import json
from datetime import date, timedelta

import pytest

from portfolio_dashboard import config, marketdata, pipeline as P, research_tools as RT, strategies as ST

LONG = "a sentence that is long enough to count as an argument"


@pytest.fixture()
def world(monkeypatch, tmp_path):
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    monkeypatch.setattr(config, "_demo", True)
    w = {"votes": 3, "fundamental": True, "kind": "fund", "holdings": [], "rebalance": [], "strategies": {"strategies": []}}
    monkeypatch.setattr(RT, "report", lambda: {"holdings": w["holdings"], "rebalance": w["rebalance"], "strategies": w["strategies"],
                                               "account": {"invested": 10000}, "meta": {"default_benchmark": "W", "benchmark_symbols": {"W": "W.DE"}}})
    monkeypatch.setattr(RT, "analyze_security", lambda s, p: {
        "name": s, "kind": w["kind"], "improves_sharpe_under_models": f"{w['votes']}/3", "lenses": {"fundamental": w["fundamental"]}, "history_weeks_overlap": 150,
        "quant": {"correlation_with_your_portfolio": 0.5, "volatility_pa": 0.15}, "alpha_vs_your_portfolio_by_model": {}, "data_flags": []})
    monkeypatch.setattr(marketdata, "_quote", lambda s: (100.0, "EUR"))
    return w


def new(**kw):
    a = {"title": "Quality at a fair price", "kind": "security", "symbol": "Q.DE", "strategy": "", "logic": LONG, "other_side": LONG, "counter": LONG,
         "kill": LONG, "next_step": "Test it", "review_in_days": 30, **kw}
    return P.file_idea(a)


def move(iid, stage, size=3, **kw):
    return P.move_idea({"id": iid, "stage": stage, "reason": "a clear reason for this move", "size_pct": size, "next_step": "", "review_in_days": 30, **kw})


def test_idea_needs_an_argument_and_is_not_filed_twice(world):
    assert "error" in new(counter="none")
    iid = new()["id"]
    assert new()["id"] == iid and "error" in new()
    move(iid, "rejected")
    assert "rejected" in new()["error"]
    assert move(iid, "idea")["moved"]


@pytest.mark.parametrize("change", [{"votes": 1}, {"fundamental": False}, {"kind": "stock"}, {"rebalance": [{"symbol": "Q.DE", "high": 0.02}]}])
def test_ready_is_refused_when_a_required_check_fails(world, change):
    iid = new()["id"]
    world.update(change)
    res = move(iid, "ready", size=4)
    assert res["moved"] is False and len(res["failed"]) == 1
    assert P.list_ideas()[0]["stage"] == "idea" and P.list_ideas()[0]["evidence"]


def test_ready_idea_that_stops_passing_goes_back_to_watch(world):
    iid = new()["id"]
    assert move(iid, "ready")["moved"]
    world["votes"] = 0
    assert move(iid, "ready")["stage"] == "watch" and P.list_ideas()[0]["stage"] == "watch"


def test_pilot_needs_a_purchase_in_the_account(world):
    iid = new()["id"]
    assert "error" in move(iid, "pilot")
    move(iid, "ready")
    assert move(iid, "pilot")["moved"] is False
    world["holdings"].append({"symbol": "Q.DE", "quantity": 3, "weight": 0.03})
    assert move(iid, "pilot")["moved"]
    assert P.get_pipeline()["ideas"][0]["since_pilot"] == {"return": 0, "vs_benchmark": 0}


def test_strategy_verdict_is_held_against_the_current_bar(world):
    iid = new(kind="strategy", strategy="My idea")["id"]
    assert "not found" in move(iid, "ready")["failed"][0]
    row = {"name": "My idea", "verdict": "supported", "alpha": 0.02, "t": 3.0, "signature": "x"}
    ST.trials_file().write_text(json.dumps(row) + "\n", encoding="utf-8")
    assert move(iid, "ready")["moved"]
    with ST.trials_file().open("a", encoding="utf-8") as f:
        f.writelines(json.dumps({**row, "name": f"n{i}", "signature": str(i)}) + "\n" for i in range(60))
    assert move(iid, "ready")["moved"] is False  # many more tries raised the bar


def test_due_ideas_come_first_and_the_investor_can_drop_one(world):
    a, b = new()["id"], new(symbol="B.DE")["id"]
    ideas = P._load()
    next(e for e in ideas if e["id"] == a)["review_on"] = (date.today() - timedelta(days=1)).isoformat()
    P._save(ideas)
    assert P.get_pipeline()["needs_review"] == [a] and P.list_ideas()[0]["id"] == a
    assert P.dismiss(b) and not P.dismiss(b)


def test_agent_can_call_the_tools(world):
    out, err, _ = RT.run_tool("get_pipeline", {})
    assert not err and json.loads(out)["ideas"] == []
    assert RT.run_tool("move_idea", {"id": "x"})[1]


def test_fundamental_check_shows_its_numbers():
    a = {"fundamentals": {"earn_yield": 0.04}, "look_through_quality": {"roe": 0.3}, "your_portfolio_fundamentals": {"earn_yield": 0.1, "roe": 0.2}}
    assert P._fundamental_detail(a, False) == "P/E 25 against 10 for your holdings; return on equity 30% against 20%"
    assert "bond" in P._fundamental_detail(a, None)
