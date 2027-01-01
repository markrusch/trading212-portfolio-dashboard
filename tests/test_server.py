"""Request checks of the local server, and the demo mode's isolation from the live account."""
import http.client
import json
import re
import threading
from http.server import ThreadingHTTPServer

import pytest

from portfolio_dashboard import config, server


@pytest.fixture()
def call(monkeypatch, tmp_path):
    for name in ("DATA_DIR", "CACHE_DIR", "OUTPUT_DIR", "LOG_DIR"):
        (tmp_path / name).mkdir()
        monkeypatch.setattr(config, name, tmp_path / name)
    monkeypatch.setattr(config, "CONFIG_FILE", tmp_path / "config.toml")
    monkeypatch.setattr(config, "_demo", True)
    monkeypatch.setattr(server, "start_refresh", lambda: True)
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    port = httpd.server_address[1]

    def request(method, path, headers=None, body="{}"):
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        conn.request(method, path, body=body if method == "POST" else None, headers=headers or {})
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
    assert status == 200 and b"Rusch-Fund" in body


def test_live_page_needs_no_outside_server(call):
    body = call("GET", "/")[1].decode()
    linked = re.findall(r'(?:src|href)="([^"#]+)"', body) + re.findall(r"url\(([^)]+)\)", body)
    assert linked and all(u.startswith(("/assets/", "data:")) for u in linked)
    for name in ("app.js", "app.css", "plotly.min.js", "archivo.woff2"):
        status, data = call("GET", re.search(rf"/assets/{re.escape(name)}\?v=\w+", body).group())
        assert status == 200 and len(data) > 1000


@pytest.mark.parametrize("path", ["/assets/../server.py", "/assets/..%2f..%2f.env", "/assets/README.md", "/assets/"])
def test_only_listed_assets_are_served(call, path):
    assert call("GET", path)[0] == 404


def test_snapshot_is_one_file():
    from portfolio_dashboard.payload import render_app
    html = render_app(None, live=False)
    assert "/assets/app" not in html and "data:font/woff2;base64," in html and "<!--__" not in html


def test_foreign_host_header_is_refused(call):
    assert call("GET", "/", {"Host": "evil.example"})[0] == 403


def test_cross_site_post_is_refused(call):
    assert call("POST", "/api/refresh", {**OK, "Origin": "https://evil.example"})[0] == 403
    assert call("POST", "/api/refresh", {"Content-Type": "application/json"})[0] == 403


def test_every_answer_carries_the_browser_protections(monkeypatch, tmp_path):
    """Headers on a page, data and an error alike; and a fault tells the page nothing about the inside."""
    import urllib.error
    import urllib.request
    monkeypatch.setitem(server.ROUTES, ("GET", "/api/status"), server.Route(lambda q: 1 / 0, True))
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    try:
        for path, code in (("/", 200), ("/api/none", 404), ("/api/status", 500)):
            try:
                r = urllib.request.urlopen(f"http://127.0.0.1:{httpd.server_address[1]}{path}", timeout=5)
            except urllib.error.HTTPError as exc:
                r = exc
            policy, body = r.headers["Content-Security-Policy"], r.read().decode()
            assert r.status == code and "frame-ancestors 'none'" in policy and r.headers["X-Content-Type-Options"] == "nosniff"
            assert "unsafe" not in next(p for p in policy.split(";") if "script-src" in p)
            assert "ZeroDivision" not in body
    finally:
        httpd.shutdown()
        httpd.server_close()


def test_same_origin_post_is_accepted(call):
    assert call("POST", "/api/refresh", OK)[0] == 202


def test_demo_agent_never_sees_or_changes_live_data(call):
    from portfolio_dashboard import plan_tools as PT
    # seed the "live" account with private data
    config.set_demo(False)
    config.CONFIG_FILE.write_text('[rebalance]\n"PRIVATE_EQ" = { target = 9, low = 8, high = 10 }\n')
    config.plan_file().write_text('{"summary": "private plan"}')
    config.report_file().write_text('{"private": true}')
    for name in ("threads/private.json", "memory/memories/private.md", "reports/private.md", "journal.jsonl", "changes.jsonl"):
        p = config.agent_dir() / name
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text('{"id": "private", "title": "private"}\n')
    live = {p: p.read_bytes() for p in config.DATA_DIR.parent.rglob("*") if p.is_file()}

    config.set_demo(True)
    for path, key in (("threads", "threads"), ("memory", "files"), ("reports", "reports"), ("journal", "entries")):
        assert json.loads(call("GET", f"/api/agent/{path}")[1])[key] == []
    assert json.loads(call("GET", "/api/plan")[1]) == {"plan": None, "changes": []}
    assert call("GET", "/api/report")[0] == 204
    assert "PRIVATE_EQ" not in config.load_settings().rebalance

    # a target change lands in the demo's own file, can be undone, and leaves every live file untouched
    before = PT.targets_file().read_text(encoding="utf-8")
    res = PT.run("set_rebalance_group", {
        "group_id": "core", "action": "set", "name": "Core", "target_pct": 57, "low_pct": 50, "high_pct": 65,
        "members": ["IWDAa_EQ", "IS3Nd_EQ"], "initial_budget_eur": 0, "monthly_budget_eur": 0, "note": "", "reason": "test"})
    assert "core" in PT.read_config()["rebalance_groups"], res
    change = PT.list_changes()[0]["id"]
    undone = call("POST", "/api/changes/undo", OK, json.dumps({"id": change}))
    assert undone[0] == 200 and PT.targets_file().read_text(encoding="utf-8") == before
    assert {p: p.read_bytes() for p in live} == live
