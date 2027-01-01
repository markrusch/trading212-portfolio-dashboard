'use strict';
(function () {
  const $ = id => document.getElementById(id);
  const un = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  const b64 = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const post = async (path, body = {}) => {
    const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'dashboard' }, body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || 'Your computer did not accept this request.'); return d;
  };
  const pack = c => { const r = { clientDataJSON: b64(c.response.clientDataJSON) }; for (const k of ['attestationObject', 'authenticatorData', 'signature', 'userHandle']) if (c.response[k]) r[k] = b64(c.response[k]); return { id: c.id, rawId: b64(c.rawId), type: c.type, response: r, clientExtensionResults: {} }; };
  const say = t => { $('msg').textContent = t; };
  const run = async job => {
    const all = document.querySelectorAll('button'); all.forEach(b => { b.disabled = true; }); say('');
    try { await job(); location.replace('/'); } catch (e) {
      say(e.name === 'NotAllowedError' ? 'Face ID was cancelled. Please try again.' : e instanceof TypeError ? 'Your computer does not answer. Is it on, and is Tailscale connected?' : e.message);
      all.forEach(b => { b.disabled = false; });
    }
  };
  $('unlock').addEventListener('click', () => run(async () => {
    const o = await post('/auth/login-options');
    const c = await navigator.credentials.get({ publicKey: { ...o, challenge: un(o.challenge), allowCredentials: o.allowCredentials.map(x => ({ type: x.type, id: un(x.id) })) } });
    await post('/auth/login', pack(c));
  }));
  $('form').addEventListener('submit', e => { e.preventDefault(); run(async () => {
    const o = await post('/auth/enrol-options', { code: $('code').value });
    const c = await navigator.credentials.create({ publicKey: { ...o, challenge: un(o.challenge), user: { ...o.user, id: un(o.user.id) }, excludeCredentials: [] } });
    await post('/auth/enrol', pack(c));
  }); });
  const form = on => { $('form').hidden = !on; $('unlock').hidden = $('add').hidden = on; say(''); if (on) $('code').focus(); };
  $('add').addEventListener('click', () => form(true)); $('back').addEventListener('click', () => form(false));
})();
