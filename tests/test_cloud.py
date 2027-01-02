"""The locked copy at Supabase: what leaves this computer, who can read it, and when it is sent."""
import base64
import gzip
import json
import re
from types import SimpleNamespace

import pytest
from cryptography.exceptions import InvalidTag

from portfolio_dashboard import cloud, config, readonly, server

URL, KEY = "https://abcdefghijklmnopqrst.supabase.co", "sb_publishable_abcdefghij1234567890"


@pytest.fixture()
def supa(monkeypatch, tmp_path):
    """A stand-in with the rules of cloud.SQL. The SQL itself is checked against Postgres, see CONTRIBUTING.md."""
    monkeypatch.setenv("PORTFOLIO_PRIVATE_DIR", str(tmp_path / "private"))
    for name in ("DATA_DIR", "CACHE_DIR", "OUTPUT_DIR", "LOG_DIR"):
        (tmp_path / name).mkdir()
        monkeypatch.setattr(config, name, tmp_path / name)
    monkeypatch.setattr(cloud, "OUTPUT_DIR", tmp_path / "OUTPUT_DIR")
    monkeypatch.setattr(config, "CONFIG_FILE", tmp_path / "config.toml")
    monkeypatch.setattr(config, "_demo", False)
    (tmp_path / "config.toml").write_text('[phone]\nbackend = "supabase"\n')
    config.report_file().write_text('{"account":{"total_value":81234.5},"name":"Secret Fund"}')
    sql = cloud.setup(URL, KEY).read_text()
    s = SimpleNamespace(items={}, sent=[], hash=re.search(r"values \(true, '([0-9a-f]{64})'\)", sql).group(1), status=204, config=tmp_path / "config.toml", sql=sql)

    def request(self, method, url, params=None, json=None, headers=None, timeout=None, allow_redirects=None):
        import hashlib
        s.sent.append((method, url, json, headers))
        assert url.startswith(URL + "/rest/v1/rpc/rf_") and headers == {"apikey": KEY}
        if hashlib.sha256(json["p_token"].encode()).hexdigest() != s.hash:
            return SimpleNamespace(status_code=401, headers={})
        what = url.rsplit("_", 1)[1]
        if s.status < 300 and what == "put":
            s.items[json["p_id"]] = (json["p_data"], json["p_minutes"])
        elif what == "delete":
            s.items.pop(json["p_id"], None)
        elif what == "reset":
            s.items.clear()
            s.hash = json["p_hash"]
        return SimpleNamespace(status_code=s.status, headers={})
    monkeypatch.setattr(readonly.requests.Session, "request", request)
    return s


def secret():
    return base64.b64decode(cloud.load()["secret"])


def test_the_copy_opens_with_the_key_and_only_then(supa):
    assert cloud.publish()
    (name, (text, minutes)), = supa.items.items()
    d = json.loads(gzip.decompress(cloud.unseal(secret(), "copy", text)))
    assert json.loads(d["report"])["account"]["total_value"] == 81234.5 and not d["bank"]["linked"] and d["bank"]["accounts"] == d["bank"]["other"] == [] and minutes is None
    with pytest.raises(InvalidTag):
        cloud.unseal(b"x" * 32, "copy", text)
    raw = bytearray(base64.b64decode(text))
    raw[40] ^= 1
    with pytest.raises(InvalidTag):
        cloud.unseal(secret(), "copy", base64.b64encode(raw).decode())


def test_nothing_readable_and_no_key_is_ever_sent(supa):
    cloud.publish()
    cloud.phone_link("https://my-app.vercel.app")
    sent = json.dumps(supa.sent, default=str)
    key = secret()
    for s in ("Secret Fund", "81234", base64.b64encode(key).decode(), key.hex(), base64.urlsafe_b64encode(key).decode().rstrip("=")):
        assert s not in sent and s not in supa.sql
    assert cloud.write_token(key) not in supa.sql       # the SQL file holds its fingerprint


def test_same_figures_look_different_every_time(supa):
    cloud.publish()
    a = next(iter(supa.items.values()))[0]
    cloud.publish()
    assert len(supa.items) == 1 and next(iter(supa.items.values()))[0] != a


@pytest.mark.parametrize("backend, sends", [("local", False), ("supabase", True), ("both", True)])
def test_the_setting_decides(supa, backend, sends):
    supa.config.write_text(f'[phone]\nbackend = "{backend}"\n')
    st = config.load_settings()
    assert cloud.publish() is sends and bool(supa.sent) is sends
    assert (st.phone_local, st.phone_cloud) == (backend != "supabase", backend != "local")


def test_an_unknown_backend_is_an_error(supa):
    supa.config.write_text('[phone]\nbackend = "firebase"\n')
    with pytest.raises(ValueError, match="local, supabase, both"):
        config.load_settings()


def test_demo_and_a_half_written_report_are_not_sent(supa, monkeypatch):
    monkeypatch.setattr(config, "_demo", True)
    assert not cloud.publish()
    monkeypatch.setattr(config, "_demo", False)
    config.report_file().write_text('{"account": ')
    with pytest.raises(ValueError):
        cloud.publish()
    assert not supa.sent


def test_a_failed_upload_is_remembered_and_never_stops_the_dashboard(supa):
    supa.status = 503
    cloud.publish_quietly()
    assert "pauses after a week" in cloud.load()["error"]
    supa.status = 204
    assert cloud.publish() and cloud.load()["error"] is None


def test_the_phone_link_is_short_lived_and_hands_over_the_key(supa):
    link = cloud.phone_link("https://my-app.vercel.app/")
    address, ticket = link.split("#add=")
    ticket = base64.urlsafe_b64decode(ticket + "=")
    assert address == "https://my-app.vercel.app/"
    text, minutes = supa.items[cloud.name_of(ticket, "link")]
    assert minutes == cloud.LINK_MINUTES and cloud.unseal(ticket, "link", text) == secret()
    for bad in ("http://my-app.vercel.app", "https://x.app/path", "my-app.vercel.app"):
        with pytest.raises(cloud.CloudError):
            cloud.phone_link(bad)


def test_reset_deletes_everything_and_changes_the_key(supa):
    cloud.publish()
    old = secret()
    cloud.reset()
    assert supa.items == {} and secret() != old
    assert cloud.publish() and cloud.name_of(old, "copy") not in supa.items


def test_keys_with_too_much_power_are_refused(supa):
    part = lambda d: base64.urlsafe_b64encode(json.dumps(d).encode()).decode().rstrip("=")
    admin = f"{part({'alg': 'HS256'})}.{part({'role': 'service_role'})}.sig"
    for key in ("sb_secret_abcdefghij1234567890", admin, ""):
        with pytest.raises(cloud.CloudError):
            cloud.setup(URL, key)
    with pytest.raises(cloud.CloudError):
        cloud.setup("https://evil.example", KEY)
    cloud.setup(URL, f"{part({'alg': 'HS256'})}.{part({'role': 'anon'})}.sig")


def test_setup_again_keeps_the_key(supa):
    old = secret()
    assert cloud.command(["setup", URL, KEY]) == 0 and secret() == old


def test_the_app_folder_holds_no_figures_and_talks_to_one_place(supa):
    cloud.publish()
    out = cloud.export_app()
    text = "".join(p.read_text(encoding="utf-8", errors="replace") for p in out.rglob("*") if p.suffix in (".html", ".json", ".webmanifest") or p.name == "_headers")
    for s in ("Secret Fund", "81234", cloud.load()["secret"], secret().hex()):
        assert s not in text
    headers = {h["key"]: h["value"] for h in json.loads((out / "vercel.json").read_text())["headers"][0]["headers"]}
    policy = headers["Content-Security-Policy"]
    assert f"connect-src 'self' {URL};" in policy and "frame-ancestors 'none'" in policy
    assert "unsafe" not in next(p for p in policy.split(";") if "script-src" in p)
    html = (out / "index.html").read_text(encoding="utf-8")
    assert html.index("Content-Security-Policy") < html.index("<script") and "/assets/cloud.js" in html and "phone.js" not in html
    for name in set(re.findall(r'(?:src|href)="/([^"?]+)', html)):
        assert (out / name).is_file(), name


def test_the_daily_phone_server_follows_the_setting(supa):
    from portfolio_dashboard import phone
    with pytest.raises(phone.PhoneError, match="backend"):
        phone.command([])


def test_the_page_on_this_computer_does_not_talk_to_supabase(supa):
    assert "supabase" not in server.page()[1] and "supabase" not in server.page(phone=True)[1]
