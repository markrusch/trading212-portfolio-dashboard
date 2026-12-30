"""Request checks of the local server, and the demo mode's isolation from the live account."""
import http.client
import json
import threading
from http.server import ThreadingHTTPServer

import pytest

from portfolio_dashboard import server


@pytest.fixture()
def call(monkeypatch):
    monkeypatch.setattr(server.State, "demo", True)
    monkeypatch.setattr(server, "start_refresh", lambda: True)
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    port = httpd.server_address[1]

    def request(method, path, headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        conn.request(method, path, body="{}" if method == "POST" else None, headers=headers or {})
        r = conn.getresponse()
        body = r.read()
        conn.close()
        return r.status, body

    yield request
    httpd.shutdown()
    httpd.server_close()


OK = {"X-Requested-With": "dashboard", "Content-Type": "application/json"}


def test_page_is_served(call):
    status, body = call("GET", "/")
    assert status == 200 and b"Portfolio Dashboard" in body


def test_foreign_host_header_is_refused(call):
    assert call("GET", "/", {"Host": "evil.example"})[0] == 403


def test_cross_site_post_is_refused(call):
    assert call("POST", "/api/refresh", {**OK, "Origin": "https://evil.example"})[0] == 403
    assert call("POST", "/api/refresh", {"Content-Type": "application/json"})[0] == 403


def test_same_origin_post_is_accepted(call):
    assert call("POST", "/api/refresh", OK)[0] == 202


def test_demo_hides_live_agent_data(call):
    for path, key in (("threads", "threads"), ("memory", "files"), ("reports", "reports"), ("journal", "entries")):
        assert json.loads(call("GET", f"/api/agent/{path}")[1])[key] == []
    assert json.loads(call("GET", "/api/plan")[1]) == {"plan": None, "changes": []}
    assert call("GET", "/api/agent/file?thread=x&name=y")[0] == 404
    assert call("POST", "/api/agent/send", OK)[0] == 403
    assert call("POST", "/api/changes/undo", OK)[0] == 403
