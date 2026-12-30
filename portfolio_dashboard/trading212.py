"""Read-only client for the Trading 212 Public API (v0)."""
from __future__ import annotations

import base64
import json
import time
from datetime import datetime, timedelta, timezone

from pathlib import Path

import requests


class Trading212Error(RuntimeError):
    pass


class Trading212Client:
    def __init__(self, api_key: str, api_secret: str | None, environment: str = "live", timeout: int = 30):
        if not api_key:
            raise Trading212Error("TRADING_212_API_KEY is missing from .env")
        self.base = f"https://{environment}.trading212.com"
        self.timeout = timeout
        self.session = requests.Session()
        if api_secret:
            token = base64.b64encode(f"{api_key}:{api_secret}".encode()).decode()
            self.session.headers["Authorization"] = f"Basic {token}"
        else:  # legacy key-only header
            self.session.headers["Authorization"] = api_key

    def _get(self, path: str, params: dict | None = None, retries: int = 4):
        url = path if path.startswith("http") else self.base + path
        for attempt in range(retries + 1):
            r = self.session.get(url, params=params, timeout=self.timeout)
            if r.status_code == 429 and attempt < retries:
                reset = r.headers.get("x-ratelimit-reset")
                wait = float(reset) - time.time() + 0.5 if reset else 5 * (attempt + 1)
                time.sleep(min(max(wait, 1.0), 65))
                continue
            if r.status_code == 401:
                raise Trading212Error(
                    "Trading 212 rejected the credentials (401). Check TRADING_212_API_KEY and "
                    "TRADING_212_API_SECRET in .env, and that the key belongs to the "
                    f"'{self.base.split('//')[1].split('.')[0]}' environment."
                )
            if r.status_code == 403:
                raise Trading212Error(f"API key lacks a permission scope (403): {r.text[:300]}")
            r.raise_for_status()
            return r.json()
        raise Trading212Error(f"Rate limited too often on {path}")

    # --- core endpoints -------------------------------------------------
    def account_summary(self) -> dict:
        return self._get("/api/v0/equity/account/summary")

    def positions(self) -> list[dict]:
        return self._get("/api/v0/equity/positions")

    def instruments(self, cache_file: Path, max_age_days: int = 7) -> dict[str, dict]:
        """Instrument metadata keyed by ticker (cached: endpoint allows 1 call / 50s)."""
        if cache_file.exists() and time.time() - cache_file.stat().st_mtime < max_age_days * 86400:
            return json.loads(cache_file.read_text(encoding="utf-8"))
        data = {i["ticker"]: i for i in self._get("/api/v0/equity/metadata/instruments")}
        cache_file.write_text(json.dumps(data), encoding="utf-8")
        return data

    # --- history (paginated) -------------------------------------------
    @staticmethod
    def _key(item: dict) -> str:
        if "order" in item:  # order history: one row per order (+ fill)
            return f"{item['order'].get('id')}-{(item.get('fill') or {}).get('id')}"
        return str(item.get("reference"))

    def _paginate(self, path: str, params: dict, known: set[str], max_pages: int = 200) -> list[dict]:
        items, next_path, first = [], path, True
        for _ in range(max_pages):
            data = self._get(next_path, params=params if first else None)
            first = False
            page = data.get("items", [])
            new = [i for i in page if self._key(i) not in known]
            items.extend(new)
            next_path = data.get("nextPagePath")
            if not next_path or len(new) < len(page):  # reached already-cached history
                break
            time.sleep(3.1)  # 20 requests / minute
        return items

    def _cached_history(self, path: str, cache_file: Path, date_fn) -> list[dict]:
        cached = json.loads(cache_file.read_text(encoding="utf-8")) if cache_file.exists() else []
        known = {self._key(i) for i in cached}
        try:
            fresh = self._paginate(path, {"limit": 50}, known)
        except (requests.RequestException, Trading212Error) as exc:
            if not cached:
                raise
            print(f"warning: could not refresh {path}: {exc}")
            fresh = []
        merged = sorted(cached + fresh, key=lambda i: date_fn(i) or "")
        cache_file.write_text(json.dumps(merged), encoding="utf-8")
        return merged

    def transactions(self, cache_file: Path) -> list[dict]:
        return self._cached_history("/api/v0/equity/history/transactions", cache_file, lambda i: i.get("dateTime"))

    def dividends(self, cache_file: Path) -> list[dict]:
        return self._cached_history("/api/v0/equity/history/dividends", cache_file, lambda i: i.get("paidOn"))

    def orders(self, cache_file: Path) -> list[dict]:
        return self._cached_history("/api/v0/equity/history/orders", cache_file,
                                    lambda i: (i.get("fill") or {}).get("filledAt") or i["order"].get("createdAt"))

    # --- CSV exports (the only source with card merchant names / categories) -------------
    def _request_export(self, start: datetime, end: datetime, max_wait: int = 240) -> bytes:
        body = {"dataIncluded": {"includeDividends": True, "includeInterest": True, "includeOrders": True,
                                 "includeTransactions": True},
                "timeFrom": start.strftime("%Y-%m-%dT%H:%M:%SZ"), "timeTo": end.strftime("%Y-%m-%dT%H:%M:%SZ")}
        deadline = time.time() + max_wait
        while True:
            r = self.session.post(self.base + "/api/v0/history/exports", json=body, timeout=self.timeout)
            if r.status_code == 200:
                rid = r.json()["reportId"]
                break
            if r.status_code != 429 or time.time() > deadline:
                raise Trading212Error(f"Export request failed ({r.status_code}): {r.text[:200]}")
            time.sleep(20)
        while time.time() < deadline:
            time.sleep(5)
            lr = self.session.get(self.base + "/api/v0/history/exports", timeout=self.timeout)
            if lr.status_code != 200:
                continue
            mine = [x for x in lr.json() if x.get("reportId") == rid]
            if mine and mine[0].get("status") == "Finished" and mine[0].get("downloadLink"):
                return requests.get(mine[0]["downloadLink"], timeout=120).content
            if mine and mine[0].get("status") in ("Failed", "Canceled"):
                raise Trading212Error(f"Export {rid} {mine[0]['status']}")
        raise Trading212Error("Timed out waiting for the CSV export")

    def sync_exports(self, folder: Path, start: datetime, refresh_hours: float = 12) -> list[Path]:
        """Keeps yearly CSV exports from `start` to now in `folder`.

        Completed years are downloaded once; the latest (open) chunk is refreshed when older
        than `refresh_hours`. Exports are limited to one year each by Trading 212."""
        folder.mkdir(parents=True, exist_ok=True)
        now = datetime.now(timezone.utc)
        chunk_start = start.replace(tzinfo=timezone.utc)
        files = []
        while chunk_start < now:
            chunk_end = min(chunk_start + timedelta(days=364), now)
            closed = chunk_end < now
            name = f"export_{chunk_start:%Y%m%d}_{'%s' % (f'{chunk_end:%Y%m%d}' if closed else 'open')}.csv"
            path = folder / name
            stale = not path.exists() or (not closed and time.time() - path.stat().st_mtime > refresh_hours * 3600)
            if stale:
                # an earlier 'open' chunk with the same start is replaced by this one
                for old in folder.glob(f"export_{chunk_start:%Y%m%d}_*.csv"):
                    if old != path:
                        old.unlink()
                path.write_bytes(self._request_export(chunk_start, chunk_end))
            files.append(path)
            chunk_start = chunk_end + timedelta(seconds=1)
        return files
