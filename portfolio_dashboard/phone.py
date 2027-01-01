"""The dashboard on your iPhone: view only, over your own private network, locked with Face ID.

Three separate things have to be right before any figure is sent:
  1. The request comes through Tailscale, from your own login. Nothing is open to the internet: this server listens on this
     computer only, and Tailscale Serve passes on requests from devices you signed in yourself.
  2. The phone unlocks a passkey with Face ID. A passkey can only be added with a code shown on this computer.
  3. The page asked for is on the short list below. The research agent, settings and sign-ins are not on it.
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
from .payload import WEB, asset, render_app
from .server import Handler

log = logging.getLogger("dashboard.phone")
PORT = 8051
IDLE, LONGEST = 300, 12 * 3600      # lock after five minutes without the page on screen, and twice a day regardless
CODE_LIFE, CODE_TRIES = 600, 5
ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"
COOKIE = "__Host-pd"
OPEN = {"/login": ("login.html", "text/html"), "/login.js": ("login.js", "text/javascript"), "/icon-180.png": ("icon-180.png", "image/png"),
        "/icon-512.png": ("icon-512.png", "image/png"), "/manifest.webmanifest": ("manifest.webmanifest", "application/manifest+json")}
READ = {"/", "/index.html", "/api/report", "/api/bank", "/api/status", "/api/plan"}
_lock = threading.RLock()
_sessions: dict[str, dict] = {}
_challenges: dict[str, tuple[float, bytes]] = {}


# ---------------------------------------------------------------- settings on disk
def load() -> dict:
    try:
        d = json.loads((private_dir() / "phone.json").read_text(encoding="utf-8"))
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
        _sessions[_hash(token)] = {"passkey": passkey, "start": now, "seen": now}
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


# ---------------------------------------------------------------- web server
_page: tuple[str, bytes, str] | None = None


def page() -> tuple[bytes, str]:
    """The dashboard page and a policy that lets only its own scripts run and talk only to this server, so text from a bank
    payment or a news item could not run as code or send anything out."""
    html = render_app(None, live=True, phone=True)
    inline = re.findall(r"<script>(.*?)</script>", html, flags=re.S)
    ok = " ".join(f"'sha256-{base64.b64encode(hashlib.sha256(s.encode()).digest()).decode()}'" for s in inline)
    return html.encode(), POLICY.replace("script-src 'self'", f"script-src 'self' {ok}")


POLICY = ("default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: blob:; connect-src 'self'; "
          "worker-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")


class PhoneHandler(Handler):
    server_version = "Dashboard"
    sys_version = ""
    timeout = 30
    policy = POLICY
    cookie: str | None = None

    def end_headers(self):
        self.send_header("Content-Security-Policy", self.policy)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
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
        for part in (self.headers.get("Cookie") or "").split(";"):
            k, _, v = part.strip().partition("=")
            if k == COOKIE:
                return v
        return ""

    def _body(self) -> dict:
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            n = 0
        if n > 64_000:
            self.close_connection = True
            return {}
        return super()._body()

    def do_GET(self):
        if not self._host_ok():
            return self._send(403, b"forbidden", "text/plain")
        path = self.path.split("?")[0]
        if path in OPEN:
            name, kind = OPEN[path]
            return self._send(200, (WEB / name).read_bytes(), kind)
        if not signed_in(self._token()):
            if path in ("/", "/index.html"):
                self.send_response(302)
                self.send_header("Location", "/login")
                self.send_header("Content-Length", "0")
                self.send_header("Cache-Control", "no-store")
                return self.end_headers()
            return self._json(401, {"error": "locked"})
        if path == "/auth/ping":
            return self._json(200, {"ok": True})
        if path in ("/", "/index.html"):
            body, self.policy = page()
            return self._send(200, body, "text/html")
        if path in READ or path.startswith("/assets/"):
            return super().do_GET()
        self._send(404, b"not found", "text/plain")

    def do_HEAD(self):
        self._send(405, b"", "text/plain")

    def do_POST(self):
        path = self.path.split("?")[0]
        if path == "/api/refresh" and self._host_ok() and signed_in(self._token()):
            return super().do_POST()
        body = self._body()
        if not self._host_ok() or not self._post_ok():
            return self._send(403, b"forbidden", "text/plain")
        if path == "/auth/login-options":
            if not load().get("passkeys"):
                return self._json(409, {"error": "No phone has been added yet. Add this one with a code from your computer."})
            return self._send(200, login_options().encode())
        if path == "/auth/enrol-options":
            if not _code_ok(str(body.get("code") or "")[:40]):
                return self._json(403, {"error": "That code is not right, or it has expired. Run the phone command again for a new one."})
            return self._send(200, enrol_options().encode())
        if path in ("/auth/login", "/auth/enrol"):
            token = (login if path == "/auth/login" else enrol)(body)
            if not token:
                return self._json(403, {"error": "That did not work. Please try again."})
            self.cookie = token
            return self._json(200, {"ok": True})
        if path == "/auth/lock":
            with _lock:
                _sessions.pop(_hash(self._token()), None)
            self.cookie = ""
            return self._json(200, {"ok": True})
        self._send(404 if signed_in(self._token()) else 401, b"", "text/plain")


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
