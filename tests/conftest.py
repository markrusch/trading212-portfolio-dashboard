from datetime import date

import numpy as np
import pandas as pd
import pytest

from portfolio_dashboard import demo

TODAY = date(2026, 6, 17)


@pytest.fixture(scope="session")
def prices():
    """Synthetic daily closes, so the tests need no network."""
    idx = pd.bdate_range("2023-01-02", TODAY)
    rng = np.random.default_rng(1)
    steps = rng.normal(0.0004, 0.01, (len(idx), len(demo.SAMPLE)))
    return pd.DataFrame(100 * np.exp(steps.cumsum(axis=0)), index=idx, columns=list(demo.YAHOO.values()))


@pytest.fixture(scope="session")
def ledger(prices):
    return demo.build_ledger(prices, TODAY)
