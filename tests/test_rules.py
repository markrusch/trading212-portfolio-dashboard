"""Raw hypotheses: the right shares are picked, bad price histories are refused, and luck is not mistaken for skill."""
import numpy as np
import pandas as pd
import pytest

from portfolio_dashboard import alphatest as A, desk as D, rules as R, universes as U
from test_desk import LONG, world  # noqa: F401  (fixture)

ASK = {"kind": "rank", "universes": ["sp500"], "signal": "past_return", "pick": "highest", "top": [1], "lookback_months": [12], "hold_months": [12]}
IDX = pd.period_range("1990-01", periods=360, freq="M")


def universe(skill=0.0, n=60, seed=3):
    """Shares with the same market risk; with skill, last year's return carries on."""
    rng = np.random.default_rng(seed)
    mkt, own = rng.normal(0.008, 0.04, len(IDX)), rng.normal(0, 0.08, (len(IDX), n))
    r = np.zeros_like(own)
    for t in range(len(IDX)):
        past = r[max(0, t - 12):t].sum(axis=0) if t >= 12 else np.zeros(n)
        r[t] = mkt[t] + own[t] + skill * (past - past.mean())
    df = pd.DataFrame(np.clip(r, -0.9, 3), index=IDX, columns=[f"S{i}" for i in range(n)])
    return U.Universe("sp500", df, df.notna(), pd.Series(1.0, index=IDX), {c: c for c in df})


@pytest.fixture()
def market(monkeypatch):
    rng = np.random.default_rng(1)
    fac = pd.DataFrame(rng.normal(0, 0.02, (len(IDX), 6)), index=IDX, columns=A.FACTORS)
    fac["Mkt-RF"], fac["RF"] = rng.normal(0.006, 0.04, len(IDX)), 0.002
    monkeypatch.setattr(R, "_cash", lambda c: fac)
    monkeypatch.setattr(R, "_broad", lambda *a: None)
    monkeypatch.setattr(R, "SIMS", 60)
    return fac


def run(monkeypatch, u, **kw):
    monkeypatch.setattr(U, "load", lambda *a: u)
    return R.perfect(A.clean_spec({**ASK, **kw}), None, None)


def test_buys_the_real_winner_and_holds_it():
    u = universe()
    b = R.Bench(u)
    spec = A.clean_spec(ASK)
    row = R._years(b, spec, 1, 12, 12)["rows"][3]
    t = IDX.get_loc(pd.Period(row["bought"], "M"))
    assert row["bought"].endswith("-12")
    past = (1 + u.returns.iloc[t - 11:t + 1]).prod() - 1
    assert row["picks"] == [past.idxmax()] and row["score"] == pytest.approx(past.max(), abs=1e-3)
    assert row["return"] == pytest.approx((1 + u.returns[past.idxmax()].iloc[t + 1:t + 13]).prod() - 1, abs=1e-3)


def test_no_look_ahead():
    """Changing the future does not change what was picked."""
    u, v = universe(), universe()
    v.returns.iloc[200:] = 0.5
    s, spec = [R.Bench(x).choose(R.Bench(x).score(A.clean_spec(ASK), 12), 3)[0][:200] for x in (u, v)], None
    assert (s[0] == s[1]).all()


def test_skill_is_found_and_noise_is_not(market, monkeypatch):
    noise = run(monkeypatch, universe(), top=[5, 1, 10], hold_months=[3, 12])
    assert not noise["passed"] and noise["best_by_luck"] > 0.05 and len(noise["grid"]) == 6
    skill = run(monkeypatch, universe(skill=0.05), top=[5], hold_months=[3])
    assert skill["passed"] and skill["main"]["beats_random"] >= 0.95


def test_a_share_that_stops_trading_does_not_break_the_result():
    u = universe()
    u.returns.iloc[100:, 0] = np.nan
    u.member.iloc[100:, 0] = False
    b = R.Bench(u)
    path = b.paths(np.zeros((len(IDX), 1), int), np.ones(len(IDX), bool), 12)
    assert path[95][11] == pytest.approx(b.all[107]) and np.isfinite(path[95]).all()


def table(rows, cols):
    return pd.DataFrame(rows, columns=cols)


def test_companies_are_followed_through_ticker_changes_and_reuse():
    start = table([("1996-01-02", t, n) for t, n in (("T", "AT&T Corp"), ("SBC", "SBC"), ("CB", "Chubb"), ("ACE", "ACE Limited"))], ["date", "ticker", "company"])
    ch = table([("2005-11-21", "remove", "T", "AT&T Corp", "acquired", "SBC"), ("2005-12-01", "remove", "SBC", "SBC", "rename", "T"), ("2005-12-01", "add", "T", "AT&T Inc", "rename", "SBC"),
                ("2016-01-15", "remove", "ACE", "ACE Limited", "rename", "CB")], ["date", "action", "ticker", "company", "reason", "related"])
    every, user = U.sp500_companies(start, ch)
    assert user["T"].name == "AT&T Inc" and user["T"].spells[0][0] == pd.Timestamp("1996-01-02")
    assert user["CB"].name == "ACE Limited" and [c for c in every if c.name == "Chubb"][0].gone


def test_price_histories_of_other_companies_and_junk_are_refused():
    months = pd.period_range("1995-01", "2010-12", freq="M")
    good = 100 * 1.01 ** np.arange(len(months))
    jump = good.copy()
    jump[100] *= 50
    px = pd.DataFrame({"OK": good, "EP": good, "NEW": good, "LEFT": good, "JNK": jump}, index=months)
    px.loc[:"2002-12", "NEW"] = np.nan
    day = pd.Timestamp("1996-01-02")
    c = {"OK": U.Company("Fine Foods", "OK", [[day, None]]), "EP": U.Company("El Paso", "EP", [[day, pd.Timestamp("2005-01-03")]], gone=True), "NEW": U.Company("Old Name", "NEW", [[day, None]]),
         "LEFT": U.Company("Deluxe", "LEFT", [[day, pd.Timestamp("2005-01-03")]]), "JNK": U.Company("Jumpy", "JNK", [[day, None]])}
    first = {t: px[t].first_valid_index().to_timestamp() for t in px}
    names = lambda listed: set(U.assemble("sp500", list(c.values()), c, px, first, months[-1], listed).names.values())
    assert names({"LEFT": "Deluxe Corporation"}) == {"Fine Foods (OK)", "Deluxe (LEFT)", "Jumpy (JNK)"}
    assert "Deluxe (LEFT)" not in names({"LEFT": "Another Business"})
    u = U.assemble("sp500", list(c.values()), c, px, first, months[-1], {})
    assert u.returns.max().max() < 1 and 0 < u.coverage.iloc[-1] < 1


def test_nasdaq_list_with_changes():
    a = "year: 2003\ntickers_on_Jan_1:\n  - AAA\n  - BBB\nchanges:\n  # ticker change: BBB became CCC\n  '2003-05-01':\n    difference:\n      - BBB\n    union:\n      - CCC\n"
    b = "year: 2004\ntickers_on_Jan_1:\n  - AAA\n  - CCC\nchanges:\n  '2004-02-02':\n    difference:\n      - AAA\n    union:\n      - DDD\n"
    every, user = U.nasdaq_companies([a, b])
    assert len(every) == 3 and len(user["CCC"].spells) == 2 and user["AAA"].spells[-1][1] == pd.Timestamp("2004-02-02")


def test_a_hypothesis_from_the_chat_goes_through_the_desk(world, market, monkeypatch):  # noqa: F811
    monkeypatch.setattr(U, "load", lambda *a: universe(skill=0.05))
    tid = D.plan_topic({"new_topic": "Buy last year's best share", "question": "Does last year's winner win again?", "claims": [{"claim": LONG, "how": LONG, "fails_if": LONG}] * 2})["planned"]
    p = D.test_topic({"topic_id": tid, "stage": "perfect", "name": "Last year's winner", **ASK, "top": [5, 10], "hold_months": [3]})
    assert p["passed"] and isinstance(p["grid"][1], str) and len(p["grid"]) == 3
    r = D.test_topic({"topic_id": tid, "stage": "real"})
    assert r["tries"] > D._load()["topics"][0]["variations"] == 1 and "verdict" in r
    assert "grid" in D.desk()["topics"][0]["perfect"] and "grid" not in D.get_research_desk()["open_topics_in_order"][0]["perfect"]


def test_unclear_rules_are_refused():
    for bad in ({"universes": ["moon"]}, {"top": [0]}, {"pick": "best"}, {"universes": ["tickers"]}, {"top": [1, 2, 3, 4], "lookback_months": [3, 6, 9, 12], "hold_months": [1, 12]}):
        with pytest.raises(ValueError):
            A.clean_spec({**ASK, **bad})


def test_buying_after_a_fall_uses_only_the_past():
    idx = pd.period_range("2000-01", periods=60, freq="M")
    fac = pd.DataFrame({"Mkt-RF": 0.0, "RF": 0.0}, index=idx)
    fac.iloc[20, 0], fac.iloc[21, 0] = -0.3, 0.1
    y, switches = A._timing(A.clean_spec({"kind": "timing", "when": "return_below", "signal_months": 1, "threshold_pct": -20, "hold_for": 1}), fac)
    assert y[y != 0].to_dict() == {idx[21]: 0.1} and switches.sum() == 2
