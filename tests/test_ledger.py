"""The demo ledger, and the history and spending modules run on it."""
import pandas as pd
import pytest

from portfolio_dashboard import demo, history as H, spending as SP
from conftest import TODAY


def _events(ledger):
    fills = H.fills_frame(ledger["orders"])
    return fills, H.cash_events(ledger["transactions"], ledger["dividends"], fills, "EUR", {})


def test_demo_is_reproducible(prices, ledger):
    assert demo.build_ledger(prices, TODAY)["summary"] == ledger["summary"]


def test_no_events_after_today(ledger):
    stamps = [t["dateTime"] for t in ledger["transactions"]] + [o["fill"]["filledAt"] for o in ledger["orders"]]
    assert max(stamps)[:10] <= TODAY.isoformat()


def test_cash_equals_sum_of_events(ledger):
    _, events = _events(ledger)
    assert events["amount"].sum() == pytest.approx(ledger["summary"]["cash"]["availableToTrade"], abs=0.01)


def test_positions_equal_sum_of_fills(ledger):
    fills, _ = _events(ledger)
    held = fills.groupby("ticker")["adj_qty"].sum()
    for p in ledger["positions"]:
        assert held[p["instrument"]["ticker"]] == pytest.approx(p["quantity"])


def test_reconstructed_history_ends_at_account_value(prices, ledger):
    fills, events = _events(ledger)
    qty = {p["instrument"]["ticker"]: p["quantity"] for p in ledger["positions"]}
    out = H.reconstruct(fills, events, qty, ledger["summary"]["cash"]["availableToTrade"], prices, ledger["symbols"])
    assert out["value"].iloc[-1] == pytest.approx(ledger["summary"]["totalValue"], abs=0.01)
    assert out["net_deposits"].iloc[-1] == pytest.approx(events.loc[events["kind"].isin(H.EXTERNAL), "amount"].sum(), abs=0.01)


def test_xirr_of_a_known_cash_flow():
    flows = pd.Series([1000.0], index=[pd.Timestamp("2024-01-01")])
    assert H.xirr(flows, 1100.0, pd.Timestamp("2025-01-01")) == pytest.approx(0.10, abs=0.001)


def test_spending_is_bucketed(ledger):
    out = SP.build(ledger["transactions"], ledger["exports"], None, "EUR", {}, {})
    buckets = out["merchants"]["bucket"]
    assert buckets["Greenfield Supermarket"] == "Groceries"
    assert buckets["City Transit"] == "Transport"
    assert buckets["Hotel Miramar"] == "Holidays & travel"
    assert out["trips"]


def test_merchant_override_wins():
    assert SP.bucket_for("Greenfield Supermarket", "", {"greenfield": "Other"}) == "Other"
