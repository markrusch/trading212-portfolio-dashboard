"""Local web server for the live dashboard (http://127.0.0.1:8050).

Serves the dashboard, the latest report as JSON, and a refresh endpoint that rebuilds the
report on demand. Only accepts connections from this computer.
"""
from __future__ import annotations

import base64
import gzip
import hashlib
import json
import logging
import mimetypes
import re
import socket
import subprocess
import sys
import threading
import time
import traceback
import webbrowser
from dataclasses import dataclass
from datetime import datetime
from functools import lru_cache
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Callable
from urllib.parse import parse_qs

from .config import DATA_DIR, OUTPUT_DIR, ROOT, is_demo, load_settings, plain_json, report_file, set_demo
from .payload import ASSETS, asset, build_payload, payload_json, render_app

log = logging.getLogger("dashboard.server")
STALE_AFTER = 2 * 3600  # rebuild on start-up if the saved report is older than this


class State:
    lock = threading.Lock()
    running = False
    step = ""
    error: str | None = None
    started: float | None = None
    finished: float | None = None
    json_bytes: bytes | None = None
    json_mtime = 0.0
    demo = False
    saxo_login = False       # a Saxo sign-in is waiting in the browser
    saxo_error: str | None = None


class Sample(State):
    """The invented account of demo mode, built next to your own."""
    lock = threading.Lock()


SAMPLE_AGE = 3 * 86400     # demo mode builds its account again when the saved one is older than this


def build_and_save(demo: bool = False, progress=None) -> dict:
    """Build the report, write report.json and the self-contained dashboard.html. Returns the report."""
    from .report import build_report
    report = build_report(load_settings(), demo=demo, progress=progress)
    payload = build_payload(report)
    suffix = "_demo" if demo else ""
    (OUTPUT_DIR / f"report{suffix}.json").write_text(payload_json(payload), encoding="utf-8")
    (OUTPUT_DIR / f"dashboard{suffix}.html").write_text(render_app(payload, live=False), encoding="utf-8")
    return report


def _refresh_worker(at: type[State] = State, demo: bool | None = None):
    """Rebuilds in a separate process, so a refresh always runs the latest code on disk."""
    demo = State.demo if demo is None else demo
    exe = Path(sys.executable)
    if exe.name.lower() == "pythonw.exe" and (exe.parent / "python.exe").exists():
        exe = exe.parent / "python.exe"  # console build so the child's output can be read (no window is shown)
    cmd = [str(exe), "-m", "portfolio_dashboard", "--no-email", "--progress"] + (["--demo"] if demo else [])
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    try:
        proc = subprocess.Popen(cmd, cwd=str(ROOT), stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                                encoding="utf-8", errors="replace", creationflags=flags)
        tail: list[str] = []
        for line in proc.stdout:
            line = line.rstrip()
            if line.startswith("PROGRESS:"):
                at.step = line[9:]
            elif line:
                tail = (tail + [line])[-20:]
        proc.wait()
        if proc.returncode != 0:
            msg = next((l.split("Run failed:", 1)[1].strip() for l in reversed(tail) if "Run failed:" in l), None)
            at.error = msg or (tail[-1] if tail else f"exit code {proc.returncode}")
            log.error("Refresh failed:\n%s", "\n".join(tail))
        else:
            at.error = None
            if not demo:
                from . import cloud
                threading.Thread(target=cloud.publish_quietly, daemon=True).start()
    except Exception as exc:  # report the failure to the page
        log.error("Refresh failed: %s\n%s", exc, traceback.format_exc())
        at.error = str(exc)
    finally:
        at.running, at.step, at.finished = False, "", time.time()


def _refresh_bank() -> None:
    """Bank accounts are read apart from the report and never become part of it. At most every six hours."""
    from . import bank
    try:
        bank.refresh()
    except Exception as exc:
        log.warning("Bank accounts not read: %s", exc)
    if not State.running:       # a refresh uploads the copy itself when it is done
        from . import cloud
        cloud.publish_quietly()


def start_refresh() -> bool:
    with State.lock:
        if State.running:
            return False
        State.running, State.error, State.started, State.step = True, None, time.time(), "Starting"
    threading.Thread(target=_refresh_worker, daemon=True).start()
    if not State.demo:
        threading.Thread(target=_refresh_bank, daemon=True).start()
    return True


def start_sample() -> bool:
    with Sample.lock:
        if Sample.running:
            return False
        Sample.running, Sample.error, Sample.started, Sample.step = True, None, time.time(), "Starting"
    threading.Thread(target=_refresh_worker, args=(Sample, True), daemon=True).start()
    return True


def start_saxo_login() -> bool:
    """Open Saxo's sign-in page in this computer's browser, then rebuild the report."""
    from . import saxo as SX
    st = load_settings()
    if State.demo or not st.saxo_on:
        return False
    with State.lock:
        if State.saxo_login:
            return True
        State.saxo_login, State.saxo_error = True, None

    def work():
        try:
            SX.login(SX.TokenStore(DATA_DIR / "live", st.saxo_env, st.saxo_key, st.saxo_secret), st.saxo_redirect)
            start_refresh()
        except Exception as exc:
            log.error("Saxo sign-in failed: %s", exc)
            State.saxo_error = str(exc)
        finally:
            State.saxo_login = False
    threading.Thread(target=work, daemon=True).start()
    return True


def _keep_saxo_signed_in(every: int = 480) -> None:
    """Saxo tokens lapse within the hour, so renew them for as long as the dashboard runs."""
    from . import saxo as SX
    while True:
        try:
            st = load_settings()
            if st.saxo_on:
                store = SX.TokenStore(DATA_DIR / "live", st.saxo_env, st.saxo_key, st.saxo_secret)
                if store.signed_in():
                    store.access_token(min_left=every + 120, redirect_url=st.saxo_redirect)
        except Exception as exc:
            log.warning("Saxo sign-in not renewed: %s", exc)
        time.sleep(every)


def _report_path():
    return report_file()


def _load_json() -> bytes | None:
    p = _report_path()
    if not p.exists():
        return None
    m = p.stat().st_mtime
    if State.json_bytes is None or m != State.json_mtime:
        State.json_bytes, State.json_mtime = p.read_bytes(), m
    return State.json_bytes


# ---------------------------------------------------------------- what can be asked of the server
class Refused(Exception):
    """An answer other than success. The message is shown to the user."""

    def __init__(self, code: int, message: str):
        super().__init__(message)
        self.code, self.message = code, message


@dataclass(frozen=True)
class Route:
    run: Callable[[dict], object]      # gets the query (GET) or the JSON body (POST); returns an object, (code, object) or File
    phone: bool                        # may the iPhone app use it?


@dataclass(frozen=True)
class File:
    path: Path


ROUTES: dict[tuple[str, str], Route] = {}


def route(method: str, *paths: str, phone: bool):
    """Every address the server answers is declared with this, and says whether the phone may use it."""
    def add(fn):
        for path in paths:
            ROUTES[method, path] = Route(fn, phone)
        return fn
    return add


# ---------------------------------------------------------------- demo mode: what to show someone else
# A browser in demo mode carries a cookie, and gets answers from this table only. Everything else is refused, so no balance,
# conversation or plan of yours leaves the server while it is on. The page cannot remove the cookie by itself.
def _sample_file() -> Path:
    return OUTPUT_DIR / "report_demo.json"


def _sample_status(d):
    return {"running": Sample.running, "step": Sample.step, "error": Sample.error, "finished": Sample.finished,
            "has_report": _sample_file().exists(), "saxo_login": False, "saxo_error": None}


def _sample_bank(d):
    from . import money
    return {**money.page(load_settings(), demo=True), "agent": False}


SAMPLE_ROUTES: dict[tuple[str, str], Callable[[dict], object]] = {
    ("GET", "/api/status"): _sample_status,
    ("GET", "/api/bank"): _sample_bank,
    ("GET", "/api/plan"): lambda d: {"plan": None, "changes": []},
    ("POST", "/api/refresh"): lambda d: (202, {"started": start_sample(), "running": True}),
}


def _text(d: dict, key: str, limit: int = 200) -> str:
    return str(d.get(key) or "")[:limit]


@route("GET", "/api/status", phone=True)
def _status(q):
    return {"running": State.running, "step": State.step, "error": State.error, "finished": State.finished,
            "has_report": _report_path().exists(), "saxo_login": State.saxo_login, "saxo_error": State.saxo_error}


@route("GET", "/api/bank", phone=True)
def _bank(q):
    from . import money
    return money.page(load_settings())


@route("POST", "/api/amounts/save", phone=True)
def _amount_save(d):
    from . import money
    try:
        money.save_amount(d)
    except money.AmountError as exc:
        raise Refused(400, str(exc)) from exc
    return money.page(load_settings())


@route("POST", "/api/amounts/delete", phone=True)
def _amount_delete(d):
    from . import money
    money.delete_amount(_text(d, "id", 40))
    return money.page(load_settings())


@route("GET", "/api/plan", phone=True)
def _plan(q):
    from . import plan_tools as PT
    return {"plan": PT.load_plan(), "changes": PT.list_changes(30)}


@route("POST", "/api/refresh", phone=True)
def _refresh(d):
    return 202, {"started": start_refresh(), "running": True}


@route("POST", "/api/changes/undo", phone=True)
def _undo(d):
    from . import plan_tools as PT
    try:
        res = PT.undo_change(_text(d, "id"))
    except Exception as exc:
        raise Refused(400, f"{type(exc).__name__}: {exc}") from exc
    if res.get("refresh"):
        start_refresh()
    return (400 if "error" in res else 200), res


@route("POST", "/api/saxo/login", phone=False)     # opens a browser on this computer
def _saxo_login(d):
    if not start_saxo_login():
        raise Refused(400, "Saxo is not set up. Add its keys to .env and set [saxo] environment to live.")
    return 202, {"started": True}


@route("GET", "/api/agent/status", phone=True)
def _agent_status(q):
    from . import agent as AG
    return _agent_config(AG, AG.agent_settings())


def _agent_config(AG, cfg: dict) -> dict:
    return {"configured": AG.api_key_present(), **{k: cfg[k] for k in ("model", "effort", "max_cost_per_turn_usd", "web_search", "bank_data")},
            "models": [{k: m[k] for k in ("id", "name", "note")} for m in AG.MODELS], "efforts": AG.EFFORTS, "cost_limits": AG.COST_LIMITS}


@route("POST", "/api/agent/settings", phone=True)     # model, effort and cost limit, each from a fixed list
def _agent_choose(d):
    from . import agent as AG
    return _agent_config(AG, AG.choose(d))


@route("GET", "/api/agent/threads", phone=True)
def _agent_threads(q):
    from . import agent as AG
    return {"threads": AG.list_threads()}


@route("GET", "/api/agent/thread", phone=True)
def _agent_thread(q):
    from . import agent as AG
    t = AG._threads.get(_text(q, "id")) or AG.Thread.load(_text(q, "id"))
    if not t:
        raise Refused(404, "not found")
    return {"id": t.id, "title": t.title, "mode": t.mode, "display": t.display, "usage": t.usage, "running": t.running, "seq": len(t.events), "last": t.last, "run": t.run}


@route("GET", "/api/agent/events", phone=True)
def _agent_events(q):
    from . import agent as AG
    t = AG._threads.get(_text(q, "thread"))
    if not t:
        return {"events": [], "running": False, "next": 0, "run": ""}
    since = _text(q, "since", 9)
    since = int(since) if since.isdecimal() else 0
    ev = t.events[since:since + 2000]
    return {"events": ev, "next": since + len(ev), "running": t.running, "usage": t.usage, "run": t.run}


@route("GET", "/api/agent/memory", phone=True)
def _agent_memory(q):
    from . import agent as AG
    return {"files": AG.list_memory()}


@route("GET", "/api/agent/file", phone=True)
def _agent_file(q):
    from . import agent as AG
    p = AG.file_path(_text(q, "thread"), _text(q, "name", 300))
    if not p:
        raise Refused(404, "not found")
    return File(p)


@route("GET", "/api/agent/reports", phone=True)
def _agent_reports(q):
    from . import equity_tools as ET
    return {"reports": ET.list_reports()}


@route("GET", "/api/agent/pipeline", phone=True)
def _agent_pipeline(q):
    from . import desk as DK, pipeline as PL
    return {"ideas": PL.list_ideas(), **DK.desk()}


@route("GET", "/api/agent/journal", phone=True)
def _agent_journal(q):
    from . import research_tools as RT
    return {"entries": RT.read_journal(100)}


@route("POST", "/api/agent/send", phone=True)
def _agent_send(d):
    from . import agent as AG
    text, resume = _text(d, "message", 20000).strip(), d.get("resume") is True
    if not text and not resume:
        raise Refused(400, "empty message")
    if not AG.api_key_present():
        raise Refused(400, "ANTHROPIC_API_KEY is not set in .env")
    try:
        t = AG.start_turn(d.get("thread_id"), text, d.get("snapshot"), _text(d, "mode"), resume=resume)
    except RuntimeError as exc:
        raise Refused(409, str(exc)) from exc
    return 202, {"thread_id": t.id, "run": t.run}


@route("POST", "/api/agent/steer", phone=True)
def _agent_steer(d):
    from . import agent as AG
    text = _text(d, "message", 4000).strip()
    return {"accepted": bool(text) and AG.steer_turn(_text(d, "thread_id"), text)}


@route("POST", "/api/agent/stop", phone=True)
def _agent_stop(d):
    from . import agent as AG
    return {"stopped": AG.stop_turn(_text(d, "thread_id"))}


def _desk(action: str):
    def run(d):
        from . import desk as DK
        res = DK.edit(action, d)
        return (400 if "error" in res else 200), res
    return run


for _action in ("add", "develop", "skip", "restore", "first", "note", "remove"):
    route("POST", f"/api/agent/desk/{_action}", phone=True)(_desk(_action))


@route("POST", "/api/agent/pipeline/dismiss", phone=True)
def _dismiss(d):
    from . import pipeline as PL
    return {"dismissed": PL.dismiss(_text(d, "id"))}


# What is gone for good can only be deleted on the computer.
@route("POST", "/api/agent/thread/delete", phone=False)
def _delete_thread(d):
    from . import agent as AG
    return {"deleted": AG.delete_thread(_text(d, "thread_id"))}


@route("POST", "/api/agent/report/delete", phone=False)
def _delete_report(d):
    from . import equity_tools as ET
    return {"deleted": ET.delete_report(_text(d, "id"))}


@route("POST", "/api/agent/memory/delete", phone=False)
def _delete_memory(d):
    from . import agent as AG
    return {"deleted": AG.delete_memory(_text(d, "path", 500))}


# ---------------------------------------------------------------- answering
# Only the page's own scripts run, and they can only talk to this server. So text written by others (a bank payment, a news
# item, an answer of the agent) could not run as code or send your figures anywhere, even if it slipped through the escaping.
POLICY = ("default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: blob:; connect-src 'self'; "
          "worker-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")


def page(phone: bool = False, demo: bool = False) -> tuple[bytes, str]:
    html = render_app(None, live=True, phone=phone, demo=demo)
    return html.encode("utf-8"), page_policy(html)


def page_policy(html: str, policy: str = POLICY) -> str:
    """The policy for a page, with the fingerprints of its inline scripts."""
    ok = " ".join(f"'sha256-{base64.b64encode(hashlib.sha256(s.encode()).digest()).decode()}'" for s in re.findall(r"<script>(.*?)</script>", html, flags=re.S))
    return policy.replace("script-src 'self'", f"script-src 'self' {ok}")


@lru_cache(maxsize=12)
def _squeeze(body: bytes) -> bytes:
    return gzip.compress(body, 6, mtime=0)


class Handler(BaseHTTPRequestHandler):
    server_version = "Dashboard"
    sys_version = ""
    timeout = 60
    phone = False
    compress = False           # on this computer, packing costs more time than it saves
    biggest = 4_000_000        # bytes accepted in a request
    policy = POLICY
    demo_cookie, cookie_rules = "pd_demo", "Path=/; HttpOnly; SameSite=Strict"

    def log_message(self, fmt, *args):
        log.debug("%s %s", self.address_string(), fmt % args)

    def end_headers(self):
        self.send_header("Content-Security-Policy", self.policy)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
        super().end_headers()

    def _host_ok(self) -> bool:
        host = (self.headers.get("Host") or "").split(":")[0]
        return host in ("127.0.0.1", "localhost")

    def _send(self, code: int, body: bytes, ctype: str = "application/json", cache: str = "no-store", extra: dict | None = None):
        text = ctype.startswith(("text/", "application/json"))
        self.send_response(code)
        self.send_header("Content-Type", ctype + ("; charset=utf-8" if text else ""))
        if self.compress and text and len(body) > 1400 and "gzip" in (self.headers.get("Accept-Encoding") or ""):
            body = _squeeze(body)
            self.send_header("Content-Encoding", "gzip")
            self.send_header("Vary", "Accept-Encoding")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache)
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def _json(self, code: int, obj):
        self._send(code, plain_json(obj).encode())

    def _error(self, code: int, message: str):
        self._json(code, {"error": message})

    def _post_ok(self) -> bool:
        """Block cross-site requests: a web page in the browser could otherwise POST to localhost and start paid agent
        runs. Requires a same-origin Origin (when sent), JSON content and a custom header (forces a CORS preflight,
        which this server never approves)."""
        origin = self.headers.get("Origin")
        port = self.server.server_address[1]
        if origin and origin not in (f"http://127.0.0.1:{port}", f"http://localhost:{port}"):
            return False
        return (self.headers.get("X-Requested-With") == "dashboard"
                and (self.headers.get("Content-Type") or "").startswith("application/json"))

    def _body(self) -> dict:
        """The JSON sent along. Always read before answering: closing with unread data makes Windows reset the connection."""
        size = self.headers.get("Content-Length") or "0"
        n = int(size) if size.isdecimal() else 0
        if n <= 0 or n > self.biggest:
            return {}
        try:
            d = json.loads(self.rfile.read(n).decode("utf-8"))
            return d if isinstance(d, dict) else {}
        except ValueError:
            return {}

    def _cookie(self, name: str) -> str:
        for part in (self.headers.get("Cookie") or "").split(";"):
            k, _, v = part.strip().partition("=")
            if k == name:
                return v
        return ""

    def _demo(self) -> bool:
        return not is_demo() and bool(self._cookie(self.demo_cookie))

    def _switch_demo(self, on: bool):
        """Demo mode for this browser. The page opens again afterwards."""
        if on and (not _sample_file().exists() or time.time() - _sample_file().stat().st_mtime > SAMPLE_AGE):
            start_sample()
        value = f"{self.demo_cookie}={'on' if on else ''}; {self.cookie_rules}; Max-Age={31536000 if on else 0}"
        self._send(200, json.dumps({"demo": on}).encode(), extra={"Set-Cookie": value})

    def _run(self, method: str, path: str, given: dict):
        """Answer one of ROUTES. Errors all look the same, {"error": ...}, and details of a fault stay in the log."""
        if (method, path) == ("POST", "/api/demo") and not is_demo():
            return self._switch_demo(given.get("on") is True)
        r = ROUTES.get((method, path))
        if self._demo():
            run = SAMPLE_ROUTES.get((method, path))
            r = Route(run, True) if run else None
        if not r or (self.phone and not r.phone):
            return self._error(404, "not found")
        try:
            out = r.run(given)
            if isinstance(out, File):
                ctype = mimetypes.guess_type(out.path.name)[0] or "application/octet-stream"
                name = re.sub(r'[^\w .()-]', "_", out.path.name, flags=re.ASCII)
                self.policy = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:"     # made by the agent: shown, never run
                return self._send(200, out.path.read_bytes(), ctype, extra={"Content-Disposition": f'inline; filename="{name}"'})
            code, obj = out if isinstance(out, tuple) else (200, out)
        except Refused as exc:
            code, obj = exc.code, {"error": exc.message}
        except Exception:
            log.error("%s %s failed\n%s", method, path, traceback.format_exc())
            code, obj = 500, {"error": "Something went wrong. The details are in logs/run.log on your computer."}
        self._json(code, obj)

    def do_GET(self):
        if not self._host_ok():
            return self._error(403, "forbidden")
        path, _, query = self.path.partition("?")
        if path in ("/", "/index.html"):
            body, self.policy = page(self.phone, self._demo())
            return self._send(200, body, "text/html")
        if path.startswith("/assets/"):  # code and fonts only; account data is never cached by the browser
            name = path[len("/assets/"):]
            hit = asset(name)
            if not hit:
                return self._error(404, "not found")
            current = query == "v=" + hit[1]  # the address holds the content hash, so it can be kept for good
            return self._send(200, hit[0], ASSETS[name], "public, max-age=31536000, immutable" if current else "no-cache")
        if path == "/api/report":
            data = (_sample_file().read_bytes() if _sample_file().exists() else None) if self._demo() else _load_json()
            return self._send(200, data) if data else self._send(204, b"")
        if path == "/favicon.ico":
            return self._send(204, b"")
        self._run("GET", path, {k: v[0] for k, v in parse_qs(query).items()})

    def do_POST(self):
        body = self._body()
        if not self._host_ok() or not self._post_ok():
            return self._error(403, "cross-site request refused")
        self._run("POST", self.path.partition("?")[0], body)


def _port_in_use(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(0.5)
        return s.connect_ex(("127.0.0.1", port)) == 0


def _warm_up() -> None:
    """Load the Anthropic SDK in the background: it takes seconds, which the first question would otherwise wait for."""
    try:
        from . import agent as AG
        if AG.api_key_present():
            AG.memory_tool()
    except Exception:
        log.debug("agent warm-up failed", exc_info=True)


def serve(port: int = 8050, open_browser: bool = True, demo: bool = False) -> None:
    url = f"http://127.0.0.1:{port}/"
    if _port_in_use(port):  # already running: just open it
        log.info("Dashboard server already running at %s", url)
        if open_browser:
            webbrowser.open(url)
        return
    State.demo = demo
    set_demo(demo)
    p = _report_path()
    if not p.exists() or time.time() - p.stat().st_mtime > STALE_AFTER:
        start_refresh()
    threading.Thread(target=_warm_up, daemon=True).start()
    if not demo:
        threading.Thread(target=_keep_saxo_signed_in, daemon=True).start()
        threading.Thread(target=_refresh_bank, daemon=True).start()
        from . import phone
        if phone.load().get("host") and load_settings().phone_local:
            phone.start()
    httpd = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    log.info("Dashboard running at %s (started %s)", url, datetime.now().strftime("%H:%M"))
    if open_browser:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    try:
        httpd.serve_forever()
    finally:
        httpd.server_close()
