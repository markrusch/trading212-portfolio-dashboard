"""Phone access: who gets in, with a software passkey standing in for Face ID."""
import base64
import hashlib
import http.client
import json
import os
import threading
import time
from http.server import ThreadingHTTPServer

import cbor2
import pytest
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec

from portfolio_dashboard import config, phone, server

HOST, ME = "pc.tail1234.ts.net", "me@example.com"
VIA = {"Host": HOST, "Tailscale-User-Login": ME}
OK = {"Origin": f"https://{HOST}", "X-Requested-With": "dashboard", "Content-Type": "application/json"}
b64 = lambda b: base64.urlsafe_b64encode(b).rstrip(b"=").decode()


class Key:
    def __init__(self, origin=f"https://{HOST}", verified=True):
        self.k, self.id, self.origin, self.flags = ec.generate_private_key(ec.SECP256R1()), os.urandom(16), origin, 0x05 if verified else 0x01

    def _client(self, kind, challenge):
        return json.dumps({"type": kind, "challenge": challenge, "origin": self.origin, "crossOrigin": False}).encode()

    def create(self, o):
        n = self.k.public_key().public_numbers()
        cose = cbor2.dumps({1: 2, 3: -7, -1: 1, -2: n.x.to_bytes(32, "big"), -3: n.y.to_bytes(32, "big")})
        auth = hashlib.sha256(HOST.encode()).digest() + bytes([self.flags | 0x40]) + bytes(4) + bytes(16) + len(self.id).to_bytes(2, "big") + self.id + cose
        return self._pack({"clientDataJSON": b64(self._client("webauthn.create", o["challenge"])),
                           "attestationObject": b64(cbor2.dumps({"fmt": "none", "attStmt": {}, "authData": auth}))})

    def get(self, o):
        auth, client = hashlib.sha256(HOST.encode()).digest() + bytes([self.flags]) + bytes(4), self._client("webauthn.get", o["challenge"])
        return self._pack({"clientDataJSON": b64(client), "authenticatorData": b64(auth),
                           "signature": b64(self.k.sign(auth + hashlib.sha256(client).digest(), ec.ECDSA(hashes.SHA256())))})

    def _pack(self, r):
        return {"id": b64(self.id), "rawId": b64(self.id), "type": "public-key", "response": r, "clientExtensionResults": {}}


@pytest.fixture()
def call(monkeypatch, tmp_path):
    monkeypatch.setenv("PORTFOLIO_PRIVATE_DIR", str(tmp_path / "private"))
    for name in ("DATA_DIR", "CACHE_DIR", "OUTPUT_DIR", "LOG_DIR"):
        (tmp_path / name).mkdir()
        monkeypatch.setattr(config, name, tmp_path / name)
    monkeypatch.setattr(config, "CONFIG_FILE", tmp_path / "config.toml")
    monkeypatch.setattr(config, "_demo", False)
    monkeypatch.setattr(server, "start_refresh", lambda: True)
    phone._sessions.clear()
    phone._challenges.clear()
    phone.save({"host": HOST, "login": ME})
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), phone.PhoneHandler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()

    def request(method, path, body=None, headers=None, cookie=None):
        c = http.client.HTTPConnection("127.0.0.1", httpd.server_address[1], timeout=5)
        h = {**VIA, **(OK if method == "POST" else {}), **({"Cookie": f"{phone.COOKIE}={cookie}"} if cookie else {}), **(headers or {})}
        c.request(method, path, body=json.dumps(body or {}) if method == "POST" else None, headers={k: v for k, v in h.items() if v is not None})
        r = c.getresponse()
        data = r.read()
        c.close()
        r.text = data.decode("utf-8", "replace")
        r.token = (r.headers.get("Set-Cookie") or "").partition("=")[2].partition(";")[0]
        return r

    yield request
    httpd.shutdown()
    httpd.server_close()


def add(call, key=None, code=None):
    key = key or Key()
    o = json.loads(call("POST", "/auth/enrol-options", {"code": code or phone.new_code()}).text)
    return key, call("POST", "/auth/enrol", key.create(o))


def unlock(call, key):
    answer = key.get(json.loads(call("POST", "/auth/login-options").text))
    return call("POST", "/auth/login", answer), answer


@pytest.mark.parametrize("headers", [
    {"Tailscale-User-Login": None},                        # public internet, or a program that skips Tailscale
    {"Tailscale-User-Login": "someone@example.com"},       # a person you shared this computer with
    {"Host": "evil.example"}, {"Host": "127.0.0.1"},
    {"Tailscale-Funnel-Request": "?1"},
])
def test_others_get_nothing_at_all(call, headers):
    for path in ("/", "/login", "/api/report", "/icon-180.png"):
        assert call("GET", path, headers=headers).status == 403
    assert call("POST", "/auth/login-options", headers=headers).status == 403


@pytest.mark.parametrize("path", ["/api/report", "/api/bank", "/api/status", "/api/plan", "/api/agent/threads", "/assets/app.js", "/.env", "/auth/ping"])
def test_nothing_is_readable_before_face_id(call, path):
    assert call("GET", path).status == 401
    assert call("GET", path, cookie="x" * 43).status == 401


def test_the_first_page_leads_to_the_lock_screen(call):
    r = call("GET", "/")
    assert r.status == 302 and r.headers["Location"] == "/login" and call("GET", "/login").status == 200


def test_add_unlock_and_lock(call):
    key, r = add(call)
    assert r.status == 200 and call("GET", "/api/bank", cookie=r.token).status == 200
    flags = r.headers["Set-Cookie"]
    assert flags.startswith("__Host-") and all(x in flags for x in ("Secure", "HttpOnly", "SameSite=Strict"))
    r, _ = unlock(call, key)
    assert r.status == 200 and "Rusch-Fund" in call("GET", "/", cookie=r.token).text
    call("POST", "/auth/lock", cookie=r.token)
    assert call("GET", "/api/bank", cookie=r.token).status == 401


def test_a_code_works_once_and_guessing_stops(call):
    code = phone.new_code()
    assert add(call, code=code[:4] + "-" + code[4:].lower())[1].status == 200
    assert call("POST", "/auth/enrol-options", {"code": code}).status == 403
    code = phone.new_code()
    for _ in range(phone.CODE_TRIES):
        assert call("POST", "/auth/enrol-options", {"code": "AAAAAAAA"}).status == 403
    assert call("POST", "/auth/enrol-options", {"code": code}).status == 403


def test_an_old_code_is_refused(call, monkeypatch):
    monkeypatch.setattr(phone, "CODE_LIFE", -1)
    assert call("POST", "/auth/enrol-options", {"code": phone.new_code()}).status == 403


def test_bad_passkeys_are_refused(call):
    key, _ = add(call)
    r, answer = unlock(call, key)
    assert call("POST", "/auth/login", answer).status == 403                  # the same answer again
    assert unlock(call, Key())[0].status == 403                               # a phone that was never added
    key.origin = "https://evil.example"
    assert unlock(call, key)[0].status == 403                                 # unlocked on another site
    key.origin, key.flags = f"https://{HOST}", 0x01
    assert unlock(call, key)[0].status == 403                                 # touched, but without Face ID
    assert add(call, Key(verified=False))[1].status == 403


def test_adding_needs_a_challenge_given_for_a_code(call):
    add(call)
    o = json.loads(call("POST", "/auth/login-options").text)
    phone.new_code()
    assert call("POST", "/auth/enrol", Key().create(o)).status == 403


def test_it_locks_when_idle_and_after_half_a_day(call):
    _, r = add(call)
    s = phone._sessions[phone._hash(r.token)]
    s["seen"] = time.time() - phone.IDLE - 1
    assert call("GET", "/api/bank", cookie=r.token).status == 401
    _, r = add(call)
    phone._sessions[phone._hash(r.token)]["start"] = time.time() - phone.LONGEST - 1
    assert call("GET", "/api/bank", cookie=r.token).status == 401


def test_phone_off_ends_open_sessions(call):
    _, r = add(call)
    phone.save({**phone.load(), "passkeys": []})
    assert call("GET", "/api/bank", cookie=r.token).status == 401


def test_what_the_phone_may_not_do(call):
    """Written out on purpose: a new address is closed to the phone unless this list is changed too."""
    closed = {p for (m, p), r in server.ROUTES.items() if not r.phone}
    assert closed == {"/api/saxo/login", "/api/agent/thread/delete", "/api/agent/report/delete", "/api/agent/memory/delete"}
    t = add(call)[1].token
    for path in closed:
        assert call("POST", path, cookie=t).status == 404
    for path in ("/auth/none", "/api/none", "/.env", "/api/agent/../../.env", "/api/agent/file?thread=../../..&name=.env"):
        assert call("GET", path, cookie=t).status == 404


def test_every_address_is_locked_and_refuses_other_sites(call):
    t = add(call)[1].token
    for method, path in server.ROUTES:
        assert call(method, path).status == 401
        if method == "POST":
            for origin in ("https://evil.example", None):
                assert call("POST", path, cookie=t, headers={"Origin": origin}).status == 403
    assert call("POST", "/api/refresh", cookie=t).status == 202


def test_questions_from_the_phone_are_counted(call, monkeypatch):
    from portfolio_dashboard import agent as AG
    asked = []
    monkeypatch.setattr(AG, "api_key_present", lambda: True)
    monkeypatch.setattr(AG, "agent_settings", lambda: {**AG.DEFAULTS, "phone_questions_per_day": 2})
    monkeypatch.setattr(AG, "start_turn", lambda tid, text, snap, mode, **k: asked.append((text, snap)) or type("T", (), {"id": "t1", "run": "r1"}))
    t = add(call)[1].token
    big = {"x": "y" * 300_000}
    assert call("POST", "/api/agent/send", {"message": "hello", "snapshot": big}, cookie=t).status == 202
    assert asked == [("hello", big)]
    assert call("POST", "/api/agent/send", {"message": "again"}, cookie=t).status == 202
    r = call("POST", "/api/agent/send", {"message": "too many"}, cookie=t)
    assert r.status == 429 and "limit" in r.text and len(asked) == 2
    assert call("POST", "/api/agent/send", {"message": "not signed in"}).status == 401 and len(asked) == 2


def test_pages_are_packed_for_the_phone(call):
    import gzip
    t = add(call)[1].token
    c = call("GET", "/assets/app.js", cookie=t, headers={"Accept-Encoding": "gzip"})
    assert c.headers["Content-Encoding"] == "gzip" and call("GET", "/assets/app.js", cookie=t).headers["Content-Encoding"] is None
    assert int(c.headers["Content-Length"]) < 200_000


def test_page_runs_only_its_own_scripts(call):
    r = call("GET", "/", cookie=add(call)[1].token)
    policy = r.headers["Content-Security-Policy"]
    script = next(p for p in policy.split(";") if "script-src" in p)
    assert "unsafe" not in script and "sha256-" in script and "connect-src 'self'" in policy and "http" not in policy
    assert r.headers["Cache-Control"] == "no-store"


def test_setup_refuses_a_public_or_foreign_tailscale(call, monkeypatch):
    status = {"BackendState": "Running", "Self": {"DNSName": HOST + ".", "UserID": 7}, "User": {"7": {"LoginName": ME}}}
    serve, ran = {}, []

    def fake(*a, **k):
        ran.append(a)
        return json.dumps(status if a[0] == "status" else serve)
    monkeypatch.setattr(phone, "_tailscale", fake)
    serve["AllowFunnel"] = {HOST + ":443": True}
    with pytest.raises(phone.PhoneError):
        phone.command([])
    serve.clear()
    serve["Web"] = {HOST + ":443": {"Handlers": {"/": {"Proxy": "http://127.0.0.1:3000"}}}}
    with pytest.raises(phone.PhoneError):
        phone.command([])
    serve.clear()
    assert phone.command([]) == 0 and ran[-1] == ("serve", "--bg", "--https=443", f"http://127.0.0.1:{phone.PORT}")
    status["Self"]["Tags"] = ["tag:server"]
    with pytest.raises(phone.PhoneError):
        phone.command([])


def test_listens_on_this_computer_only(call):
    httpd = phone.start(0)
    assert httpd.server_address[0] == "127.0.0.1"
    httpd.shutdown()
    httpd.server_close()


def test_face_id_opens_the_app_once(call):
    """Closing the app and opening it again is a second page, which goes to the lock screen even if the phone said nothing."""
    key, r = add(call)
    assert call("GET", "/", cookie=r.token).status == 200 and call("GET", "/api/bank", cookie=r.token).status == 200
    again = call("GET", "/", cookie=r.token)
    assert again.status == 302 and again.headers["Location"] == "/login"
    assert call("GET", "/api/bank", cookie=r.token).status == 401       # and the old page is locked too
    assert call("GET", "/", cookie=unlock(call, key)[0].token).status == 200


def test_closing_ends_the_session_but_not_a_newer_one(call):
    key, r = add(call)
    gone = call("POST", "/auth/lock", {"closing": True}, cookie=r.token)
    assert gone.status == 200 and not gone.headers.get("Set-Cookie")     # it can arrive after the next Face ID
    assert call("GET", "/api/bank", cookie=r.token).status == 401


def demo_cookie(r):
    c = next(v for k, v in r.getheaders() if k == "Set-Cookie" and "pd_demo" in v)
    return c.partition(";")[0]


def test_demo_mode_shows_nothing_of_yours(call, monkeypatch, tmp_path):
    out = tmp_path / "OUTPUT_DIR"
    monkeypatch.setattr(server, "OUTPUT_DIR", out)
    (out / "report.json").write_text('{"mine": 1}')
    (out / "report_demo.json").write_text('{"invented": 1}')
    monkeypatch.setattr(server.State, "json_bytes", None)
    started = []
    monkeypatch.setattr(server, "start_sample", lambda: started.append(1) or True)
    key, r = add(call)
    call("GET", "/", cookie=r.token)
    on = call("POST", "/api/demo", {"on": True}, cookie=r.token)
    demo = demo_cookie(on)
    assert demo == "__Host-pd_demo=on" and all(x in on.headers["Set-Cookie"] for x in ("HttpOnly", "Secure")) and not started
    see = lambda method, path, body=None: call(method, path, body, headers={"Cookie": f"{phone.COOKIE}={r.token}; {demo}"})
    assert "window.__DEMO__=true" in see("GET", "/").text                # opens again without Face ID
    assert see("GET", "/api/report").text == '{"invented": 1}'
    assert {a["bank"] for a in json.loads(see("GET", "/api/bank").text)["accounts"]} == {"Example Bank", "Sample Pay"}
    assert json.loads(see("GET", "/api/plan").text) == {"plan": None, "changes": []}
    assert see("POST", "/api/refresh").status == 202 and started
    for method, path in server.ROUTES:
        if (method, path) not in server.SAMPLE_ROUTES:
            assert see(method, path).status == 404, path
    # back to your own figures: only after Face ID
    off = see("POST", "/api/demo", {"on": False})
    assert demo_cookie(off) == "__Host-pd_demo=" and call("GET", "/api/report", cookie=r.token).status == 401
    assert call("GET", "/api/report", cookie=unlock(call, key)[0].token).text == '{"mine": 1}'


def test_demo_mode_stays_on_after_locking(call):
    key, r = add(call)
    t = unlock(call, key)[0].token
    assert "window.__DEMO__=true" in call("GET", "/", headers={"Cookie": f"{phone.COOKIE}={t}; __Host-pd_demo=on"}).text
