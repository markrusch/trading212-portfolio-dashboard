"""The strategy tests must find a real edge, reject noise, never look ahead and count every attempt."""
import numpy as np
import pandas as pd
import pytest

from portfolio_dashboard import config, strategies as S


def make_factors(premium=0.0, years=30, seed=3):
    idx = pd.bdate_range("1990-01-01", periods=years * 261)
    rng = np.random.default_rng(seed)
    df = pd.DataFrame(rng.normal(0, 0.004, (len(idx), 6)), index=idx, columns=["Mkt-RF", *S.TILTS, "MOM"])
    df["Mkt-RF"] = rng.normal(0.0003, 0.01, len(idx))
    df[S.TILTS] += premium / S.TD - df[S.TILTS].mean()
    df["RF"] = 0.0001
    return df


@pytest.fixture()
def store(monkeypatch, tmp_path):
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    monkeypatch.setattr(config, "_demo", True)


SPEC = next(s for s in S.STRATEGIES if s["id"] == "quality_value")


def test_real_premium_is_supported_and_measured_after_costs():
    regions = {r: make_factors(0.08, seed=i) for i, r in enumerate(S.REGIONS)}
    res = S.evaluate(SPEC, regions, None, "Developed", tries=7)
    assert res["verdict"] == "supported"
    assert res["alpha"] == pytest.approx(0.7 * 0.08 - S.TILT_DRAG, abs=0.006)
    assert res["plan_edge"] <= S.DECAY * res["alpha"] + 1e-9


def test_strategy_without_a_premium_is_rejected():
    regions = {r: make_factors(0.0, seed=i) for i, r in enumerate(S.REGIONS)}
    for spec in S.STRATEGIES:
        if spec["kind"] in ("tilt", "balanced"):
            res = S.evaluate(spec, regions, None, "Developed", tries=7)
            assert res["verdict"] == "rejected" and res["alpha"] < 0


@pytest.mark.parametrize("spec", [s for s in S.STRATEGIES if s["kind"] != "assets"], ids=lambda s: s["id"])
def test_no_look_ahead(spec):
    """Changing the future must not change any earlier position."""
    fac = make_factors(0.03, years=12)
    cut = len(fac) - 400
    changed = fac.copy()
    changed.iloc[cut:, :5] *= -4
    for f in (S._tilt_weights, S._exposure):
        a, b = f(spec, fac).iloc[:cut + 1], f(spec, changed).iloc[:cut + 1]
        assert np.allclose(a, b, equal_nan=True)


def test_exposure_is_long_only_and_unleveraged():
    fac = make_factors(years=12)
    for spec in S.STRATEGIES:
        e = S._exposure(spec, fac).dropna()
        assert e.between(0, 1).all()


def test_holding_less_equity_is_not_an_edge():
    fac = make_factors(years=20)
    m = S._monthly(fac["Mkt-RF"], fac["RF"])
    a = S.alpha(0.6 * m, m)
    assert a["alpha"] == pytest.approx(0, abs=1e-9) and a["beta"] == pytest.approx(0.6)


def test_funds_must_match_the_tilt():
    u = lambda **L: {"loadings": {k: L.get(k, 0.0) for k in S.TILTS}, "t_stats": dict.fromkeys(S.TILTS, 3.0)}
    res = {"portfolio": {"FF5 + Momentum": {"loadings": {"HML": 0.07, "RMW": 0.0}}},
           "universe": {"PURE": u(HML=0.4, RMW=0.3), "SMALL": u(SMB=0.5, HML=0.4, RMW=0.4), "JUNK": u(HML=0.6, RMW=-0.4), "OTHER": u(SMB=0.9, HML=0.2)}}
    fit = S._fit(SPEC, res, {k: k for k in res["universe"]})
    assert fit["have"] == pytest.approx(0.1)
    assert [f["symbol"] for f in fit["funds"]] == ["PURE", "SMALL"]
    assert fit["funds"][0]["side_bets"] == {} and fit["funds"][1]["side_bets"] == {"SMB": 0.5}


IDEA = {"name": "Test idea", "logic": "Cheap companies are mispriced because investors overreact to bad news.",
        "other_side": "Investors who sell after disappointing results and wait too long to return.",
        "kill": "The value premium stays negative over a full ten-year period in all regions.",
        "size_tilt": 0, "value_tilt": 0.4, "profitability_tilt": 0, "investment_tilt": 0,
        "overlay": "none", "volatility_target": 0, "reserve": 0}


def test_agent_strategies_need_logic_and_raise_the_bar(store, monkeypatch, tmp_path):
    monkeypatch.setattr(S, "load_regions", lambda _: {r: make_factors(0.05, seed=i) for i, r in enumerate(S.REGIONS)})
    base = len(S.STRATEGIES)
    assert "logic" in S.test_custom({**IDEA, "logic": "it went up"}, tmp_path, "Developed")["error"]
    assert "tilts" in S.test_custom({**IDEA, "value_tilt": 3}, tmp_path, "Developed")["error"]
    assert S.total_tries() == base
    first = S.test_custom(IDEA, tmp_path, "Developed")
    assert first["tries"] == base + 1 and first["bar_t"] > S.required_t(base)
    S.test_custom(IDEA, tmp_path, "Developed")                       # the same idea again is not a new attempt
    assert S.total_tries() == base + 1 and len(S.read_trials()) == 1
    S.test_custom({**IDEA, "value_tilt": 0.5}, tmp_path, "Developed")   # a tweak is
    assert S.total_tries() == base + 2


def test_agent_can_call_the_tool(store, monkeypatch):
    import json
    from portfolio_dashboard import research_tools as RT
    monkeypatch.setattr(S, "load_regions", lambda _: {r: make_factors(0.05, seed=i) for i, r in enumerate(S.REGIONS)})
    monkeypatch.setattr(RT, "load_settings", lambda: type("X", (), {"factor_region": "Developed"}))
    text, is_error, _ = RT.run_tool("test_strategy", IDEA)
    assert not is_error and json.loads(text)["verdict"] in ("supported", "promising", "rejected")
