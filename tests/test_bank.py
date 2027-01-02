"""Bank accounts against a fake Enable Banking: reading, sharing, transfers, and what must never leave the private folder."""
import base64
import json
from datetime import date
from pathlib import Path
from types import SimpleNamespace

import pytest
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa

from portfolio_dashboard import bank, config, readonly

TODAY = date(2026, 12, 20)
SET = SimpleNamespace(spending_overrides={}, own_transfers=["M. Example"])
RABO, JOINT, LANDLORD = "NL91RABO0417164300", "LT121000011101001000", "NL20INGB0001234567"


def pay(day, amount, name="", iban=None, status="BOOK", text=()):
    side = "creditor" if amount < 0 else "debtor"
    return {"status": status, "booking_date": day, "transaction_amount": {"amount": str(abs(amount)), "currency": "EUR"},
            "credit_debit_indicator": "DBIT" if amount < 0 else "CRDT", side: {"name": name} if name else None,
            side + "_account": {"iban": iban} if iban else None, "remittance_information": list(text)}


class Api:
    """Enough of the service to link two banks and read them."""
    def __init__(self, key):
        self.key, self.calls, self.fail, self.state = key, [], {}, None
        self.tx = {"r1": [pay("2026-11-02", -900, "Landlord", LANDLORD), pay("2026-11-25", 3000, "Employer"), pay("2026-11-26", -700, "", JOINT),
                          pay("2026-11-27", -500, "Trading 212 Markets"), pay("2026-11-28", -50, "M. Example"), pay("2026-12-19", -10, "Shop", status="PDNG")],
                   "j1": [pay("2026-11-26", 700, "M Example", RABO), pay("2026-11-27", 700, "Partner", "NL00PARTNER"), pay("2026-11-30", -80, "Albert Heijn 1234")]}

    def __call__(self, method, url, params=None, json=None, timeout=None, allow_redirects=None, headers=None):
        assert url.startswith("https://api.enablebanking.com/") and allow_redirects is False
        head, body, sig = headers["Authorization"].split()[1].split(".")
        self.key.public_key().verify(base64.urlsafe_b64decode(sig + "=="), f"{head}.{body}".encode(), padding.PKCS1v15(), hashes.SHA256())
        path = url.removeprefix(bank.API)
        self.calls.append((method, path, params))
        for part, (code, d) in self.fail.items():
            if part in path:
                return self._r(code, d)
        if path == "/aspsps":
            return self._r(200, {"aspsps": [{"name": n, "country": "NL", "maximum_consent_validity": 15552000} for n in ("Rabobank", "Revolut", "ING")]})
        if path == "/auth":
            self.state, self.bank = json["state"], json["aspsp"]["name"]
            return self._r(200, {"url": "https://bank.example/approve"})
        if path == "/sessions":
            acc = ({"uid": "r1", "account_id": {"iban": RABO}, "identification_hash": "HR", "currency": "EUR"} if self.bank == "Rabobank" else
                   {"uid": "j1", "account_id": {"iban": JOINT}, "identification_hash": "HJ", "currency": "EUR"})
            return self._r(200, {"session_id": "s-" + self.bank, "accounts": [acc], "access": {"valid_until": "2027-06-18T00:00:00+00:00"}})
        if method == "DELETE":
            return self._r(200, {})
        uid = path.split("/")[2]
        if path.endswith("/balances"):   # the available balance includes an overdraft and must not be used
            return self._r(200, {"balances": [{"balance_type": "CLAV", "balance_amount": {"amount": "9999", "currency": "EUR"}},
                                              {"balance_type": "CLBD", "balance_amount": {"amount": "1000", "currency": "EUR"}}]})
        rows = [t for t in self.tx[uid] if t["booking_date"] >= params["date_from"]]
        if params.get("continuation_key"):
            return self._r(200, {"transactions": rows[1:], "continuation_key": None})
        return self._r(200, {"transactions": rows[:1], "continuation_key": "more"})

    @staticmethod
    def _r(code, d):
        return SimpleNamespace(status_code=code, json=lambda: d)


@pytest.fixture()
def api(monkeypatch, tmp_path):
    monkeypatch.setenv("PORTFOLIO_PRIVATE_DIR", str(tmp_path / "private"))
    monkeypatch.setattr(config, "_demo", False)
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    pem = tmp_path / "app.pem"
    pem.write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
    bank.setup("11111111-2222-3333-4444-555555555555", pem, "https://localhost/bank")
    fake = Api(key)
    monkeypatch.setattr(readonly.requests.Session, "request", lambda self, method, url, **kw: fake(method, url, **kw))
    return fake


def connect(api, name, *answers):
    given = iter(answers)
    ask = lambda q: f"https://localhost/bank?code=abc&state={api.state}" if q.startswith("Address") else next(given)
    return bank.link(name, ask=ask, show=lambda *_: None, open_url=lambda u: None)


def both(api, payments="y"):
    connect(api, "Rabobank", "y", "Current", "n")
    connect(api, "revolut", "", "Joint", "y", "50", payments)
    bank.refresh(today=TODAY)
    return bank.view(SET, TODAY)


def test_net_worth_uses_booked_balance_and_your_share(api):
    v = both(api)
    assert [(a["label"], a["value"]) for a in v["accounts"]] == [("Current", 1000), ("Joint", 500)]
    assert v["total"] == 1500 and v["complete"]


def test_two_currencies_on_one_iban_stay_apart(api):
    """Revolut lists one IBAN once per currency, with the same fingerprint."""
    real = api.__class__.__call__

    def twice(self, method, url, **kw):
        r = real(self, method, url, **kw)
        if url.endswith("/sessions") and method == "POST":
            d = r.json()
            a = d["accounts"][0]
            d["accounts"] = [a, {**a, "uid": "r1", "currency": "GBP"}, {**a, "uid": "r1", "currency": "GBP"}]
        return r
    api.__class__.__call__ = twice
    try:
        row = connect(api, "Revolut", *["y", "x", "n"] * 3)
    finally:
        api.__class__.__call__ = real
    assert [a["hash"] for a in row["accounts"]] == ["HJ:EUR", "HJ:GBP", "HJ:GBP:2"]


def test_setup_finds_the_key_in_downloads(api, monkeypatch, tmp_path):
    app = "99999999-2222-3333-4444-555555555555"
    (tmp_path / "Downloads").mkdir()
    (tmp_path / "Downloads" / f"{app}.pem").write_text((tmp_path / "app.pem").read_text())
    monkeypatch.setattr(bank.Path, "home", lambda: tmp_path)
    given = iter([app, "", ""])
    assert bank.command(["setup"], SET, ask=lambda q: next(given)) == 0
    assert bank._read("bank_app.json") == {"app_id": app, "redirect": "https://localhost/bank"}


def test_country_of_a_bank():
    assert bank.which(["Rabobank"]) == ("Rabobank", "NL") and bank.which(["revolut"]) == ("revolut", "LT")
    assert bank.which(["Revolut LT"]) == ("Revolut", "LT") == bank.which(["Revolut", "lt"]) and bank.which(["Knab", "nl"])[1] == "NL"


def test_own_transfers_are_neither_income_nor_spending(api):
    nov = next(m for m in both(api)["months"] if m["month"] == "2026-11")
    assert nov["in"] == 3000                     # not the top-ups of the joint account, also not the other person's
    assert nov["out"] == 900 + 80 * 0.5          # not the joint account, Trading 212 or your own name
    assert nov["buckets"]["Groceries"] == 40


def test_averages_only_use_months_read_in_full(api):
    months = {m["month"]: m["full"] for m in both(api)["months"]}
    assert months["2026-11"] is True
    api.tx["r1"].append(pay("2026-12-15", -20, "Shop"))
    bank.refresh(force=True, today=TODAY)
    months = {m["month"]: m["full"] for m in bank.view(SET, TODAY)["months"]}
    assert months["2026-12"] is False            # still running


def test_joint_payments_are_only_read_when_agreed(api):
    v = both(api, payments="")
    assert not any("/j1/transactions" in c[1] for c in api.calls)
    assert {p["account"] for p in v["payments"]} == {"Current"} and v["total"] == 1500


def test_banks_are_not_asked_more_than_every_six_hours(api):
    both(api)
    n = len(api.calls)
    bank.refresh(today=TODAY)
    assert len(api.calls) == n


def test_later_reads_replace_the_overlap_without_duplicates(api):
    both(api)
    before = len(bank.view(SET, TODAY)["payments"])
    bank.refresh(force=True, today=TODAY)
    assert len(bank.view(SET, TODAY)["payments"]) == before


def test_a_failed_read_keeps_the_last_figures_and_says_why(api):
    both(api)
    api.fail = {"/r1/balances": (429, {"error": "ASPSP_RATE_LIMIT_EXCEEDED"}), "/j1/balances": (401, {"error": "EXPIRED_SESSION"})}
    bank.refresh(force=True, today=TODAY)
    r, j = bank.view(SET, TODAY)["accounts"]
    assert r["value"] == 1000 and "no more reads" in r["error"] and not r["ended"]
    assert j["value"] == 500 and j["ended"]
    api.fail = {}
    connect(api, "Revolut", "", "Joint", "y", "50", "y")     # approving again reads it at once
    bank.refresh(today=TODAY)
    assert not bank.view(SET, TODAY)["accounts"][1]["ended"]


def test_an_answer_for_another_request_is_refused(api):
    with pytest.raises(bank.BankError):
        bank.link("Rabobank", ask=lambda q: "https://localhost/bank?code=abc&state=forged", show=lambda *_: None, open_url=lambda u: None)
    assert bank.links() == [] and not any(c[1] == "/sessions" for c in api.calls)


def test_unlink_ends_the_consent_and_deletes_the_data(api):
    both(api)
    assert bank.unlink("rabobank")
    assert ("DELETE", "/sessions/s-Rabobank", None) in api.calls
    assert list(bank._read("bank_data.json")) == ["HJ:EUR"]


def test_only_reads_are_possible(api):
    both(api)
    bank.unlink("Revolut")
    assert {(m, p) for m, p, _ in api.calls if m != "GET"} <= {("POST", "/auth"), ("POST", "/sessions"), ("DELETE", "/sessions/s-Revolut")}


def test_no_account_numbers_of_others_are_stored_or_shown(api):
    shown = json.dumps(both(api))
    stored = "".join(p.read_text() for p in config.private_dir().iterdir() if p.suffix == ".json")
    for iban in (RABO, JOINT, LANDLORD):
        assert iban not in shown and iban not in stored


def test_bank_data_is_out_of_reach_of_report_email_and_agent(api):
    both(api)
    assert not config.private_dir().is_relative_to(config.ROOT)
    for name in ("agent", "research_tools", "plan_tools", "equity_tools", "desk", "pipeline", "report", "payload", "render_email", "mailer"):
        src = (Path(bank.__file__).parent / f"{name}.py").read_text(encoding="utf-8")
        assert "private_dir" not in src and "import bank" not in src and "/api/bank" not in src


def test_private_files_are_for_this_user_only(api):
    import os
    if os.name == "posix":
        assert all(p.stat().st_mode & 0o077 == 0 for p in config.private_dir().iterdir())


def test_demo_has_its_own_accounts(api, monkeypatch):
    both(api)
    monkeypatch.setattr(config, "_demo", True)
    v = bank.view(SET, TODAY)
    assert v["linked"] and "Joint account" in [a["label"] for a in v["accounts"]] and "Landlord" not in json.dumps(v)


def test_history_works_back_from_todays_balance(api):
    """Every day is today's balance minus what was booked after it, at your share; its last day is the total shown."""
    v = both(api)
    h = v["history"]
    assert h["values"][-1] == v["total"] == 1500 and not h["level"]
    day = lambda d: h["values"][(date.fromisoformat(d) - date.fromisoformat(h["from"])).days]
    # Rabobank: 1000 now, after -50 on the 28th and -500 on the 27th; joint: 1000 now, after -80 on the 30th and +700 on the 27th
    assert day("2026-11-27") == (1000 + 50) + (1000 + 80) / 2
    assert day("2026-11-26") == (1000 + 50 + 500) + (1000 + 80 - 700) / 2


def test_history_of_an_account_without_payments_is_level_until_first_read(api):
    v = both(api, payments="n")
    assert v["history"]["level"] == ["Joint"] and v["history"]["values"][-1] == 1500
    data = bank._read("bank_data.json")
    data["HJ:EUR"]["seen"] = {"2026-12-01": 400, "2026-12-10": 1000}
    h = bank._history(bank.links(), data, TODAY)
    day = lambda d: h["values"][(date.fromisoformat(d) - date.fromisoformat(h["from"])).days]
    assert day("2026-12-09") == 1000 + 200 and day("2026-12-10") == 1000 + 500


def test_scripts_of_the_agent_and_the_maths_never_touch_bank_data():
    import re
    web = Path(bank.__file__).parent / "web"
    for name in ("agent.js", "quant.js"):
        text = (web / name).read_text(encoding="utf-8")
        assert not re.search(r"\bBK\b|\bwealth\(|\bflows\(|/api/bank", text), name
