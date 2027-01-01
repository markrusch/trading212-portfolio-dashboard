'use strict';
// Runs first on the phone page. Covers the figures when the app leaves the screen, and goes back to the lock screen when the
// server says the session is over. Nothing is stored on the phone.
(function () {
  const lock = () => { document.documentElement.style.visibility = 'hidden'; location.replace('/login'); };
  const ask = window.fetch.bind(window);
  window.fetch = async (...a) => { const r = await ask(...a); if (r.status === 401) { lock(); await new Promise(() => {}); } return r; };
  const ping = () => window.fetch('/auth/ping', { cache: 'no-store' });
  const cover = on => document.documentElement.classList.toggle('covered', on);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { cover(true); return; }
    ping().then(() => cover(false), lock);      // no answer: do not leave old figures on the screen
  });
  addEventListener('pagehide', () => cover(true));
  addEventListener('pageshow', e => { if (e.persisted) ping().then(() => cover(false), lock); });
  setInterval(() => { if (!document.hidden) ping().catch(() => {}); }, 60000);
  window.lockPhone = () => ask('/auth/lock', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'dashboard' }, body: '{}' }).finally(lock);
})();
