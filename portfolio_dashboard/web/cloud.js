'use strict';
// The iPhone app without the computer. Runs first: it shows the lock, opens the locked copy with Face ID and then answers the
// dashboard's own requests from memory. Nothing that can open the copy is written down on the phone. See cloud.py for the keys.
(function () {
  const meta = n => document.querySelector(`meta[name="${n}"]`).content;
  const URL_ = meta('cloud-url'), KEY = meta('cloud-key');
  const real = window.fetch.bind(window), enc = new TextEncoder(), S = crypto.subtle;
  const SALT = enc.encode('rusch-fund/1/phone'), IDLE = 5 * 60e3, LONGEST = 12 * 3600e3;
  const hex = b => Array.from(new Uint8Array(b), x => x.toString(16).padStart(2, '0')).join('');
  const un64 = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  const to64 = b => { let s = ''; for (const x of new Uint8Array(b)) s += String.fromCharCode(x); return btoa(s); };
  class Say extends Error {}

  // ---------------------------------------------------------------- keys and locks
  const secret = bytes => S.importKey('raw', bytes, 'HKDF', false, ['deriveBits']);
  const derive = (k, what) => S.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(), info: enc.encode('rusch-fund/1/' + what) }, k, 256);
  const nameOf = async (k, kind) => hex(await derive(k, 'name/' + kind));
  const lockOf = async (k, kind, use) => S.importKey('raw', await derive(k, 'lock/' + kind), 'AES-GCM', false, [use]);
  async function unseal(k, kind, text) {
    const raw = un64(text);
    return S.decrypt({ name: 'AES-GCM', iv: raw.slice(0, 12), additionalData: enc.encode(await nameOf(k, kind)) }, await lockOf(k, kind, 'decrypt'), raw.slice(12));
  }
  async function seal(k, kind, data) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const c = new Uint8Array(await S.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(await nameOf(k, kind)) }, await lockOf(k, kind, 'encrypt'), data));
    const out = new Uint8Array(12 + c.length); out.set(iv); out.set(c, 12); return to64(out);
  }

  // ---------------------------------------------------------------- Supabase
  async function rpc(name, body) {
    let r;
    try { r = await real(`${URL_}/rest/v1/rpc/rf_${name}`, { method: 'POST', headers: { apikey: KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(body), cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' }); }
    catch (e) { throw new Say('No connection. Check your internet and try again.'); }
    if (!r.ok) throw new Say(`The storage did not answer (${r.status}). A free Supabase project pauses after a week without use; you can restart it in its dashboard.`);
    const t = await r.text(); return t ? JSON.parse(t) : null;
  }
  const box = {}; let master = null, trouble = null, open; const ready = new Promise(r => { open = r; });
  async function read() {
    const text = await rpc('get', { p_id: await nameOf(master, 'copy') });
    if (!text) throw new Say('There is no copy yet. Refresh the dashboard on your computer once.');
    let data;
    try { data = await unseal(master, 'copy', text); } catch (e) { throw new Say('This copy cannot be opened with the key of this phone. Add the phone again.'); }
    const d = JSON.parse(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'))).text());
    Object.assign(box, d);
  }

  // ---------------------------------------------------------------- Face ID
  const rp = () => location.hostname;
  const prf = { prf: { eval: { first: SALT } } };
  const firstOf = c => { const x = c.getClientExtensionResults().prf; return x && x.results && x.results.first ? new Uint8Array(x.results.first) : null; };
  const nope = () => new Say('This iPhone cannot make the key it needs. Use iOS 18.4 or newer, with Passwords and iCloud Keychain turned on.');
  async function face() {
    const c = await navigator.credentials.get({ publicKey: { challenge: crypto.getRandomValues(new Uint8Array(32)), rpId: rp(), userVerification: 'required', extensions: prf } });
    const s = firstOf(c); if (!s) throw nope(); return secret(s);
  }
  async function unlock() {
    const k = await face(); const text = await rpc('get', { p_id: await nameOf(k, 'phone') });
    if (!text) throw new Say('This phone is not added, or access was reset. Run “cloud phone” on your computer and scan the code.');
    master = await secret(await unseal(k, 'phone', text)); await read(); open();
  }
  // adding a phone: the link holds a one-time secret after the #, which browsers do not send to any server
  let ticket = null, given = null, made = false;
  const m = /^#add=([\w-]{43})$/.exec(location.hash);
  if (m) { ticket = un64(m[1]); history.replaceState(null, '', '/'); }
  async function redeem() {
    const t = await secret(ticket); const text = await rpc('get', { p_id: await nameOf(t, 'link') });
    if (!text) throw new Say('This code has been used or is too old. Run “cloud phone” on your computer for a new one.');
    given = new Uint8Array(await unseal(t, 'link', text));
  }
  async function add() {
    let k = null;
    if (!made) {
      const c = await navigator.credentials.create({ publicKey: { challenge: crypto.getRandomValues(new Uint8Array(32)), rp: { id: rp(), name: 'Rusch-Fund' },
        user: { id: enc.encode('rusch-fund'), name: 'Rusch-Fund', displayName: 'Rusch-Fund' }, pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
        authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'required', userVerification: 'required' }, extensions: prf } });
      made = true; const s = firstOf(c); if (!s) { label('Confirm with Face ID'); say('One more time, to finish.'); return false; }
      k = await secret(s);
    } else k = await face();
    master = await secret(given); const token = hex(await derive(master, 'write'));
    await rpc('put', { p_token: token, p_id: await nameOf(k, 'phone'), p_data: await seal(k, 'phone', given) });
    await rpc('delete', { p_token: token, p_id: await nameOf(await secret(ticket), 'link') });
    given.fill(0); ticket.fill(0); given = ticket = null;
    await read(); open(); return true;
  }

  // ---------------------------------------------------------------- answering the dashboard from memory
  const json = (o, status = 200) => new Response(typeof o === 'string' ? o : JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
  window.fetch = async (u, o) => {
    const a = new URL(u, location.href); if (a.origin !== location.origin || !a.pathname.startsWith('/api/')) return real(u, o);
    await ready;
    if (a.pathname === '/api/report') return json(box.report);
    if (a.pathname === '/api/bank') return json(box.bank);
    if (a.pathname === '/api/plan') return json({ plan: box.plan, changes: [] });
    if (a.pathname === '/api/status') { const error = trouble; trouble = null; return json({ running: false, error, has_report: true }); }
    if (a.pathname === '/api/refresh') { try { await read(); } catch (e) { trouble = e.message; } return json({ started: true }, 202); }
    return json({ error: 'not found' }, 404);
  };

  // ---------------------------------------------------------------- the lock screen
  let box_, btn, msg; const say = t => { msg.textContent = t; }; const label = t => { btn.textContent = t; };
  function screen() {
    const st = document.createElement('style');
    st.textContent = `.rf-lock{position:fixed;inset:0;z-index:1000;background:#072a31;color:#fff;font:17px/1.45 system-ui,-apple-system,sans-serif;display:grid;grid-template-rows:1fr auto;padding:calc(24px + env(safe-area-inset-top)) 24px calc(28px + env(safe-area-inset-bottom))}
      .rf-lock .m{align-self:center;justify-self:center;text-align:center}.rf-lock img{width:84px;height:84px;border-radius:19px;display:block;margin:0 auto 18px}.rf-lock h1{font-size:24px;margin:0;color:#fff}
      .rf-lock .a{width:100%;max-width:420px;margin:0 auto;display:grid;gap:12px}.rf-lock p{margin:0;min-height:1.5em;text-align:center;color:#ffd9a0}
      .rf-lock button{min-height:52px;border-radius:14px;border:0;font:600 17px system-ui,-apple-system,sans-serif;background:#ffc533;color:#072a31}.rf-lock button:disabled{opacity:.55}.rf-lock :focus-visible{outline:3px solid #fff;outline-offset:2px}`;
    document.head.append(st);
    box_ = document.createElement('div'); box_.className = 'rf-lock'; box_.innerHTML = '<div class="m"><img src="/icon-180.png" alt=""><h1>Rusch-Fund</h1></div><div class="a"><p role="status"></p><button></button></div>';
    btn = box_.querySelector('button'); msg = box_.querySelector('p'); document.body.append(box_);
    Array.from(document.body.children).forEach(e => { if (e !== box_) e.inert = true; });
    label(ticket ? 'Add this phone with Face ID' : 'Unlock with Face ID');
    const fail = e => say(e instanceof Say ? e.message : e.name === 'NotAllowedError' ? 'Face ID was cancelled. Please try again.' : 'That did not work. Please try again.');
    const first = () => redeem().then(() => { label('Add this phone with Face ID'); say(''); }, e => { label('Try again'); fail(e); }).then(() => { btn.disabled = false; });
    if (ticket) { btn.disabled = true; first(); }
    btn.addEventListener('click', async () => {
      btn.disabled = true; say(''); if (ticket && !given) { first(); return; }
      try { if (ticket ? await add() : (await unlock(), true)) { Array.from(document.body.children).forEach(e => { if (!e.matches('.drawer')) e.inert = false; }); box_.remove(); } } catch (e) { fail(e); }
      btn.disabled = false;
    });
  }
  if (document.body) screen(); else document.addEventListener('DOMContentLoaded', screen, { once: true });

  // ---------------------------------------------------------------- locking again: reloading forgets everything
  const lock = () => { document.documentElement.style.visibility = 'hidden'; location.reload(); };
  const cover = on => document.documentElement.classList.toggle('covered', on); const began = Date.now(); let left = 0;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { left = Date.now(); cover(!!master); return; }
    if (master && (Date.now() - left > IDLE || Date.now() - began > LONGEST)) lock(); else cover(false);
  });
  addEventListener('pageshow', e => { if (e.persisted) lock(); });
  window.lockPhone = lock;
})();
