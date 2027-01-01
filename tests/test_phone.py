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


def test_the_phone_can_look_and_refresh_but_not_change_anything(call):
    t = add(call)[1].token
    for path in ("/api/agent/status", "/api/agent/threads", "/api/agent/file?thread=x&name=y", "/auth/none"):
        assert call("GET", path, cookie=t).status == 404
    for path in ("/api/agent/send", "/api/agent/memory/delete", "/api/changes/undo", "/api/saxo/login"):
        assert call("POST", path, cookie=t).status == 404
    assert call("POST", "/api/refresh", cookie=t).status == 202
    assert call("POST", "/api/refresh", cookie=t, headers={"Origin": "https://evil.example"}).status == 403
    assert call("POST", "/api/refresh", cookie=t, headers={"Origin": None}).status == 403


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
