"""The research desk: real papers only, plan first, perfect world before real world, conclusions need evidence."""
import numpy as np
import pandas as pd
import pytest

from portfolio_dashboard import alphatest as A, config, desk as D, papers, pipeline as P, research_tools as RT, strategies as ST

LONG = "a sentence that is long enough to count as an argument"
SPEC = {"kind": "sort", "characteristic": "accruals", "long_side": "low"}


@pytest.fixture()
def world(monkeypatch, tmp_path):
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    monkeypatch.setattr(config, "_demo", True)
    monkeypatch.setattr(RT, "report", dict)  # no built report needed
    idx = pd.period_range("1970-01", periods=600, freq="M")
    rng = np.random.default_rng(5)
    fac = pd.DataFrame(rng.normal(0, 0.02, (600, 6)), index=idx, columns=A.FACTORS)
    fac["Mkt-RF"] += 0.005
    fac["RF"] = 0.002
    w = {"edge": 0.004}

    def portfolios(name, cache):
        cols = ["Lo 20", "Qnt 2", "Qnt 3", "Qnt 4", "Hi 20", "Lo 10", *[f"Dec {i}" for i in range(2, 10)], "Hi 10"]
        base = fac["Mkt-RF"] + fac["RF"]
        noise = np.random.default_rng(9).normal(0, 0.01, (600, len(cols)))
        df = pd.DataFrame(noise - noise.mean(axis=0), index=idx, columns=cols).add(base, axis=0)
        for c in ("Lo 20", "Lo 10", "Dec 2", "Dec 3", "Dec 4"):
            df[c] += w["edge"]
        return df

    monkeypatch.setattr(A, "_french_monthly", portfolios)
    monkeypatch.setattr(A, "_monthly_factors", lambda cache: fac)
    monkeypatch.setattr(papers, "seen", lambda: {"W1": {"paper_id": "W1", "title": "Accruals and returns", "year": 1996, "authors": ["A"], "abstract": "x" * 200, "url": "https://doi.org/1"}})
    return w


def paper(pid="W1"):
    return D.save_paper({"paper_id": pid, "testable": "yes", **{k: LONG for k in ("mechanism", "claim", "why_you", "how_to_test", "doubts")}})


def planned():
    tid = D.edit("add", {"text": "Firms with real cash profits"})["topic"]["id"]
    assert "plan" in D.test_topic({"topic_id": tid, "stage": "perfect", "name": "Low accruals", **SPEC})["error"]
    D.plan_topic({"topic_id": tid, "question": "Do low accruals earn more?", "claims": [{"claim": LONG, "how": LONG, "fails_if": LONG}] * 2})
    return tid


def conclude(tid, verdict):
    return D.record_topic({"topic_id": tid, "verdict": verdict, "conclusion": LONG, "findings": [{"result": "holds", "finding": LONG}] * 2, "next_angles": []})


def test_only_papers_the_source_returned_can_be_saved(world):
    assert "error" in paper("W999")
    assert "saved" in paper() and "error" in paper()
    pid = D.desk()["papers"][0]["id"]
    t = D.edit("develop", {"id": pid, "note": "look at Europe"})["topic"]
    assert t["note"] == "look at Europe" and D.desk()["papers"][0]["status"] == "developing"
    D.edit("remove", {"id": t["id"]})
    assert D.desk()["papers"][0]["status"] == "new"


def test_perfect_world_comes_before_real_world(world):
    tid = planned()
    assert "error" in D.test_topic({"topic_id": tid, "stage": "real"})
    p = D.test_topic({"topic_id": tid, "stage": "perfect", "name": "Low accruals", "published": 1996, **SPEC})
    assert p["passed"] and p["alpha"] == pytest.approx(0.048, abs=0.004)
    assert "error" in D.plan_topic({"topic_id": tid, "question": "Something else instead?", "claims": [{"claim": LONG, "how": LONG, "fails_if": LONG}] * 2})
    assert not P._strategy_verdict("Low accruals")["supported"]  # alpha on paper is not enough for the pipeline
    r = D.test_topic({"topic_id": tid, "stage": "real"})
    assert r["later_is_publication"] and r["later_from"] == "1997-01"
    assert r["passed"] and r["alpha"] == pytest.approx(0.048 - A.FEE - 2 * 0.9 * ST.TRADE_COST, abs=0.004)
    assert P._strategy_verdict("Low accruals")["supported"]
    assert ST.total_tries() == len(ST.STRATEGIES) + 1  # both steps are one try
    assert "error" in conclude(tid, "pursue")  # needs an idea in the pipeline
    assert "recorded" in conclude(tid, "not_now")


def test_no_alpha_means_no_real_world_test_and_versions_are_limited(world):
    world["edge"] = 0.0
    tid = planned()
    assert not D.test_topic({"topic_id": tid, "stage": "perfect", "name": "Low accruals", **SPEC})["passed"]
    assert "nothing to trade" in D.test_topic({"topic_id": tid, "stage": "real"})["error"]
    for c in ("beta", "variance"):
        D.test_topic({"topic_id": tid, "stage": "perfect", "name": "Other version", **SPEC, "characteristic": c})
    assert "versions" in D.test_topic({"topic_id": tid, "stage": "perfect", "name": "Fourth version", **SPEC, "characteristic": "net_issuance"})["error"]


def test_momentum_and_nonsense_are_refused():
    for bad in ({"kind": "sort", "characteristic": "last_month_return", "long_side": "high"}, {"kind": "industries", "industries_long": ["Magic"]},
                {"kind": "calendar"}, {"kind": "tilt", "value_tilt": 3}):
        with pytest.raises(ValueError):
            A.clean_spec(bad)


def test_calendar_rule_holds_the_market_only_on_its_days(monkeypatch):
    idx = pd.bdate_range("2000-01-03", "2000-03-31")
    monkeypatch.setattr(A.FF, "load_factors", lambda *a: pd.DataFrame({"Mkt-RF": 0.01}, index=idx))
    y, switches = A._calendar({"kind": "calendar", "last_days": 1, "first_days": 2}, None)
    assert y.iloc[1] == pytest.approx(1.01 ** 3 - 1) and switches.iloc[1] == 2
