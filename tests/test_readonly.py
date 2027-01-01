"""The shared connection to brokers and banks: it must not be able to trade, pay or leak a key."""
import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from portfolio_dashboard import readonly
from portfolio_dashboard.readonly import NotAllowed, ReadOnlyApi
from portfolio_dashboard.trading212 import EXPORTS, Trading212Client, Trading212Error


@pytest.fixture()
def web(monkeypatch):
    seen, script = [], []

    class H(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def go(self):
            self.rfile.read(int(self.headers.get("Content-Length") or 0))
            seen.append((self.command, self.path, self.headers.get("Authorization")))
            code, headers, body = script.pop(0) if script else (200, {}, {})
            data = json.dumps(body).encode()
            self.send_response(code)
            for k, v in {**headers, "Content-Length": str(len(data))}.items():
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(data)
        do_GET = do_POST = do_DELETE = do_PUT = go
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    waits = []
    monkeypatch.setattr(readonly.time, "sleep", waits.append)
    yield f"http://127.0.0.1:{httpd.server_address[1]}", seen, script, waits
    httpd.shutdown()
    httpd.server_close()


def test_only_listed_requests_can_be_sent(web):
    url, seen, _, _ = web
    api = ReadOnlyApi(url + "/v1", lambda: {"Authorization": "key"}, allow=("POST /auth", "DELETE /sessions/*"))
    api.request("POST", "/auth")
    api.request("DELETE", "/sessions/abc")
    n = len(seen)
    for method, path in (("POST", "/orders"), ("post", "/payments"), ("PUT", "/auth"), ("DELETE", "/auth"), ("POST", "/auth/x"),
                         ("DELETE", "/sessions/a/b"), ("DELETE", "/accounts/a")):
        with pytest.raises(NotAllowed):
            api.request(method, path)
    assert len(seen) == n


def test_the_key_stays_with_its_own_host(web):
    url, seen, script, _ = web
    api = ReadOnlyApi(url, lambda: {"Authorization": "key"})
    for path in ("https://evil.example/x", "http://127.0.0.1:1/x", url.replace("http://", "http://user@evil.example#")):
        with pytest.raises((NotAllowed, readonly.requests.RequestException)):
            api.request("GET", path)
    assert not seen
    script.append((302, {"Location": "https://evil.example/"}, {}))
    assert api.request("GET", "/moved").status_code == 302 and len(seen) == 1


def test_it_waits_as_long_as_the_service_asks(web):
    url, seen, script, waits = web
    script += [(429, {"Retry-After": "7"}, {}), (429, {"x-ratelimit-reset": str(time.time() + 500)}, {}), (503, {}, {}), (200, {}, {"ok": 1})]
    assert ReadOnlyApi(url, dict, longest_wait=30).request("GET", "/x").json() == {"ok": 1}
    assert waits == [7, 30, 15] and len(seen) == 4


def test_trading_212_cannot_place_an_order(web):
    url, seen, script, _ = web
    c = Trading212Client("key", "secret")
    assert c.api.allow == (f"POST {EXPORTS}",)
    with pytest.raises(NotAllowed):
        c.api.request("POST", "/api/v0/equity/orders/market", body={"quantity": 1})
    c.api.base = url
    script.append((401, {}, {}))
    with pytest.raises(Trading212Error, match="rejected"):
        c.positions()
    script.append((200, {}, {"items": [{"reference": "1"}], "nextPagePath": "https://evil.example/next"}))
    with pytest.raises(NotAllowed):
        c._paginate("/api/v0/equity/history/transactions", {}, set())
