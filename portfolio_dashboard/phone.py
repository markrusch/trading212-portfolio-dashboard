"""The dashboard on your iPhone, over your own private network, locked with Face ID.

Three separate things have to be right before any figure is sent:
  1. The request comes through Tailscale, from your own login. Nothing is open to the internet: this server listens on this
     computer only, and Tailscale Serve passes on requests from devices you signed in yourself.
  2. The phone unlocks a passkey with Face ID. A passkey can only be added with a code shown on this computer.
  3. What is asked for is marked for the phone in server.ROUTES. Deleting for good and signing in to a broker are not. Questions to
     the research agent cost money, so the phone has a daily limit.
"""
from __future__ import annotations

import base64
import hashlib
import json
import logging
import re
import secrets
import shutil
import subprocess
import threading
import time
from http.server import ThreadingHTTPServer
from pathlib import Path

from .config import private_dir, write_private
from .payload import WEB
from .server import Handler

log = logging.getLogger("dashboard.phone")
PORT = 8051
IDLE, LONGEST = 300, 12 * 3600      # lock after five minutes without the page on screen, and twice a day regardless
CODE_LIFE, CODE_TRIES = 600, 5
ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"
COOKIE = "__Host-pd"
OPEN = {"/login": ("login.html", "text/html"), "/login.js": ("login.js", "text/javascript"), "/icon-180.png": ("icon-180.png", "image/png"),
        "/icon-512.png": ("icon-512.png", "image/png"), "/manifest.webmanifest": ("manifest.webmanifest", "application/manifest+json")}
ASK, ASK_BYTES = "/api/agent/send", 1_000_000      # a question carries the trade analysis shown on the page
_lock = threading.RLock()
_sessions: dict[str, dict] = {}
_challenges: dict[str, tuple[float, bytes]] = {}


# ---------------------------------------------------------------- settings on disk
_cache: tuple[tuple, str] | None = None


def load() -> dict:
    """Read on every request, so it is only read from disk again when the file changed (also by the command line)."""
    global _cache
    p = private_dir() / "phone.json"
    try:
        st = p.stat()
        stamp = (str(p), st.st_mtime_ns, st.st_size, st.st_ino)
        hit = _cache
        if hit is None or hit[0] != stamp:
            hit = _cache = (stamp, p.read_text(encoding="utf-8"))
        d = json.loads(hit[1])
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def save(d: dict) -> None:
    write_private(private_dir() / "phone.json", json.dumps(d))


def _hash(s: str) -> str:
    return hashlib.sha256(s.encode()).hexdigest()


def new_code() -> str:
    code = "".join(secrets.choice(ALPHABET) for _ in range(8))
    with _lock:
        save({**load(), "code": {"hash": _hash(code), "until": time.time() + CODE_LIFE, "tries": CODE_TRIES}})
    return code


def _code_ok(given: str) -> bool:
    with _lock:
        d = load()
        c = d.get("code") or {}
        if not c or c["until"] < time.time() or c["tries"] <= 0:
            return False
        if secrets.compare_digest(c["hash"], _hash(re.sub(r"[\s-]", "", given).upper())):
            return True
        c["tries"] -= 1
        save({**d, "code": c})
        return False


# ---------------------------------------------------------------- passkeys and sessions
def _b64(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def _unb64(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def _ask(kind: str, challenge: bytes) -> None:
    with _lock:
        now = time.time()
        for k in [k for k, (t, _) in _challenges.items() if t < now]:
            del _challenges[k]
        while len(_challenges) >= 20:
            del _challenges[next(iter(_challenges))]
        _challenges[f"{kind}:{_b64(challenge)}"] = (now + 120, challenge)


def _asked(kind: str, credential: dict) -> bytes | None:
    """The challenge this answer belongs to. Each can be used once."""
    try:
        said = json.loads(_unb64(credential["response"]["clientDataJSON"]))["challenge"]
    except Exception:
        return None
    with _lock:
        hit = _challenges.pop(f"{kind}:{said}", None)
    return hit[1] if hit and hit[0] >= time.time() else None


def enrol_options() -> str:
    import webauthn
    from webauthn.helpers.structs import AuthenticatorSelectionCriteria, ResidentKeyRequirement, UserVerificationRequirement
    d = load()
    o = webauthn.generate_registration_options(
        rp_id=d["host"], rp_name="Rusch-Fund", user_name=d["login"],
        authenticator_selection=AuthenticatorSelectionCriteria(resident_key=ResidentKeyRequirement.PREFERRED,
                                                               user_verification=UserVerificationRequirement.REQUIRED))
    _ask("enrol", o.challenge)
    return webauthn.options_to_json(o)


def enrol(credential: dict) -> str | None:
    import webauthn
    d, challenge = load(), _asked("enrol", credential)
    if challenge is None:
        return None
    try:
        v = webauthn.verify_registration_response(credential=credential, expected_challenge=challenge, expected_rp_id=d["host"],
                                                  expected_origin=f"https://{d['host']}", require_user_verification=True)
    except Exception as exc:
        log.warning("Passkey refused: %s", exc)
        return None
    with _lock:
        d = load()
        if not d.get("code"):       # the code was used in the meantime
            return None
        key = {"id": _b64(v.credential_id), "public_key": _b64(v.credential_public_key), "count": v.sign_count, "added": time.time()}
        save({**d, "code": None, "passkeys": (d.get("passkeys") or []) + [key]})
    log.info("A phone was added")
    return _start(key["id"])


def login_options() -> str:
    import webauthn
    from webauthn.helpers.structs import PublicKeyCredentialDescriptor, UserVerificationRequirement
    d = load()
    o = webauthn.generate_authentication_options(rp_id=d["host"], user_verification=UserVerificationRequirement.REQUIRED, allow_credentials=[
        PublicKeyCredentialDescriptor(id=_unb64(k["id"])) for k in d.get("passkeys") or []])
    _ask("login", o.challenge)
    return webauthn.options_to_json(o)


def login(credential: dict) -> str | None:
    import webauthn
    d, challenge = load(), _asked("login", credential)
    key = next((k for k in d.get("passkeys") or [] if k["id"] == credential.get("id")), None)
    if challenge is None or key is None:
        return None
    try:
        v = webauthn.verify_authentication_response(
            credential=credential, expected_challenge=challenge, expected_rp_id=d["host"], expected_origin=f"https://{d['host']}",
            credential_public_key=_unb64(key["public_key"]), credential_current_sign_count=key["count"], require_user_verification=True)
    except Exception as exc:
        log.warning("Unlock refused: %s", exc)
        return None
    with _lock:
        d = load()
        for k in d.get("passkeys") or []:
            if k["id"] == key["id"]:
                k["count"] = v.new_sign_count
        save(d)
    return _start(key["id"])


def _start(passkey: str) -> str:
    token, now = secrets.token_urlsafe(32), time.time()
    with _lock:
        for t in [t for t, s in _sessions.items() if not _alive(s, now)]:
            del _sessions[t]
        _sessions[_hash(token)] = {"passkey": passkey, "start": now, "seen": now, "opened": False}
    return token


def _alive(s: dict, now: float) -> bool:
    return now - s["seen"] <= IDLE and now - s["start"] <= LONGEST


def signed_in(token: str) -> bool:
    now = time.time()
    with _lock:
        s = _sessions.get(_hash(token)) if token else None
        if not s or not _alive(s, now) or s["passkey"] not in {k["id"] for k in load().get("passkeys") or []}:
            _sessions.pop(_hash(token or ""), None)
            return False
        s["seen"] = now
        return True


def open_page(token: str, again: bool = False) -> bool:
    """Each Face ID opens the app once. Closing it and opening it again is a new page, which needs Face ID again, also when the
    phone could not say that it was closed. again=True lets the page open once more, for a change of mode."""
    with _lock:
        s = _sessions.get(_hash(token))
        if not s or (s["opened"] and not again):
            _sessions.pop(_hash(token), None)
            return False
        s["opened"] = not again
        return True


# ---------------------------------------------------------------- questions to the agent
def may_ask(limit: int) -> bool:
    """Count a question asked from the phone, unless today's limit is reached."""
    from datetime import date
    with _lock:
        d, today = load(), date.today().isoformat()
        n = (d.get("asked") or {}).get(today, 0)
        if n >= limit:
            return False
        save({**d, "asked": {today: n + 1}})
        return True


# ---------------------------------------------------------------- web server
class PhoneHandler(Handler):
    timeout = 30
    phone = True
    compress = True
    biggest = 64_000
    cookie: str | None = None
    demo_cookie, cookie_rules = "__Host-pd_demo", "Path=/; Secure; HttpOnly; SameSite=Strict"

    def end_headers(self):
        if self.cookie is not None:
            self.send_header("Set-Cookie", f"{COOKIE}={self.cookie}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age={LONGEST if self.cookie else 0}")
        super().end_headers()

    def _host_ok(self) -> bool:
        """Your Tailscale login, on this computer's Tailscale name. Tailscale sets the login header and removes forged ones;
        requests from the public internet (Funnel) and from shared machines without a login do not have it."""
        d = load()
        who = self.headers.get_all("Tailscale-User-Login") or []
        return bool(d.get("host") and d.get("login") and (self.headers.get("Host") or "").lower() == d["host"] and len(who) == 1
                    and who[0].lower() == d["login"].lower() and not self.headers.get("Tailscale-Funnel-Request"))

    def _post_ok(self) -> bool:
        return (self.headers.get("Origin") == f"https://{load().get('host')}" and self.headers.get("X-Requested-With") == "dashboard"
                and (self.headers.get("Content-Type") or "").startswith("application/json"))

    def _token(self) -> str:
        return self._cookie(COOKIE)

    def _switch_demo(self, on: bool):
        """Your own figures come back only after Face ID, so the phone can be handed to someone in demo mode."""
        if on:
            open_page(self._token(), again=True)
        else:
            with _lock:
                _sessions.pop(_hash(self._token()), None)
            self.cookie = ""
        super()._switch_demo(on)

    def _body(self) -> dict:
        size = self.headers.get("Content-Length") or "0"
        if not size.isdecimal() or int(size) > self.biggest:
            self.close_connection = True
        return super()._body()

    def do_GET(self):
        if not self._host_ok():
            return self._error(403, "forbidden")
        path = self.path.partition("?")[0]
        if path in OPEN:
            name, kind = OPEN[path]
            return self._send(200, (WEB / name).read_bytes(), kind)
        if not signed_in(self._token()):
            if path in ("/", "/index.html"):
                return self._send(302, b"", "text/plain", extra={"Location": "/login"})
            return self._error(401, "locked")
        if path in ("/", "/index.html") and not open_page(self._token()):
            return self._send(302, b"", "text/plain", extra={"Location": "/login"})
        if path == "/auth/ping":
            return self._json(200, {"ok": True})
        super().do_GET()

    def do_HEAD(self):
        self._send(405, b"", "text/plain")

    def do_POST(self):
        path = self.path.partition("?")[0]
        mine = self._host_ok() and signed_in(self._token())
        if mine and path == ASK:
            self.biggest = ASK_BYTES        # only after Face ID
        body = self._body()
        if not self._host_ok() or not self._post_ok():
            return self._error(403, "forbidden")
        if path.startswith("/auth/"):
            return self._auth(path, body)
        if not mine:
            return self._error(401, "locked")
        if path == ASK and not self._demo():
            from .agent import agent_settings
            limit = int(agent_settings()["phone_questions_per_day"])
            if not may_ask(limit):
                return self._error(429, f"You have asked {limit} questions from your phone today, which is the limit you set. Ask on your computer, or try again tomorrow.")
        self._run("POST", path, body)

    def _auth(self, path: str, body: dict):
        if path == "/auth/login-options":
            if not load().get("passkeys"):
                return self._error(409, "No phone has been added yet. Add this one with a code from your computer.")
            return self._send(200, login_options().encode())
        if path == "/auth/enrol-options":
            if not _code_ok(str(body.get("code") or "")[:40]):
                return self._error(403, "That code is not right, or it has expired. Run the phone command again for a new one.")
            return self._send(200, enrol_options().encode())
        if path in ("/auth/login", "/auth/enrol"):
            token = (login if path == "/auth/login" else enrol)(body)
            if not token:
                return self._error(403, "That did not work. Please try again.")
            self.cookie = token
            return self._json(200, {"ok": True})
        if path == "/auth/lock":
            with _lock:
                _sessions.pop(_hash(self._token()), None)
            if not body.get("closing"):     # sent while closing it may arrive after the next Face ID, and must not undo that
                self.cookie = ""
            return self._json(200, {"ok": True})
        self._error(404, "not found")


def start(port: int = PORT) -> ThreadingHTTPServer | None:
    """Listen for the phone, on this computer only. Does nothing until the phone command has been run."""
    try:
        httpd = ThreadingHTTPServer(("127.0.0.1", port), PhoneHandler)
    except OSError as exc:
        log.error("Phone access is off: port %s is in use (%s)", port, exc)
        return None
    httpd.daemon_threads = True
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


# ---------------------------------------------------------------- command line
class PhoneError(RuntimeError):
    pass


def _tailscale(*args: str, check: bool = True, capture: bool = True) -> str:
    exe = shutil.which("tailscale") or next((str(p) for p in (Path(r"C:\Program Files\Tailscale\tailscale.exe"),
                                                              Path("/Applications/Tailscale.app/Contents/MacOS/Tailscale")) if p.exists()), None)
    if not exe:
        raise PhoneError("Tailscale is not installed on this computer. Get it from https://tailscale.com/download, sign in, and run this again.")
    r = subprocess.run([exe, *args], stdout=subprocess.PIPE if capture else None, text=True, encoding="utf-8", errors="replace", timeout=300)
    if check and r.returncode:
        raise PhoneError(f"tailscale {' '.join(args[:2])} failed")
    return r.stdout or ""


def _public(serve: dict) -> bool:
    return any((serve.get("AllowFunnel") or {}).values()) or any(_public(f) for f in (serve.get("Foreground") or {}).values())


def whoami() -> tuple[str, str]:
    st = json.loads(_tailscale("status", "--json"))
    me = st.get("Self") or {}
    if st.get("BackendState") != "Running" or not me.get("DNSName"):
        raise PhoneError("Tailscale is not connected. Sign in to it and run this again.")
    user = (st.get("User") or {}).get(str(me.get("UserID"))) or {}
    if me.get("Tags") or "@" not in str(user.get("LoginName")):
        raise PhoneError("This computer is not signed in to Tailscale with your own account.")
    return me["DNSName"].rstrip(".").lower(), user["LoginName"]


def command(args: list[str]) -> int:
    if args and args[0] == "off":
        save({})
        _tailscale("serve", "--https=443", "off", check=False)
        print("Phone access is off. Every phone has to be added again.")
        return 0
    if args:
        print("Use: phone  (set up, or get a code for another phone) | phone off")
        return 1
    from .config import load_settings
    if not load_settings().phone_local:
        raise PhoneError('[phone] backend is "supabase" in config.toml. Set it to "local" or "both", or use: python -m portfolio_dashboard cloud phone')
    host, me = whoami()
    target = f"http://127.0.0.1:{PORT}"
    now = json.loads(_tailscale("serve", "status", "--json") or "{}") or {}
    if _public(now):
        raise PhoneError("Tailscale Funnel is on, which opens this computer to the internet. Turn it off first: tailscale funnel reset")
    used = {h.get("Proxy") for k, w in (now.get("Web") or {}).items() if k.endswith(":443") for h in (w.get("Handlers") or {}).values()}
    if used - {target}:
        raise PhoneError("Tailscale Serve is already used for something else on this computer")
    with _lock:
        d = load()
        if d.get("host") != host or d.get("login") != me:      # passkeys belong to one address
            d = {}
        save({**d, "host": host, "login": me})
    if not used:
        _tailscale("serve", "--bg", "--https=443", target, capture=False)
    code = new_code()
    print(f"\nOn your iPhone, with Tailscale connected as {me}:\n"
          f"  1. Open https://{host} in Safari\n"
          f"  2. Tap 'Add this phone' and enter {code[:4]}-{code[4:]} (valid for 10 minutes)\n"
          "  3. Tap Share, then Add to Home Screen\n\n"
          "The dashboard has to be running on this computer. Restart it once if it was already open.")
    return 0
