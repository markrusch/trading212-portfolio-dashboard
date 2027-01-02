'use strict';
// Runs first on the phone page. Locks the app as soon as it leaves the screen: the server ends the session, and coming back
// means Face ID. The server also opens the page once per Face ID, so this holds when the phone had no time to say goodbye.
// Nothing is stored on the phone.
(function () {
  let moving = false; // the page is opening again by itself, for a change of mode
  const ask = window.fetch.bind(window);
  const head = { 'Content-Type': 'application/json', 'X-Requested-With': 'dashboard' };
  const lock = () => { document.documentElement.style.visibility = 'hidden'; moving = true; location.replace('/login'); };
  const end = () => ask('/auth/lock', { method: 'POST', keepalive: true, headers: head, body: '{"closing":true}' }).catch(() => {});
  const leave = () => { if (moving) return; document.documentElement.classList.add('covered'); end(); };
  window.fetch = async (...a) => { const r = await ask(...a); if (r.status === 401) { lock(); await new Promise(() => {}); } return r; };
  document.addEventListener('visibilitychange', () => { if (document.hidden) leave(); else if (!moving) lock(); });
  addEventListener('pagehide', leave);
  addEventListener('pageshow', e => { if (e.persisted) lock(); });
  setInterval(() => { if (!document.hidden) window.fetch('/auth/ping', { cache: 'no-store' }).catch(() => {}); }, 60000);
  window.lockPhone = () => { moving = true; return ask('/auth/lock', { method: 'POST', headers: head, body: '{}' }).finally(lock); };
  window.reopenPhone = () => { moving = true; document.documentElement.classList.add('covered'); location.replace('/'); };
})();
