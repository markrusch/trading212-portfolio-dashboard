"""Local web server for the live dashboard (http://127.0.0.1:8050).

Serves the dashboard, the latest report as JSON, and a refresh endpoint that rebuilds the
report on demand. Only accepts connections from this computer.
"""
from __future__ import annotations

import json
import logging
import socket
import subprocess
import sys
import threading
import time
import traceback
import webbrowser
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from .config import DATA_DIR, OUTPUT_DIR, ROOT, load_settings, report_file, set_demo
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


def build_and_save(demo: bool = False, progress=None) -> dict:
    """Build the report, write report.json and the self-contained dashboard.html. Returns the report."""
    from .report import build_report
    report = build_report(load_settings(), demo=demo, progress=progress)
    payload = build_payload(report)
    suffix = "_demo" if demo else ""
    (OUTPUT_DIR / f"report{suffix}.json").write_text(payload_json(payload), encoding="utf-8")
    (OUTPUT_DIR / f"dashboard{suffix}.html").write_text(render_app(payload, live=False), encoding="utf-8")
    return report


def _refresh_worker():
    """Rebuilds in a separate process, so a refresh always runs the latest code on disk."""
    exe = Path(sys.executable)
    if exe.name.lower() == "pythonw.exe" and (exe.parent / "python.exe").exists():
        exe = exe.parent / "python.exe"  # console build so the child's output can be read (no window is shown)
    cmd = [str(exe), "-m", "portfolio_dashboard", "--no-email", "--progress"] + (["--demo"] if State.demo else [])
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    try:
        proc = subprocess.Popen(cmd, cwd=str(ROOT), stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                                encoding="utf-8", errors="replace", creationflags=flags)
        tail: list[str] = []
        for line in proc.stdout:
            line = line.rstrip()
            if line.startswith("PROGRESS:"):
                State.step = line[9:]
            elif line:
                tail = (tail + [line])[-20:]
        proc.wait()
        if proc.returncode != 0:
            msg = next((l.split("Run failed:", 1)[1].strip() for l in reversed(tail) if "Run failed:" in l), None)
            State.error = msg or (tail[-1] if tail else f"exit code {proc.returncode}")
            log.error("Refresh failed:\n%s", "\n".join(tail))
        else:
            State.error = None
    except Exception as exc:  # report the failure to the page
        log.error("Refresh failed: %s\n%s", exc, traceback.format_exc())
        State.error = str(exc)
    finally:
        State.running, State.step, State.finished = False, "", time.time()


def _refresh_bank() -> None:
    """Bank accounts are read apart from the report and never become part of it. At most every six hours."""
    from . import bank
    try:
        bank.refresh()
    except Exception as exc:
        log.warning("Bank accounts not read: %s", exc)


def start_refresh() -> bool:
    with State.lock:
        if State.running:
            return False
        State.running, State.error, State.started, State.step = True, None, time.time(), "Starting"
    threading.Thread(target=_refresh_worker, daemon=True).start()
    if not State.demo:
        threading.Thread(target=_refresh_bank, daemon=True).start()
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


class Handler(BaseHTTPRequestHandler):
    server_version = "PortfolioDashboard/1.0"

    def log_message(self, fmt, *args):
        log.debug("%s %s", self.address_string(), fmt % args)

    def _host_ok(self) -> bool:
        host = (self.headers.get("Host") or "").split(":")[0]
        return host in ("127.0.0.1", "localhost")

    def _send(self, code: int, body: bytes, ctype: str = "application/json", cache: str = "no-store"):
        self.send_response(code)
        self.send_header("Content-Type", ctype + ("; charset=utf-8" if ctype.startswith(("text/", "application/json")) else ""))
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache)
        self.end_headers()
        self.wfile.write(body)

    def _json(self, code: int, obj):
        self._send(code, json.dumps(obj, default=str).encode())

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
        n = int(self.headers.get("Content-Length") or 0)
        if n <= 0 or n > 4_000_000:
            return {}
        try:
            d = json.loads(self.rfile.read(n).decode("utf-8"))
            return d if isinstance(d, dict) else {}
        except Exception:
            return {}

    def do_GET(self):
        if not self._host_ok():
            return self._send(403, b"forbidden", "text/plain")
        path = self.path.split("?")[0]
        if path in ("/", "/index.html"):
            return self._send(200, render_app(None, live=True).encode("utf-8"), "text/html")
        if path.startswith("/assets/"):  # code and fonts only; account data is never cached by the browser
            name = path[len("/assets/"):]
            hit = asset(name)
            if not hit:
                return self._send(404, b"not found", "text/plain")
            current = self.path.endswith("?v=" + hit[1])  # the address holds the content hash, so it can be kept for good
            return self._send(200, hit[0], ASSETS[name], "public, max-age=31536000, immutable" if current else "no-cache")
        if path == "/api/report":
            data = _load_json()
            return self._send(200, data) if data else self._send(204, b"")
        if path == "/api/bank":
            from . import bank
            return self._json(200, bank.view(load_settings()))
        if path == "/api/status":
            return self._json(200, {"running": State.running, "step": State.step, "error": State.error,
                                    "finished": State.finished, "has_report": _report_path().exists(),
                                    "saxo_login": State.saxo_login, "saxo_error": State.saxo_error})
        if path == "/api/plan":
            from . import plan_tools as PT
            return self._json(200, {"plan": PT.load_plan(), "changes": PT.list_changes(30)})
        if path.startswith("/api/agent/"):
            return self._agent_get(path)
        if path == "/favicon.ico":
            return self._send(204, b"")
        self._send(404, b"not found", "text/plain")

    def _agent_get(self, path: str):
        from urllib.parse import parse_qs, urlparse
        from . import agent as AG
        q = {k: v[0] for k, v in parse_qs(urlparse(self.path).query).items()}
        if path == "/api/agent/status":
            cfg = AG.agent_settings()
            return self._json(200, {"configured": AG.api_key_present(), "model": cfg["model"], "effort": cfg["effort"],
                                    "max_cost_per_turn_usd": cfg["max_cost_per_turn_usd"], "web_search": cfg["web_search"]})
        if path == "/api/agent/threads":
            return self._json(200, {"threads": AG.list_threads()})
        if path == "/api/agent/thread":
            t = AG.Thread.load(q.get("id", "")) if q.get("id") not in AG._threads else AG._threads[q["id"]]
            if not t:
                return self._json(404, {"error": "not found"})
            return self._json(200, {"id": t.id, "title": t.title, "display": t.display, "usage": t.usage, "running": t.running,
                                    "seq": len(t.events), "last": t.last})
        if path == "/api/agent/events":
            t = AG._threads.get(q.get("thread", ""))
            if not t:
                return self._json(200, {"events": [], "running": False, "next": 0})
            since = int(q.get("since") or 0)
            ev = t.events[since:since + 2000]
            return self._json(200, {"events": ev, "next": since + len(ev), "running": t.running, "usage": t.usage})
        if path == "/api/agent/memory":
            return self._json(200, {"files": AG.list_memory()})
        if path == "/api/agent/file":
            p = AG.file_path(q.get("thread", ""), q.get("name", ""))
            if not p:
                return self._send(404, b"not found", "text/plain")
            import mimetypes
            ctype = mimetypes.guess_type(p.name)[0] or "application/octet-stream"
            body = p.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Content-Disposition", f'inline; filename="{p.name}"')
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Content-Security-Policy", "sandbox")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)
            return
        if path == "/api/agent/reports":
            from . import equity_tools as ET
            return self._json(200, {"reports": ET.list_reports()})
        if path == "/api/agent/pipeline":
            from . import desk as DK, pipeline as PL
            return self._json(200, {"ideas": PL.list_ideas(), **DK.desk()})
        if path == "/api/agent/journal":
            from . import research_tools as RT
            return self._json(200, {"entries": RT.read_journal(100)})
        return self._send(404, b"not found", "text/plain")

    def do_POST(self):
        body = self._body()  # always read it: closing with unread data makes Windows reset the connection
        if not self._host_ok():
            return self._send(403, b"forbidden", "text/plain")
        path = self.path.split("?")[0]
        if not self._post_ok():
            return self._send(403, b"cross-site request refused", "text/plain")
        if path.startswith("/api/agent/"):
            from . import agent as AG
            if path == "/api/agent/send":
                text = str(body.get("message") or "").strip()
                if not text:
                    return self._json(400, {"error": "empty message"})
                if not AG.api_key_present():
                    return self._json(400, {"error": "ANTHROPIC_API_KEY is not set in .env"})
                try:
                    t = AG.start_turn(body.get("thread_id"), text[:20000], body.get("snapshot"), str(body.get("mode") or ""))
                except RuntimeError as exc:
                    return self._json(409, {"error": str(exc)})
                return self._json(202, {"thread_id": t.id})
            if path == "/api/agent/steer":
                text = str(body.get("message") or "").strip()[:4000]
                return self._json(200, {"accepted": bool(text) and AG.steer_turn(str(body.get("thread_id") or ""), text)})
            if path == "/api/agent/stop":
                return self._json(200, {"stopped": AG.stop_turn(str(body.get("thread_id") or ""))})
            if path == "/api/agent/thread/delete":
                return self._json(200, {"deleted": AG.delete_thread(str(body.get("thread_id") or ""))})
            if path == "/api/agent/report/delete":
                from . import equity_tools as ET
                return self._json(200, {"deleted": ET.delete_report(str(body.get("id") or ""))})
            if path.startswith("/api/agent/desk/"):
                from . import desk as DK
                res = DK.edit(path.rsplit("/", 1)[1], body)
                return self._json(400 if "error" in res else 200, res)
            if path == "/api/agent/pipeline/dismiss":
                from . import pipeline as PL
                return self._json(200, {"dismissed": PL.dismiss(str(body.get("id") or ""))})
            if path == "/api/agent/memory/delete":
                return self._json(200, {"deleted": AG.delete_memory(str(body.get("path") or ""))})
            return self._send(404, b"not found", "text/plain")
        if path == "/api/changes/undo":
            from . import plan_tools as PT
            try:
                res = PT.undo_change(str(body.get("id") or ""))
            except Exception as exc:
                res = {"error": f"{type(exc).__name__}: {exc}"}
            if res.get("refresh"):
                start_refresh()
            return self._json(400 if "error" in res else 200, res)
        if path == "/api/saxo/login":
            ok = start_saxo_login()
            return self._json(202 if ok else 400, {"started": ok} if ok else {"error": "Saxo is not set up. Add its keys to .env and set [saxo] environment to live."})
        if path == "/api/refresh":
            started = start_refresh()
            return self._json(202, {"started": started, "running": True})
        self._send(404, b"not found", "text/plain")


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
        if phone.load().get("host"):
            phone.start()
    httpd = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    log.info("Dashboard running at %s (started %s)", url, datetime.now().strftime("%H:%M"))
    if open_browser:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    try:
        httpd.serve_forever()
    finally:
        httpd.server_close()
