"""The iPhone app without this computer: a locked copy of the dashboard, kept at Supabase.

After each refresh this computer locks the figures (AES-256-GCM) and uploads them. The key is made here and never sent to
Supabase or to the host of the app page; the phone gets it once, through a one-time link, and then keeps it locked with a secret
that only Face ID can bring back. Supabase therefore stores text it cannot read, under names that cannot be guessed.

    K, the key made here       -> name, lock and write permission of the copy
    S, what Face ID brings back -> name and lock of the phone's own copy of K
    T, in the one-time link    -> name and lock of a copy of K that is deleted after use or after 15 minutes

Another provider needs only what `Supabase` offers below: put, delete and reset.
"""
from __future__ import annotations

import base64
import gzip
import hashlib
import json
import logging
import os
import re
import secrets
import shutil
import threading
from datetime import datetime
from pathlib import Path
from urllib.parse import urlparse

from .config import OUTPUT_DIR, is_demo, load_settings, private_dir, report_file, write_private
from .payload import ASSETS, WEB, asset, render_app
from .readonly import ReadOnlyApi

log = logging.getLogger("dashboard.cloud")
LINK_MINUTES = 15
_lock = threading.Lock()


class CloudError(RuntimeError):
    pass


# ---------------------------------------------------------------- locking (web/cloud.js does the same on the phone)
def derive(secret: bytes, what: str) -> bytes:
    from cryptography.hazmat.primitives.hashes import SHA256
    from cryptography.hazmat.primitives.kdf.hkdf import HKDF
    return HKDF(algorithm=SHA256(), length=32, salt=None, info=f"rusch-fund/1/{what}".encode()).derive(secret)


def name_of(secret: bytes, kind: str) -> str:
    return derive(secret, "name/" + kind).hex()


def write_token(secret: bytes) -> str:
    return derive(secret, "write").hex()


def seal(secret: bytes, kind: str, data: bytes) -> str:
    """Locked, and tied to its name: a copy put under another name does not open."""
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    nonce = os.urandom(12)
    return base64.b64encode(nonce + AESGCM(derive(secret, "lock/" + kind)).encrypt(nonce, data, name_of(secret, kind).encode())).decode()


def unseal(secret: bytes, kind: str, text: str) -> bytes:
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    raw = base64.b64decode(text)
    return AESGCM(derive(secret, "lock/" + kind)).decrypt(raw[:12], raw[12:], name_of(secret, kind).encode())


# ---------------------------------------------------------------- Supabase
SQL = """-- Rusch-Fund: a place for locked copies. Run this once in the SQL editor of your Supabase project.
-- The public key of the project can only call the functions below. It cannot list, search or read the tables.
create table if not exists public.rf_items (id text primary key, data text not null, updated_at timestamptz not null default now(), expires_at timestamptz);
create table if not exists public.rf_owner (one boolean primary key default true check (one), token_hash text not null);
alter table public.rf_items enable row level security;
alter table public.rf_owner enable row level security;
revoke all on public.rf_items, public.rf_owner from public, anon, authenticated;

create or replace function public.rf_allowed(p_token text) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.rf_owner o where o.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')) $$;

-- reading needs the exact name: 64 characters that only follow from the key
create or replace function public.rf_get(p_id text) returns text language sql stable security definer set search_path = '' as $$
  select i.data from public.rf_items i where i.id = p_id and (i.expires_at is null or i.expires_at > now()) $$;

create or replace function public.rf_put(p_token text, p_id text, p_data text, p_minutes integer default null) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.rf_allowed(p_token) then raise exception 'not allowed' using errcode = '42501'; end if;
  if p_id is null or p_id !~ '^[0-9a-f]{64}$' or p_data is null or length(p_data) > 6000000 then raise exception 'not valid' using errcode = '22023'; end if;
  delete from public.rf_items i where i.expires_at < now();
  if (select count(*) from public.rf_items i where i.id <> p_id) >= 20 then raise exception 'full' using errcode = '54000'; end if;
  insert into public.rf_items (id, data, updated_at, expires_at) values (p_id, p_data, now(), now() + make_interval(mins => p_minutes))
    on conflict (id) do update set data = excluded.data, updated_at = now(), expires_at = excluded.expires_at;
end $$;

create or replace function public.rf_delete(p_token text, p_id text) returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.rf_allowed(p_token) then raise exception 'not allowed' using errcode = '42501'; end if;
  delete from public.rf_items i where i.id = p_id;
end $$;

create or replace function public.rf_reset(p_token text, p_hash text) returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.rf_allowed(p_token) or p_hash !~ '^[0-9a-f]{64}$' then raise exception 'not allowed' using errcode = '42501'; end if;
  delete from public.rf_items where true;
  update public.rf_owner set token_hash = p_hash where one;
end $$;

revoke all on function public.rf_allowed(text), public.rf_get(text), public.rf_put(text, text, text, integer), public.rf_delete(text, text), public.rf_reset(text, text)
  from public, anon, authenticated;
grant execute on function public.rf_get(text), public.rf_put(text, text, text, integer), public.rf_delete(text, text), public.rf_reset(text, text) to anon;

-- the fingerprint of this computer's write permission, not the permission itself
insert into public.rf_owner (one, token_hash) values (true, '{hash}') on conflict (one) do update set token_hash = excluded.token_hash;
"""


def _fingerprint(secret: bytes) -> str:
    return hashlib.sha256(write_token(secret).encode()).hexdigest()


class Supabase:
    def __init__(self, url: str, key: str, secret: bytes):
        self.secret = secret
        self.api = ReadOnlyApi(url, lambda: {"apikey": key}, allow=[f"POST /rest/v1/rpc/rf_{x}" for x in ("put", "delete", "reset")], timeout=60, retries=1)

    def _call(self, name: str, **args) -> None:
        r = self.api.request("POST", f"/rest/v1/rpc/rf_{name}", body={"p_token": write_token(self.secret), **args})
        if r.status_code == 404:
            raise CloudError("Supabase does not have the tables yet. Run the SQL file from 'cloud setup' in its SQL editor.")
        if r.status_code in (401, 403):
            raise CloudError("Supabase refused the upload. Run the SQL file from 'cloud setup' again and check the publishable key.")
        if r.status_code >= 300:
            raise CloudError(f"Supabase answered {r.status_code}. A free project pauses after a week without use: check its dashboard.")

    def put(self, name: str, text: str, minutes: int | None = None) -> None:
        self._call("put", p_id=name, p_data=text, p_minutes=minutes)

    def delete(self, name: str) -> None:
        self._call("delete", p_id=name)

    def reset(self, new_secret: bytes) -> None:
        self._call("reset", p_hash=_fingerprint(new_secret))


# ---------------------------------------------------------------- settings
def load() -> dict:
    try:
        d = json.loads((private_dir() / "cloud.json").read_text(encoding="utf-8"))
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def _save(d: dict) -> None:
    write_private(private_dir() / "cloud.json", json.dumps(d))


def _ready() -> tuple[dict, bytes, Supabase]:
    d = load()
    if not d.get("secret"):
        raise CloudError("Not set up yet. Run: python -m portfolio_dashboard cloud setup")
    secret = base64.b64decode(d["secret"])
    return d, secret, Supabase(d["url"], d["key"], secret)


def setup(url: str, key: str) -> Path:
    url = url.strip().rstrip("/")
    key = key.strip()
    if not re.fullmatch(r"https://[a-z0-9]{10,40}\.supabase\.co", url):
        raise CloudError("The project URL looks like https://abcdefghijklmnop.supabase.co")
    role = ""
    if key.count(".") == 2:     # older projects have a key with the role inside
        try:
            part = key.split(".")[1]
            role = json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4))).get("role", "")
        except Exception:
            pass
    if not (re.fullmatch(r"sb_publishable_[\w-]{10,200}", key) or (role == "anon" and re.fullmatch(r"[\w.-]+", key))):
        raise CloudError("Use the publishable key (sb_publishable_...). Never the secret key: it gives full access and is not needed here.")
    with _lock:
        d = load()
        d = {**d, "url": url, "key": key, "secret": d.get("secret") or base64.b64encode(secrets.token_bytes(32)).decode()}
        _save(d)
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    out = OUTPUT_DIR / "supabase_setup.sql"
    out.write_text(SQL.replace("{hash}", _fingerprint(base64.b64decode(d["secret"]))), encoding="utf-8")
    return out


# ---------------------------------------------------------------- the locked copy
def snapshot() -> bytes:
    from . import money, plan_tools as PT
    text = report_file().read_text(encoding="utf-8")
    json.loads(text)        # half-written by a refresh? then not now
    parts = {"made": datetime.now().isoformat(timespec="seconds"), "report": text, "bank": money.page(load_settings()), "plan": PT.load_plan()}
    return gzip.compress(json.dumps(parts, separators=(",", ":"), default=str).encode("utf-8"), 9, mtime=0)


def publish() -> bool:
    """Upload a fresh copy, if the settings ask for one. Returns whether something was sent."""
    if is_demo() or not load_settings().phone_cloud or not load().get("secret"):
        return False
    with _lock:
        d, secret, store = _ready()
        try:
            data = seal(secret, "copy", snapshot())
            store.put(name_of(secret, "copy"), data)
            _save({**load(), "last": datetime.now().isoformat(timespec="seconds"), "error": None, "size": len(data)})
            return True
        except Exception as exc:
            _save({**load(), "error": str(exc) if isinstance(exc, CloudError) else f"Supabase could not be reached ({type(exc).__name__})"})
            raise


def publish_quietly() -> None:
    try:
        publish()
    except Exception as exc:
        log.warning("The copy for the phone was not updated: %s", exc)


def phone_link(app: str) -> str:
    """A link that gives one phone the key. It works once, for a quarter of an hour. The part after # is never sent to a server."""
    u = urlparse(app.strip().rstrip("/"))
    if u.scheme != "https" or not u.hostname or u.path or u.query or u.fragment:
        raise CloudError("The address of the app looks like https://my-app.vercel.app")
    ticket = secrets.token_bytes(32)
    with _lock:
        d, secret, store = _ready()
        store.put(name_of(ticket, "link"), seal(ticket, "link", secret), LINK_MINUTES)
        _save({**load(), "app": f"https://{u.netloc}"})
    return f"https://{u.netloc}/#add={base64.urlsafe_b64encode(ticket).rstrip(b'=').decode()}"


def reset() -> None:
    """Delete everything at Supabase and change the key, so no phone can open a later copy."""
    with _lock:
        d, _, store = _ready()
        new = secrets.token_bytes(32)
        store.reset(new)
        _save({**load(), "secret": base64.b64encode(new).decode(), "last": None, "error": None})


# ---------------------------------------------------------------- the app page
def export_app() -> Path:
    """The app as a folder of fixed files for a web host. It holds no figures and no secret, and needs no build step there."""
    from .server import POLICY, page_policy
    d = load()
    if not d.get("url"):
        raise CloudError("Run first: python -m portfolio_dashboard cloud setup")
    out = OUTPUT_DIR / "cloud_app"
    shutil.rmtree(out, ignore_errors=True)
    (out / "assets").mkdir(parents=True)
    html = render_app(None, live=True, phone=True, cloud={"url": d["url"], "key": d["key"]})
    policy = page_policy(html, POLICY.replace("connect-src 'self'", f"connect-src 'self' {d['url']}"))
    # also inside the page, for a host that ignores the header files below (a page cannot set frame-ancestors itself)
    inside = policy.replace("; frame-ancestors 'none'", "")
    html = html.replace('<meta charset="utf-8">', f'<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="{inside}">', 1)
    (out / "index.html").write_text(html, encoding="utf-8", newline="\n")
    for name in ASSETS:
        if name != "phone.js":
            (out / "assets" / name).write_bytes(asset(name)[0])
    for name in ("icon-180.png", "icon-512.png", "manifest.webmanifest"):
        shutil.copyfile(WEB / name, out / name)
    always = {"Content-Security-Policy": policy, "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer",
              "Strict-Transport-Security": "max-age=63072000", "X-Robots-Tag": "noindex", "Permissions-Policy": "camera=(), microphone=(), geolocation=()"}
    keep = {"Cache-Control": "public, max-age=31536000, immutable"}
    rules = [("/(.*)", "/*", always), ("/assets/(.*)", "/assets/*", keep)]
    (out / "vercel.json").write_text(json.dumps({"headers": [{"source": v, "headers": [{"key": k, "value": x} for k, x in h.items()]} for v, _, h in rules]}, indent=1), encoding="utf-8")
    (out / "_headers").write_text("".join(f"{c}\n" + "".join(f"  {k}: {x}\n" for k, x in h.items()) for _, c, h in rules), encoding="utf-8")
    return out


# ---------------------------------------------------------------- command line
def command(args: list[str], ask=input) -> int:
    what = args[0].lower() if args else "status"
    if what == "setup":
        out = setup(*(args[1:3] if len(args) == 3 else (ask("Supabase project URL: "), ask("Publishable key: "))))
        print(f"1. Open the SQL editor of your Supabase project, paste everything from {out} and run it.\n"
              '2. Set backend = "supabase" under [phone] in config.toml (or "both").\n'
              "3. Run: python -m portfolio_dashboard cloud app")
    elif what == "app":
        print(f"The app is in {export_app()}. Put that folder on a web host such as Vercel, then run:\n"
              "  python -m portfolio_dashboard cloud phone https://<address of the app>")
    elif what == "phone" and (len(args) > 1 or load().get("app")):
        if not publish():
            raise CloudError('Set backend = "supabase" under [phone] in config.toml first')
        import segno
        link = phone_link(args[1] if len(args) > 1 else load()["app"])
        segno.make(link, error="m").terminal(compact=True)
        print(f"Scan this with the camera of your iPhone (iOS 18.4 or newer) within {LINK_MINUTES} minutes. It works once. Do not share it.\n"
              "Add the phone with Face ID, then tap Share and Add to Home Screen.")
    elif what == "publish":
        print("Updated." if publish() else 'Nothing sent. Set backend = "supabase" under [phone] in config.toml.')
    elif what == "reset":
        reset()
        publish_quietly()
        print("Everything at Supabase is deleted and the key is changed. Add your phone again with 'cloud phone'.")
    elif what == "status":
        d = load()
        print("Not set up yet. Start with: python -m portfolio_dashboard cloud setup" if not d.get("secret") else
              f"Last copy: {d.get('last') or 'none yet'}" + (f"\nProblem: {d['error']}" if d.get("error") else "") + (f"\nApp: {d['app']}" if d.get("app") else ""))
    else:
        print("Use: cloud setup | cloud app | cloud phone https://... | cloud publish | cloud status | cloud reset")
        return 1
    return 0
