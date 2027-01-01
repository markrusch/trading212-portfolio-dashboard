"""The one way this dashboard talks to a broker or bank.

Every connection gets the same guarantees: the key only ever goes to the host it belongs to, redirects are not followed, each
request has a time limit, and nothing can be sent that is not on the connection's short list of exceptions. No order or payment
address is on any of those lists, so no bug or planted text elsewhere in the program can trade or pay through here.
"""
from __future__ import annotations

import time
from typing import Callable, Iterable
from urllib.parse import urljoin, urlparse

import requests


class NotAllowed(RuntimeError):
    pass


class ReadOnlyApi:
    def __init__(self, base: str, auth: Callable[[], dict], allow: Iterable[str] = (), timeout: int = 30, retries: int = 3, longest_wait: float = 20):
        """`auth` gives the headers for each request. `allow` lists what may be sent besides GET, as "POST /path"."""
        self.base, self.auth, self.timeout = base.rstrip("/"), auth, timeout
        self.allow, self.retries, self.longest_wait = tuple(allow), retries, longest_wait
        self._session = requests.Session()      # keeps the connection open between requests

    def _url(self, path: str) -> str:
        """`path` can be a path under the base address or a next-page link from the service itself."""
        url = path if urlparse(path).scheme else self.base + path if path.startswith("/") else urljoin(self.base + "/", path)
        if urlparse(url)[:2] != urlparse(self.base)[:2]:
            raise NotAllowed("Refusing to send a key to another host")
        return url

    def _wait(self, r: requests.Response, attempt: int) -> float:
        for name, now in (("retry-after", 0.0), ("x-ratelimit-reset", time.time() - 0.5)):
            try:
                return min(max(float(r.headers[name]) - now, 1.0), self.longest_wait)
            except (KeyError, ValueError, TypeError):
                continue
        return min(5 * (attempt + 1), self.longest_wait)

    def request(self, method: str, path: str, params: dict | None = None, body: dict | None = None) -> requests.Response:
        method, url = method.upper(), self._url(path)
        if method != "GET":
            asked = f"{method} {urlparse(url).path.removeprefix(urlparse(self.base).path)}"
            if not any(asked == a or (a.endswith("/*") and asked.startswith(a[:-1]) and "/" not in asked[len(a) - 1:]) for a in self.allow):
                raise NotAllowed(f"Not allowed: {asked}")
        for attempt in range(self.retries + 1):
            last = attempt == self.retries
            try:
                r = self._session.request(method, url, params=params, json=body, headers=self.auth(), timeout=self.timeout, allow_redirects=False)
            except requests.ConnectionError:
                if last or method != "GET":
                    raise
                time.sleep(1 + attempt)
                continue
            if last or not (r.status_code == 429 or (method == "GET" and r.status_code in (502, 503, 504))):
                return r
            time.sleep(self._wait(r, attempt))
        raise AssertionError("unreachable")
