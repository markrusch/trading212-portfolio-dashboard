'use strict';
(function () {
  // The same script runs in a background thread for the Quant maths (see viz.js). There is no page there, so the
  // page objects become a stand-in that accepts everything and does nothing.
  const IN_WORKER = typeof document === 'undefined';
  if (IN_WORKER) {
    const nul = new Proxy(function () {}, { get: (_, k) => (k === Symbol.toPrimitive ? () => '' : k === Symbol.iterator ? function* () {} : k === 'length' ? 0 : k === 'then' ? undefined : nul), set: () => true, apply: () => nul, construct: () => nul, has: () => true });
    Object.assign(self, { window: self, document: nul, matchMedia: () => ({ matches: false }), getComputedStyle: () => ({ getPropertyValue: () => '#888888' }) });
  }
  const SCRIPT_URL = IN_WORKER ? '' : (document.currentScript || {}).src || '';
  const SCRIPT_TEXT = IN_WORKER || SCRIPT_URL ? '' : (document.currentScript || {}).textContent || '';
  // ------------------------------------------------------------------ utilities
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));
  const ok = x => typeof x === 'number' && isFinite(x);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const store = {
    get(k, d) { try { const v = localStorage.getItem('pd:' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('pd:' + k, JSON.stringify(v)); } catch (e) { /* storage unavailable */ } },
  };
  const LIVE = !!window.__LIVE__;
  const PHONE = !!window.__PHONE__; // the iPhone app: no broker sign-ins, no deleting
  const CLOUD = !!window.__CLOUD__; // the iPhone app on a locked copy: view only
  let BK = null; // bank accounts: kept out of D, which the agent and the saved file are built from
  let D = null;
  let CCY = 'EUR';
  const S = {
    tab: 'overview', bench: null, heroMode: store.get('heroMode', 'value'), mapBy: store.get('mapBy', 'day_ret'),
    ovRange: store.get('ovRange', '1Y'), ovView: store.get('ovView', 'value'), savRange: store.get('savRange', '1Y'),
    savFirst: store.get('savFirst', false), // include the first month (initial deposit) in savings analytics
    sBucket: 'all', bLimit: 40, sSearch: '', sLimit: 60, labWin: '3Y', lab: null, range: store.get('range', '1Y'), perfMode: store.get('perfMode', 'account'),
    riskMode: store.get('riskMode', 'holdings'), riskWin: store.get('riskWin', '1Y'), conf: store.get('conf', 0.95),
    horizon: store.get('horizon', 1), model: 'FF5 + Momentum', mapMetric: 'weight',
    hSearch: '', hBroker: 'all', hView: 'overview', hSort: { key: 'value', dir: -1 }, tSearch: '', tSide: 'all', tLimit: 60,
    qView: store.get('qView', 'plan'), qWin: store.get('qWin', '3Y'), qUni: store.get('qUni', 'idx'), qRet: store.get('qRet', 'factor'),
    qCov: store.get('qCov', 'lw'), qCap: store.get('qCap', 0.35), qErp: store.get('qErp', null), qPick: store.get('qPick', 'maxsharpe'),
    mcPort: 'current', mcYears: store.get('mcYears', 20), mcMonthly: store.get('mcMonthly', null), mcGoal: store.get('mcGoal', null),
    mcCash: store.get('mcCash', 'keep'), mcReal: store.get('mcReal', true), qSkill: store.get('qSkill', 'account'), qEp: store.get('qEp', 'gfc'),
    evtSeries: store.get('evtSeries', 'holdings'), evtQ: store.get('evtQ', 0.95), labMore: false,
    tpBudget: store.get('tpBudget', null), tpMode: store.get('tpMode', 'buy'), tpMax: store.get('tpMax', 2), tpUni: store.get('tpUni', 'all'),
    qMom: store.get('qMom', false), tpPolicy: store.get('tpPolicy', true), bufMonths: store.get('bufMonths', 9), savGrowth: store.get('savGrowth', 10),
    cSort: { key: 'weight', dir: -1 }, theme: store.get('theme', 'auto'), auto: store.get('auto', false), privacy: store.get('privacy', false),
  };

  const sign = (x, s) => (x < 0 ? '−' : (s && x > 0 ? '+' : ''));
  const signed = (x, s, txt) => (/[1-9]/.test(txt) ? sign(x, s) + txt : txt); // what rounds to zero shows as plain zero
  const NF = new Map();
  const nf = (key, loc, opt) => { let f = NF.get(key); if (!f) NF.set(key, f = new Intl.NumberFormat(loc, opt)); return f; };
  const DF = { date: new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }), month: new Intl.DateTimeFormat('en-GB', { month: 'short', year: '2-digit', timeZone: 'UTC' }), monthLong: new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }) };
  const F = {
    money(x, d = 0, s = false) { return ok(x) ? signed(x, s, nf('m' + CCY + d, 'en-IE', { style: 'currency', currency: CCY, minimumFractionDigits: d, maximumFractionDigits: d }).format(Math.abs(x))) : '–'; },
    pct(x, d = 1, s = false) { return ok(x) ? signed(x, s, Math.abs(x * 100).toFixed(d) + '%') : '–'; },
    pctT(x) { return F.pct(x, ok(x) && Math.abs(x * 100 - Math.round(x * 100)) > 1e-6 ? 1 : 0); }, // targets and band edges: 4%, 3.5%
    num(x, d = 2, s = false) { return ok(x) ? signed(x, s, nf('n' + d, 'en-GB', { minimumFractionDigits: d, maximumFractionDigits: d }).format(Math.abs(x))) : '–'; },
    qty(x) { return ok(x) ? nf(x % 1 ? 'q4' : 'q0', 'en-GB', { maximumFractionDigits: x % 1 ? 4 : 0 }).format(x) : '–'; },
    date(s) { return s ? DF.date.format(new Date(String(s).slice(0, 10) + 'T00:00:00Z')) : '–'; },
    month(s) { return DF.month.format(new Date(s + '-01T00:00:00Z')); },
    monthLong(s) { return DF.monthLong.format(new Date(s + '-01T00:00:00Z')); },
    ago(iso) {
      const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
      if (m < 1) return 'just now'; if (m < 60) return m + ' min ago';
      const h = Math.round(m / 60); return h < 24 ? h + ' h ago' : Math.round(h / 24) + ' d ago';
    },
  };
  const tone = (x, eps = 5e-5) => (ok(x) && Math.abs(x) >= eps ? (x > 0 ? 'pos' : 'neg') : '');
  const toneM = x => tone(x, 0.5); // euros shown without cents

  // ------------------------------------------------------------------ maths
  const TD = 252;
  const Z = { 0.9: 1.2816, 0.95: 1.6449, 0.975: 1.96, 0.99: 2.3263 };
  const sum = a => a.reduce((s, x) => s + x, 0);
  const mean = a => sum(a) / a.length;
  const std = a => { const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / Math.max(a.length - 1, 1)); };
  const quantile = (a, q) => {
    const s = [...a].sort((x, y) => x - y); const p = (s.length - 1) * q; const lo = Math.floor(p), hi = Math.ceil(p);
    return s[lo] + (s[hi] - s[lo]) * (p - lo);
  };
  const cov = (a, b) => { const ma = mean(a), mb = mean(b); let s = 0; for (let i = 0; i < a.length; i++) s += (a[i] - ma) * (b[i] - mb); return s / Math.max(a.length - 1, 1); };
  const compound = a => a.reduce((p, x) => p * (1 + x), 1) - 1;
  const iso = d => d.toISOString().slice(0, 10);

  function rangeStart(last, range) {
    const d = new Date(last + 'T00:00:00Z');
    const back = { '1W': [0, 0, 7], '1M': [0, 1, 0], '3M': [0, 3, 0], '6M': [0, 6, 0], '1Y': [1, 0, 0], '2Y': [2, 0, 0], '3Y': [3, 0, 0] }[range];
    if (range === 'YTD') return (d.getUTCFullYear() - 1) + '-12-31';
    if (range === 'MTD') { d.setUTCDate(0); return iso(d); }
    if (!back) return '0000-00-00';
    d.setUTCFullYear(d.getUTCFullYear() - back[0]); d.setUTCMonth(d.getUTCMonth() - back[1]); d.setUTCDate(d.getUTCDate() - back[2]);
    return iso(d);
  }

  // aligned, finite slices of the main daily series
  function slice(mode, range, benchName) {
    const s = D.series; const dates = s.dates;
    const r = mode === 'account' && s.account ? s.account : s.holdings;
    const b = s.benchmarks[benchName || S.bench] || s.benchmarks[D.meta.default_benchmark];
    const start = rangeStart(dates[dates.length - 1], range);
    const out = { dates: [], r: [], b: [], idx: [] };
    for (let i = 0; i < dates.length; i++) {
      if (dates[i] <= start || !ok(r[i]) || !ok(b[i])) continue;
      out.dates.push(dates[i]); out.r.push(r[i]); out.b.push(b[i]); out.idx.push(i);
    }
    return out;
  }

  function hReturns(r, h) {
    if (h <= 1) return r.slice();
    const out = [];
    for (let i = 0; i + h <= r.length; i++) out.push(compound(r.slice(i, i + h)));
    return out;
  }

  function drawdownSeries(r) { let w = 1, peak = 1; return r.map(x => { w *= 1 + x; peak = Math.max(peak, w); return w / peak - 1; }); }

  function metrics(r, b, conf = 0.95, h = 1) {
    const n = r.length; if (n < 15) return null;
    const rf = D.meta.rf || 0; const rfd = (1 + rf) ** (1 / TD) - 1;
    const ex = r.map(x => x - rfd);
    const annRet = (1 + compound(r)) ** (TD / n) - 1, annB = (1 + compound(b)) ** (TD / n) - 1;
    const vol = std(r) * Math.sqrt(TD), volB = std(b) * Math.sqrt(TD);
    const down = Math.sqrt(mean(ex.map(x => Math.min(x, 0) ** 2))) * Math.sqrt(TD);
    const dd = drawdownSeries(r); const mdd = Math.min(...dd);
    const beta = cov(r, b) / cov(b, b);
    const corr = cov(r, b) / (std(r) * std(b));
    const act = r.map((x, i) => x - b[i]); const te = std(act) * Math.sqrt(TD);
    const rh = hReturns(r, h); const q = quantile(rh, 1 - conf);
    const tail = rh.filter(x => x <= q);
    const m = mean(r), sd = std(r);
    const sk = mean(r.map(x => ((x - m) / sd) ** 3)), ku = mean(r.map(x => ((x - m) / sd) ** 4)) - 3;
    return {
      n, total: compound(r), annRet, annB, vol, volB, sharpe: mean(ex) / sd * Math.sqrt(TD), sortino: mean(ex) * TD / down,
      mdd, calmar: mdd < 0 ? annRet / Math.abs(mdd) : NaN, beta, corr, te, ir: (annRet - annB) / te,
      alpha: annRet - (rf + beta * (annB - rf)), varH: -q, esH: -mean(tail),
      varP: -(m * h - Z[conf] * sd * Math.sqrt(h)), skew: sk, kurt: ku, best: Math.max(...r), worst: Math.min(...r),
      hit: r.filter(x => x > 0).length / n, curDD: dd[dd.length - 1],
    };
  }

  function drawdownEpisodes(dates, r, top = 5) {
    let w = 1, peak = 1, peakDate = dates[0], cur = null; const eps = [];
    r.forEach((x, i) => {
      w *= 1 + x;
      if (w >= peak) { if (cur) { cur.recovery = dates[i]; eps.push(cur); cur = null; } peak = w; peakDate = dates[i]; return; }
      const dd = w / peak - 1;
      if (!cur) cur = { start: peakDate, trough: dates[i], depth: dd, recovery: null };
      if (dd < cur.depth) { cur.depth = dd; cur.trough = dates[i]; }
    });
    if (cur) eps.push(cur);
    return eps.sort((a, b) => a.depth - b.depth).slice(0, top);
  }

  function monthly(dates, r) {
    const m = new Map();
    dates.forEach((d, i) => { const k = d.slice(0, 7); m.set(k, (m.get(k) ?? 1) * (1 + r[i])); });
    return new Map([...m].map(([k, v]) => [k, v - 1]));
  }

  function rolling(dates, a, b, win, fn) {
    const x = [], y = [];
    for (let i = win - 1; i < a.length; i++) { x.push(dates[i]); y.push(fn(a.slice(i - win + 1, i + 1), b && b.slice(i - win + 1, i + 1))); }
    return { x, y };
  }

  function riskModel(win) {
    const wk = D.weekly; const syms = Object.keys(D.series.weights).filter(s => wk.assets[s]);
    if (!syms.length) return null;
    let start = rangeStart(wk.dates[wk.dates.length - 1], win);
    let idx = wk.dates.map((d, i) => (d > start ? i : -1)).filter(i => i >= 0);
    if (idx.length < 13) idx = wk.dates.map((d, i) => i);
    const X = syms.map(s => idx.map(i => (ok(wk.assets[s][i]) ? wk.assets[s][i] : 0)));
    const w = syms.map(s => D.series.weights[s]);
    const n = syms.length;
    const C = X.map(a => X.map(b => cov(a, b) * 52));
    const Cw = C.map(row => sum(row.map((c, j) => c * w[j])));
    const pv = Math.sqrt(sum(w.map((wi, i) => wi * Cw[i])));
    const vols = C.map((row, i) => Math.sqrt(row[i]));
    const corr = C.map((row, i) => row.map((c, j) => c / (vols[i] * vols[j])));
    const rows = syms.map((s, i) => ({ sym: s, w: w[i], vol: vols[i], mcr: Cw[i] / pv, share: w[i] * Cw[i] / pv / pv }));
    return { syms, rows, corr, portVol: pv, divRatio: sum(w.map((wi, i) => wi * vols[i])) / pv, weeks: idx.length, n };
  }

  // ------------------------------------------------------------------ charts
  const cssv = v => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  const FONT_UI = 'Archivo, system-ui, -apple-system, "Segoe UI", sans-serif';
  const REDUCED = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let themeMemo = null;
  const themeReset = () => { themeMemo = null; };
  function T() {
    return themeMemo || (themeMemo = {
      ink: cssv('--ink'), ink2: cssv('--ink2'), mut: cssv('--mut'), grid: cssv('--grid'), axis: cssv('--axis'), card: cssv('--card'),
      card2: cssv('--card2'), line: cssv('--line'), pos: cssv('--pos'), neg: cssv('--neg'),
      brand: cssv('--brand'), gold: cssv('--gold'), heroA: cssv('--hero-a'), heroB: cssv('--hero-b'),
      s: ['--s1', '--s2', '--s3', '--s4', '--s5', '--s6', '--s7', '--s8'].map(cssv),
      divNeg: cssv('--div-neg'), divMid: cssv('--div-mid'), divPos: cssv('--div-pos'),
      seq: ['--seq1', '--seq2', '--seq3', '--seq4', '--seq5'].map(cssv),
    });
  }
  const rgba = (hex, a) => { const h = hex.replace('#', ''); const n = parseInt(h.length === 3 ? h.split('').map(c => c + c).join('') : h, 16); return `rgba(${n >> 16 & 255},${n >> 8 & 255},${n & 255},${a})`; };
  const divScale = t => [[0, t.divNeg], [0.5, t.divMid], [1, t.divPos]];
  const seqScale = t => t.seq.map((c, i) => [i / (t.seq.length - 1), c]);

  function layout(extra = {}) {
    const t = T();
    const axis = { gridcolor: t.grid, linecolor: t.axis, zeroline: false, tickfont: { color: t.mut, size: 11, family: FONT_UI }, automargin: true, title: { font: { color: t.mut, size: 11 } } };
    const base = {
      margin: { l: 8, r: 12, t: 8, b: 8 }, paper_bgcolor: 'rgba(0,0,0,0)', plot_bgcolor: 'rgba(0,0,0,0)',
      font: { family: FONT_UI, size: 12, color: t.ink2 },
      xaxis: { ...axis }, yaxis: { ...axis }, showlegend: false,
      ...(matchMedia('(pointer: coarse)').matches && !extra.geo ? { dragmode: false } : {}), // on a phone, a swipe scrolls the page
      legend: { orientation: 'h', x: 0, y: 1.02, yanchor: 'bottom', font: { color: t.ink2, size: 12 }, bgcolor: 'rgba(0,0,0,0)' },
      hoverlabel: { bgcolor: t.card, bordercolor: t.line, font: { color: t.ink, size: 12.5, family: FONT_UI }, namelength: -1 }, hovermode: 'closest',
    };
    // charts that read along time get a crosshair
    const xHover = /^x/.test(String(extra.hovermode || ''));
    if (xHover) Object.assign(base.xaxis, { showspikes: true, spikemode: 'across', spikesnap: 'cursor', spikethickness: 1, spikedash: 'dot', spikecolor: t.mut });
    for (const [k, v] of Object.entries(extra)) {
      if (/^[xy]axis\d*$/.test(k)) base[k] = { ...axis, ...(xHover && k === 'xaxis' ? base.xaxis : {}), ...v };
      else base[k] = v;
    }
    return base;
  }
  let plotlyLoad = null;
  function loadPlotly() {
    if (window.Plotly) return Promise.resolve();
    return plotlyLoad || (plotlyLoad = new Promise((res, rej) => { const el = document.createElement('script'); el.src = window.__CFG__.plotly; el.onload = res; el.onerror = () => { plotlyLoad = null; el.remove(); rej(new Error('chart library')); }; document.head.appendChild(el); }));
  }
  // plot() only notes what to draw. Charts on screen are drawn before the next paint, the rest when you scroll near them.
  const jobs = new Set(); let flushing = 0; let together = false;
  const near = IN_WORKER || !window.IntersectionObserver ? null : new IntersectionObserver(es => { es.forEach(e => { if (e.isIntersecting) { near.unobserve(e.target); jobs.add(e.target); } }); if (jobs.size) queueFlush(); }, { rootMargin: '500px 0px' });
  function plot(id, traces, lay, cfg = {}) {
    if (IN_WORKER) return;
    const el = typeof id === 'string' ? document.getElementById(id) : id; if (!el) return;
    el._job = [traces, lay, cfg];
    if (!el.on) { el._evq = []; el.on = (n, f) => { el._evq.push([n, f]); }; } // handlers set before the chart exists
    jobs.add(el); queueFlush();
  }
  function queueFlush() { if (!flushing) flushing = requestAnimationFrame(flushPlots); }
  function drawNow(el) {
    const job = el._job; if (!job || !el.isConnected) return; el._job = null; const q = el._evq; el._evq = null;
    Plotly.react(el, job[0], job[1], { displayModeBar: false, responsive: true, scrollZoom: false, ...(window.__CFG__.topo ? { topojsonURL: window.__CFG__.topo } : {}), ...job[2] });
    if (q) q.forEach(([n, f]) => el.on(n, f));
    el.classList.add('drawn'); zoomControls(el);
  }
  function flushPlots() {
    flushing = 0; const all = [...jobs]; jobs.clear(); if (!all.length) return;
    const now = []; all.forEach(el => { if (!el.isConnected || !el._job) return; const r = el.getBoundingClientRect(); if (!near || (r.width && r.bottom > -80 && r.top < innerHeight + 80)) now.push(el); else near.observe(el); });
    if (!now.length) return;
    if (!window.Plotly) { loadPlotly().then(() => { now.forEach(el => jobs.add(el)); queueFlush(); }, () => now.forEach(el => { el.innerHTML = '<p class="mut">The chart library could not be loaded.</p>'; })); return; }
    // after a setting change everything on screen updates in one go; on a new page one chart per frame keeps it responsive
    const take = together ? now : now.slice(0, 1); take.forEach(el => { try { drawNow(el); } catch (e) { console.error(e); } });
    now.slice(take.length).forEach(el => jobs.add(el)); if (jobs.size) queueFlush(); else together = false;
  }
  // Dragging over a chart zooms in. Show how to get back, and give the map buttons instead of hijacking the scroll wheel.
  function zoomControls(el) {
    const full = el._fullLayout; if (!full || !el.on) return;
    const geo = !!full.geo && traceIsGeo(el);
    if (!el._zoomed) { // remember the starting view
      const home = {};
      if (geo) { const g = full.geo; Object.assign(home, { 'geo.projection.scale': g.projection.scale, 'geo.projection.rotation.lon': g.projection.rotation.lon, 'geo.center.lon': g.center.lon, 'geo.center.lat': g.center.lat }); }
      else Object.keys(full).filter(k => /^[xy]axis\d*$/.test(k)).forEach(k => { if (full[k].autorange) home[k + '.autorange'] = true; else home[k + '.range'] = [...full[k].range]; });
      el._home = home;
    }
    if (el._zoomBound) { drawZoom(el, geo); return; }
    el._zoomBound = true;
    el.on('plotly_relayout', ev => {
      if (el._resetting || !Object.keys(ev || {}).some(k => /range|^geo\./.test(k))) return;
      el._zoomed = !Object.keys(ev).every(k => /autorange|showspikes/.test(k)); drawZoom(el, geo);
    });
    drawZoom(el, geo);
  }
  const traceIsGeo = el => (el.data || []).some(d => /geo|choropleth/.test(d.type));
  function drawZoom(el, geo) {
    let z = el.querySelector(':scope > .zoom'); if (!z) { z = document.createElement('div'); z.className = 'zoom'; el.appendChild(z); }
    z.innerHTML = `${geo ? '<button data-z="in" aria-label="Zoom in">+</button><button data-z="out" aria-label="Zoom out">−</button>' : ''}${el._zoomed ? '<button data-z="home">Reset zoom</button>' : ''}`;
    z.onclick = async e => {
      const b = e.target.closest('button'); if (!b) return; const a = b.dataset.z; el._resetting = true;
      try {
        if (a === 'home') { await Plotly.relayout(el, el._home); el._zoomed = false; }
        else { const base = el._home['geo.projection.scale'], s = Math.min(base * 12, Math.max(base, el._fullLayout.geo.projection.scale * (a === 'in' ? 1.6 : 1 / 1.6))); if (s <= base * 1.01) await Plotly.relayout(el, el._home); else await Plotly.relayout(el, { 'geo.projection.scale': s }); el._zoomed = s > base * 1.01; }
      } finally { el._resetting = false; }
      drawZoom(el, geo);
    };
  }
  function purge(root) { $$('.chart, .ag-plot', root).forEach(el => { el._job = null; jobs.delete(el); if (near) near.unobserve(el); }); if (window.Plotly) $$('.js-plotly-plot', root).forEach(el => Plotly.purge(el)); }

  function spark(values, w = 90, h = 26) {
    const v = (values || []).filter(ok); if (v.length < 2) return '';
    const mn = Math.min(...v), mx = Math.max(...v), rg = mx - mn || 1;
    const pts = v.map((x, i) => `${(i / (v.length - 1) * w).toFixed(1)},${(h - 2 - (x - mn) / rg * (h - 4)).toFixed(1)}`).join(' ');
    const col = v[v.length - 1] >= v[0] ? 'var(--pos)' : 'var(--neg)';
    return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true"><polyline points="${pts}" fill="none" stroke="${col}" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
  }

  // ------------------------------------------------------------------ small HTML builders
  const card = (title, body, sub = '', extra = '') => `<div class="card ${extra}">${title || sub ? `<div class="card-h"><div class="card-t">${title}</div>${sub ? `<div class="card-s">${sub}</div>` : ''}</div>` : ''}${body}</div>`;
  const kpi = (label, value, subtext = '', cls = '', extraCls = '', sparkHtml = '') => `<div class="kpi ${extraCls}"><div class="tl"><span>${label}</span></div><div class="tv ${cls}">${value}</div><div class="ts">${subtext}</div>${sparkHtml ? `<div class="spark">${sparkHtml}</div>` : ''}</div>`;
  const seg = (name, options, current) => `<div class="seg" role="group" data-seg="${name}">${options.map(([v, l]) => `<button data-v="${esc(v)}" aria-pressed="${String(v) === String(current)}" class="${String(v) === String(current) ? 'on' : ''}">${l}</button>`).join('')}</div>`;
  const chart = (id, h) => `<div class="chart" id="${id}" style="height:${h}px"></div>`;
  function bindSegs(root, handlers) {
    $$('[data-seg]', root).forEach(el => el.addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      const name = el.dataset.seg; const v = b.dataset.v;
      $$('button', el).forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', x === b); }); slideThumb(el);
      if (handlers[name]) handlers[name](isNaN(+v) ? v : +v);
    }));
  }
  // the marker behind the chosen option slides from where it was, also when the page is drawn again
  const thumbAt = {};
  function slideThumb(el) {
    const on = el.querySelector('button.on'); let i = el.querySelector('i.thumb'); if (!on) { if (i) i.remove(); return; }
    const to = { x: on.offsetLeft, y: on.offsetTop, w: on.offsetWidth, h: on.offsetHeight }; if (!to.w) return;
    if (!i) { i = document.createElement('i'); i.className = 'thumb'; el.prepend(i); el.classList.add('th'); }
    const from = thumbAt[el.dataset.seg]; thumbAt[el.dataset.seg] = to;
    Object.assign(i.style, { width: to.w + 'px', height: to.h + 'px', transform: `translate(${to.x}px, ${to.y}px)` });
    if (from && !REDUCED && (from.x !== to.x || from.w !== to.w || from.y !== to.y)) i.animate([{ transform: `translate(${from.x}px, ${from.y}px)`, width: from.w + 'px' }, { transform: `translate(${to.x}px, ${to.y}px)`, width: to.w + 'px' }], { duration: 260, easing: 'cubic-bezier(.2,.8,.2,1)' });
  }
  function miniBars(entries, max, fmt = x => F.pct(x)) {
    const m = max || Math.max(...entries.map(e => e[1]), 1e-9);
    return `<div class="mini-bars">${entries.map(([k, v]) => `<div class="row"><div class="ink2" title="${esc(k)}" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(k)}</div><div class="track"><div class="fill" style="width:${Math.max(0, v / m * 100).toFixed(1)}%"></div></div><div class="num" style="text-align:right">${fmt(v)}</div></div>`).join('')}</div>`;
  }
  const benchName = () => S.bench || D.meta.default_benchmark;
  const holdingBySym = sym => D.holdings.find(h => h.symbol === sym);
  const shortOf = sym => (holdingBySym(sym) || {}).short || sym;

/*__VIZ__*/
  // ------------------------------------------------------------------ TRADES: your trade plan, month by month
  // The plan lives in data/trade_plan.json (written by you or the research agent); targets in config.toml [rebalance].
  const addMonth = (m, k) => { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo - 1 + k, 1)).toISOString().slice(0, 7); };
  const monthEnd = m => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).toISOString().slice(0, 10);
  let planMemo = null;
  function planModel() {
    const P = D && D.plan; if (!P) return null;
    const key = [D.meta.generated, P.updated, S.savGrowth, S.bufMonths].join('|');
    if (planMemo && planMemo.key === key) return planMemo.v;
    const today = iso(new Date()); const cur = today.slice(0, 7);
    const one = P.one_off || [], rec = P.recurring || [];
    const firsts = [...one.map(x => x.month), ...rec.map(x => x.from_month)].filter(Boolean).sort();
    const start = firsts.length && firsts[0] > cur ? firsts[0] : cur;   // the first plan month that isn't over
    const months = Array.from({ length: 12 }, (_, k) => addMonth(start, k));
    const rules = Object.fromEntries((D.rebalance || []).map(r => [r.ticker, r]));
    const groups = Object.fromEntries((D.rebalance_groups || []).map(g => [g.id, g]));
    const held = Object.fromEntries(D.holdings.map(h => [h.ticker, h]));
    const created = String(P.updated || '').slice(0, 10) || today;
    const fills = (D.activity && D.activity.trades) || [];
    const filled = (t, lo, hi) => { const side = t.action === 'buy' ? 'BUY' : 'SELL'; const f = fills.filter(x => x.ticker === t.ticker && x.side === side && x.date >= lo && x.date <= hi); return { value: sum(f.map(x => x.value || 0)), n: f.length, last: f.length ? f.map(x => x.date).sort().pop() : null }; };
    const isBond = tk => { const g = groups[(rules[tk] || {}).group]; return !!g && /bond/i.test(g.id + ' ' + g.name); };
    const monthlyCap = tk => { const r = rules[tk]; const g = r && groups[r.group]; if (!g || !ok(g.monthly_budget)) return Infinity; const ts = sum(g.members.map(m => (rules[m] || {}).target || 0)); return g.monthly_budget * (ts ? r.target / ts : 1 / g.members.length); };
    const priceOf = tk => { const h = held[tk]; if (h && h.quantity) return h.value / h.quantity; const r = rules[tk]; return r && ok(r.price) && (r.currency === 'EUR' || !r.currency) ? r.price : NaN; };
    const nameOf = t => (held[t.ticker] || {}).short || t.name || t.ticker;
    const symOf = t => (held[t.ticker] || {}).symbol || t.symbol || (rules[t.ticker] || {}).symbol || '';
    const tradesFor = (m, k) => [
      ...one.filter(x => x.month === m || (k === 0 && x.month < m)).map(x => ({ ...x, kind: x.month < m ? 'overdue' : 'one-off' })),
      ...rec.filter(x => x.from_month <= m && (!x.to_month || m <= x.to_month)).map(x => ({ ...x, kind: 'monthly' })),
    ];
    // projection: savings rise S.savGrowth a month; buys come from savings; sale proceeds and leftover savings first
    // refill the cash buffer, the rest goes to equities (the Next-trades framework); then a month of growth
    const A = P.assumptions || {};
    const eqR = ok(A.equity_return) ? A.equity_return : 0.06, bdR = ok(A.bond_return) ? A.bond_return : 0.03;
    const re = (1 + eqR) ** (1 / 12) - 1, rb = (1 + bdR) ** (1 / 12) - 1;
    const cp = cashPlan(); const save0 = ok(cp.saving) ? Math.max(0, cp.saving) : 1500;
    const tickers = [...new Set([...Object.keys(rules), ...one.map(x => x.ticker), ...rec.map(x => x.ticker)].filter(Boolean))];
    const val = Object.fromEntries(tickers.map(tk => [tk, (held[tk] || {}).value || 0]));
    let rest = D.account.invested - sum(Object.values(val)); let cash = D.account.cash; const buffer = cp.buffer || 0;
    const cols = [...new Set([...one, ...rec].filter(x => x.action !== 'cash' && x.ticker).map(x => x.ticker))];
    const tracks = [
      ...Object.values(groups).map(g => ({ id: 'g:' + g.id, label: g.name, members: g.members, target: g.target, low: g.low, high: g.high })),
      ...Object.values(rules).filter(r => !r.group && cols.includes(r.ticker)).map(r => ({ id: r.ticker, label: (held[r.ticker] || {}).short || r.name, members: [r.ticker], target: r.target, low: r.low, high: r.high })),
    ];
    const rows = months.map((m, k) => {
      const saving = save0 + S.savGrowth * k; const inv0 = rest + sum(Object.values(val));
      const items = tradesFor(m, k).map(t => {
        let amt = t.amount_eur || 0; const r = rules[t.ticker];
        if (t.use_rule_amount && r) {
          if (k === 0) amt = r.status === 'in band' || (t.action === 'sell') !== (r.trade_value < 0) ? 0 : Math.abs(r.trade_value);
          else {
            const w = val[t.ticker] / inv0; const need = r.target * inv0 - val[t.ticker];
            amt = w >= r.low && w <= r.high ? 0 : t.action === 'sell' ? Math.max(0, -need) : Math.min(Math.max(0, need), monthlyCap(t.ticker));
          }
        }
        let status = 'planned', done = null;
        if (k === 0 && t.action !== 'cash') {
          const lo = t.kind === 'monthly' ? m + '-01' : (created < m + '-01' ? created : m + '-01');
          done = filled(t, lo, t.kind === 'overdue' ? today : monthEnd(m));
          status = done.n && done.value >= 0.9 * amt ? 'done' : done.n ? 'part' : !amt && t.use_rule_amount ? 'nothing' : t.kind === 'overdue' ? 'overdue' : 'todo';
        }
        return { ...t, amount: amt, status, done, name: nameOf(t), symbol: symOf(t), price: priceOf(t.ticker), w0: t.ticker && inv0 ? (val[t.ticker] || 0) / inv0 : NaN };
      });
      let buys = 0, sells = 0, kept = 0; const cell = {};
      items.forEach(t => {
        if (t.action === 'cash') { kept += t.amount; return; }
        const a = t.action === 'sell' ? -Math.min(t.amount, val[t.ticker] || 0) : t.amount;
        val[t.ticker] = (val[t.ticker] || 0) + a; cell[t.ticker] = (cell[t.ticker] || 0) + a;
        if (a < 0) sells -= a; else buys += a;
      });
      const avail = saving - buys - kept + sells;
      const toCash = avail > 0 ? Math.max(0, Math.min(avail, buffer - cash)) : avail; cash += toCash + kept;
      const toEq = Math.max(0, avail - Math.max(0, toCash));
      rest += toEq;
      const inv = rest + sum(Object.values(val));
      items.forEach(t => { if (t.ticker) t.w1 = (val[t.ticker] || 0) / inv; });
      const weights = Object.fromEntries(tracks.map(tr => [tr.id, sum(tr.members.map(x => val[x] || 0)) / inv]));
      const outRow = { month: m, k, saving, items, cell, buys, sells, kept, toCash, toEq, inv, cash, weights };
      rest *= 1 + re; tickers.forEach(tk => { val[tk] *= 1 + (isBond(tk) ? rb : re); });
      return outRow;
    });
    const v = { P, start, cur, months, rows, now: rows[0], cols, tracks, rules, groups, held, cp, save0, eqR, bdR, nameOf };
    planMemo = { key, v }; return v;
  }

  function renderTrades(el) {
    const pm = planModel(); const changes = D.changes || [];
    if (!pm) {
      el.innerHTML = `${card('No trade plan yet', `<p class="mut">The trade plan shows this month's orders and the monthly buys after it, projected month by month. Ask the research agent, e.g. <i>“Make this my trade plan on the dashboard”</i>, or write <code>data/trade_plan.json</code>.</p>`)}${rebalanceCard()}${changesCard(changes)}`;
      bindChanges(el); return;
    }
    const { P, now, rows, cols, tracks, cp } = pm;
    const pill = x => ({ buy: '<span class="pill buy">Buy</span>', sell: '<span class="pill sell">Sell</span>', cash: '<span class="pill">Keep in cash</span>' }[x.action] || '');
    const stat = x => ({
      done: `<span class="badge-s good">✓ Done ${x.done && x.done.last ? F.date(x.done.last) : ''}</span>`,
      part: `<span class="badge-s warn">Part done · ${F.money(x.done.value)}</span>`,
      todo: '<span class="badge-s info">To do</span>', overdue: '<span class="badge-s warn">Overdue</span>',
      nothing: '<span class="badge-s crit">Already in band</span>', planned: '<span class="mut">Planned</span>',
    }[x.status] || '');
    const kindTxt = x => ({ overdue: `from ${F.monthLong(x.month)}`, 'one-off': 'one-off', monthly: 'monthly' }[x.kind]);
    const isNow = pm.start === pm.cur;
    const items = now.items;
    const buyT = sum(items.filter(x => x.action === 'buy').map(x => x.amount)), sellT = sum(items.filter(x => x.action === 'sell').map(x => x.amount));
    const heldName = x => { const h = D.holdings.find(q => q.ticker === x.ticker); return h ? fullName(h) : x.name; };
    const open = items.filter(x => x.status === 'todo' || x.status === 'overdue' || x.status === 'part');
    const nowRows = items.map(x => `<tr>
        <td class="l">${pill(x)}</td>
        <td class="l"><div class="nm">${esc(heldName(x))}</div><div class="tk">${x.ticker ? esc(x.ticker) : ''}${x.symbol ? ' · ' + esc(x.symbol) : ''}${x.kind ? ' · ' + kindTxt(x) : ''}</div></td>
        <td><b>${x.amount || x.action !== 'cash' ? F.money(x.amount) : 'rest'}</b>${x.use_rule_amount ? '<div class="tk">to target, live</div>' : ''}</td>
        <td>${ok(x.price) && x.amount && x.action !== 'cash' ? '≈ ' + F.num(x.amount / x.price, x.price > 50 ? 2 : 1) : '–'}</td>
        <td>${x.ticker ? `${F.pct(x.w0, 1)} → <b>${F.pct(x.w1, 1)}</b>` : '–'}</td>
        <td class="l wrap-txt mut">${esc(x.note || '')}</td>
        <td class="l">${stat(x)}</td></tr>`).join('');
    const bufTxt = cp.spare < 0
      ? `Your ${cp.months}-month cash buffer (${F.money(cp.buffer)}) is <b>${F.money(-cp.spare)} short</b>, so sale proceeds and leftover savings fill it first.`
      : `Cash buffer covered: ${F.money(cp.buffer)} stays in cash, ${F.money(cp.investable)} above it is investable.`;
    const nowCard = card(`${isNow ? 'This month' : 'Up next'} · ${esc(F.monthLong(now.month))}`,
      `<div class="tbl-wrap"><table class="orders"><thead><tr><th class="l">Action</th><th class="l">Instrument</th><th>Amount</th><th>Shares</th><th>Weight now → after</th><th class="l">Why</th><th class="l">Status</th></tr></thead><tbody>${nowRows || '<tr><td class="l mut" colspan="7">Nothing planned this month.</td></tr>'}</tbody>
        <tfoot><tr class="tfoot"><td class="l" colspan="2">Buys ${F.money(buyT)} · sells ${F.money(sellT)}</td><td colspan="5" class="l mut">Net from savings and cash: ${F.money(buyT - sellT)} · expected savings this month ≈ ${F.money(now.saving)}</td></tr></tfoot></table></div>
       <p class="note">${bufTxt} ${P.rest_of_savings ? 'Rest of your savings: ' + esc(P.rest_of_savings) + '. ' : ''}<a href="#quant" id="tr-nt">Next trades</a> sizes the equity part. Weights are a share of invested money; “to target, live” amounts follow your band rule in config.toml. ${D.meta.new_money ? `New savings go to <b>${esc(D.meta.new_money)}</b>, so place buys there unless a sale at another broker pays for them. ` : ''}A trade is ticked off when it appears in your broker's order history${isNow ? '' : ` (counting from ${F.date(String(P.updated).slice(0, 10))})`}.</p>`,
      open.length ? `${open.length} to do` : items.length ? 'All done' : '');

    // upcoming months
    const colName = tk => esc(pm.nameOf({ ticker: tk, name: ((P.one_off || []).concat(P.recurring || []).find(x => x.ticker === tk) || {}).name }));
    const wCell = (w, tr) => { const out = w < tr.low - 1e-9 || w > tr.high + 1e-9; return `<span class="${out ? 'neg' : ''}" title="target ${F.pctT(tr.target)}, band ${F.pctT(tr.low)}–${F.pctT(tr.high)}">${F.pct(w, 1)}</span>`; };
    const firstHit = tr => { const r = rows.find(x => x.weights[tr.id] >= tr.target - 1e-9); return r ? F.monthLong(r.month) : null; };
    const colSym = tk => { const r = pm.rules[tk] || {}; const sym = (pm.held[tk] || {}).symbol || r.symbol || tk; return sym.split('.')[0].replace(/_EQ$/, ''); };
    const head = `<tr><th class="l">Month</th>${cols.map(tk => `<th title="${colName(tk)} (${esc(tk)})">${esc(colSym(tk))}</th>`).join('')}<th title="Leftover savings and sale proceeds: first to the cash buffer, then equities via Next trades">To cash buffer</th><th>Rest → equities</th>${tracks.map(tr => `<th title="Projected weight after the month's trades">${esc(tr.label)} <span class="tk">${F.pctT(tr.target)}</span></th>`).join('')}<th class="l">Status</th></tr>`;
    const body = rows.map(r => {
      const st = r.k === 0 ? (r.items.length && r.items.every(x => x.status === 'done' || x.status === 'nothing' || x.action === 'cash') ? '<span class="badge-s good">✓ Done</span>' : r.items.length ? `<span class="badge-s info">${isNow ? 'This month' : 'Next'}</span>` : '') : '<span class="mut">Planned</span>';
      return `<tr${r.k === 0 ? ' class="sel"' : ''}><td class="l"><b>${esc(F.month(r.month))}</b></td>
        ${cols.map(tk => { const v = r.cell[tk]; return `<td class="${v < 0 ? 'neg' : ''}">${v ? (v > 0 ? '+' : '−') + F.money(Math.abs(v)) : '<span class="mut">–</span>'}</td>`; }).join('')}
        <td class="mut">${r.toCash > 0.5 ? F.money(r.toCash) : '–'}</td><td>${F.money(r.toEq)}</td>
        ${tracks.map(tr => `<td>${wCell(r.weights[tr.id], tr)}</td>`).join('')}<td class="l">${st}</td></tr>`;
    }).join('');
    const hits = tracks.map(tr => {
      const w0 = rows[0].weights[tr.id]; const name = `<b>${esc(tr.label)}</b>`;
      const out = rows.find(r => r.weights[tr.id] < tr.low - 1e-9 || r.weights[tr.id] > tr.high + 1e-9);
      if (tr.id.startsWith('g:') ? w0 < tr.target - 1e-9 : w0 < tr.low - 1e-9) { const h = firstHit(tr); return `${name} reaches its ${F.pctT(tr.target)} target ${h ? 'around ' + esc(h) : 'after the next 12 months at this pace'}`; }
      return `${name} ${out ? `stays inside its ${F.pctT(tr.low)}–${F.pctT(tr.high)} band until about ${esc(F.monthLong(addMonth(out.month, -1)))}, then drops below it as your savings grow the rest (it is then topped back up to ${F.pctT(tr.target)})` : `stays inside its ${F.pctT(tr.low)}–${F.pctT(tr.high)} band`}`;
    });
    const monthsCard = card('Upcoming months', `<div class="tbl-wrap"><table class="plan-months"><thead>${head}</thead><tbody>${body}</tbody></table></div>
      <p class="note">${hits.join(' · ')}. Projection: savings ≈ ${F.money(pm.save0)} a month (your average) rising ${F.money(S.savGrowth)} each month; equities ${F.pct(pm.eqR, 0)} a year, bonds ${F.pct(pm.bdR, 0)}; red = outside the band. An estimate to plan with, not a forecast.</p>`,
      'Planned trades per month and the weights they lead to');

    const sumCard = card(esc(P.title || 'Trade plan'), `${P.summary ? `<p style="margin-top:0">${esc(P.summary)}</p>` : ''}${(P.watch || []).length ? `<div class="card-s" style="margin:8px 0 4px">What to watch</div><ul class="insights">${P.watch.map(w => `<li><span class="badge info">i</span><span>${esc(w)}</span></li>`).join('')}</ul>` : ''}
      <p class="note">${P.source === 'agent' ? 'Set by the research agent' : 'Set'} ${F.date(String(P.updated).slice(0, 10))}. ${LIVE ? 'Ask the agent to change it (Agent tab), or undo it in the list of changes.' : ''}</p>`);

    el.innerHTML = `${nowCard}<div class="gap"></div>${monthsCard}<div class="gap"></div><div class="grid g-main">${sumCard}${changesCard(changes)}</div><div class="gap"></div>${rebalanceCard()}`;
    bindChanges(el);
  }

  // labels for a bubble chart: biggest bubbles first, leaving out any label that would sit on top of another
  function spread(x, y, label, size, w = 480, h = 420) {
    const rng = a => { const lo = Math.min(...a), hi = Math.max(...a); return v => (v - lo) / (hi - lo || 1); };
    const fx = rng(x), fy = rng(y), taken = [], out = label.map(() => '');
    label.map((_, i) => i).sort((a, b) => size[b] - size[a]).forEach(i => {
      const half = label[i].length * 3 + 5, cx = fx(x[i]) * w, cy = fy(y[i]) * h;
      if (taken.some(q => Math.abs(q.cx - cx) < q.half + half && Math.abs(q.cy - cy) < 18)) return;
      taken.push({ cx, cy, half }); out[i] = label[i];
    });
    return out;
  }

  function changesCard(changes) {
    if (!LIVE) return card('Changes', '<p class="mut">Changes made by the research agent, with undo, are listed in the live dashboard.</p>');
    const rows = (changes || []).slice(0, 12).map(c => `<li><span class="badge ${c.undone ? '' : c.kind === 'undo' ? 'warn' : 'info'}">${c.kind === 'plan' ? 'P' : c.kind === 'undo' ? '↶' : 'T'}</span><span>
        <b>${esc(c.summary)}</b>${c.undone ? ' <span class="mut">(undone)</span>' : ''}<br><span class="tk">${esc(F.date(c.at))} ${esc(String(c.at).slice(11, 16))} · ${c.source === 'agent' ? 'agent' : 'you'} · ${esc(c.file)}</span>
        ${c.reason ? `<div class="mut wrap-txt" style="font-size:12px">${esc(c.reason)}</div>` : ''}
        ${!c.undone && c.kind !== 'undo' ? `<button class="btn ghost" data-undo="${esc(c.id)}" style="height:26px;margin-top:4px;font-size:12px">Undo</button>` : ''}</span></li>`);
    return card('Changes to targets and plan', rows.length ? `<ul class="insights">${rows.slice(0, 3).join('')}</ul>${rows.length > 3 ? `<details class="older"><summary>${rows.length - 3} earlier changes</summary><ul class="insights">${rows.slice(3).join('')}</ul></details>` : ''}` : '<p class="mut">No changes yet. When the agent changes a target or the plan it shows up here, with an undo button.</p>',
      'Every change is backed up first (data/agent/backups)');
  }
  function bindChanges(el) {
    $$('[data-undo]', el).forEach(b => b.addEventListener('click', async () => {
      b.disabled = true;
      try {
        const r = await fetch('/api/changes/undo', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'dashboard' }, body: JSON.stringify({ id: b.dataset.undo }) });
        const d = await r.json();
        if (d.error) { toast('Undo failed: ' + d.error, true); b.disabled = false; return; }
        toast(d.refresh ? 'Undone · refreshing the dashboard…' : 'Undone');
        await afterPlanChange(!!d.refresh);
      } catch (e) { toast('Could not reach the dashboard server.', true); b.disabled = false; }
    }));
    const nt = $('#tr-nt', el); if (nt) nt.addEventListener('click', () => { S.qView = 'plan'; store.set('qView', 'plan'); });
  }
  // the plan and change log are read live, so agent edits show without a full refresh; target edits need a rebuild
  async function loadPlan() {
    if (!LIVE || !D) return;
    try { const r = await (await fetch('/api/plan', { cache: 'no-store' })).json(); D.plan = r.plan; D.changes = r.changes; planMemo = null; } catch (e) { /* server offline */ }
  }
  async function afterPlanChange(targets) {
    await loadPlan();
    if (targets) { setRefreshing(true, 'Applying new targets…'); try { const st = await pollUntilDone(); if (!st.error) await loadReport(); } finally { setRefreshing(false); } }
    dataVer++; navBadges(); if (['overview', 'trades', 'holdings'].includes(S.tab)) render();
  }

  function effectiveN() { const w = D.holdings.map(h => h.weight); const hhi = sum(w.map(x => x * x)); return hhi ? 1 / hhi : NaN; }

  function insights() {
    const out = []; const a = D.account;
const off = (D.rebalance || []).filter(r => r.status !== 'in band'); const over = off.filter(r => r.status === 'above band'), under = off.filter(r => r.status !== 'above band'); const names = L => L.map(r => esc(String(r.name).replace(/\s*\((Acc|Dist)\)\s*$/i, ''))).join(', ');
    if (off.length) out.push(['warn', `<b>${off.length} of your ${D.rebalance.length} targets are outside their band.</b> ${over.length ? `Too much: ${names(over)}. ` : ''}${under.length ? `Too little: ${names(under)}. ` : ''}<a href="#trades">See the orders</a>`]);
    const cashShare = a.cash / a.total_value;
    if (cashShare > 0.25) out.push(['info', `<b>${F.pct(cashShare, 0)} of the account is cash</b> (${F.money(a.cash)}), which earned ${F.money(a.income_12m?.interest)} interest in the last 12 months.`]);
    const rm = riskModel('3Y');
    if (rm) {
      const hot = rm.rows.filter(r => r.share > 0.1 && r.share / r.w > 1.4).sort((x, y) => y.share - x.share)[0];
      if (hot) out.push(['warn', `<b>${esc(shortOf(hot.sym))}</b> is ${F.pct(hot.w, 0)} of holdings but drives <b>${F.pct(hot.share, 0)} of portfolio risk</b>.`]);
    }
    const sl = slice('holdings', '1Y'); const m = metrics(sl.r, sl.b);
    if (m && m.beta > 1.15) out.push(['warn', `Holdings move <b>${F.num(m.beta)}×</b> the ${esc(benchName())} (1-year beta): a 10% market fall would cost about ${F.money(0.1 * m.beta * a.invested)}.`]);
    if (m && m.beta < 0.85) out.push(['info', `Holdings are defensive versus the ${esc(benchName())} (beta ${F.num(m.beta)}).`]);
    const cs = D.country_summary || {};
    if (cs.em_weight > 0.25) out.push(['info', `<b>${F.pct(cs.em_weight, 0)}</b> of holdings sit in countries with a country risk premium above 2% (exposure-weighted premium ${F.pct(cs.weighted_crp, 2)}).`]);
    const ff = D.factors.models['FF5 + Momentum'];
    if (ff) {
      const sig = Object.entries(ff.t_stats).filter(([f, tv]) => f !== 'Mkt-RF' && Math.abs(tv) > 2);
      if (sig.length) out.push(['info', 'Significant factor tilts: ' + sig.map(([f]) => `<b>${esc(D.factors.labels[f].split(' (')[0])} ${F.num(ff.loadings[f], 2, true)}</b>`).join(', ') + '.']);
      else out.push(['good', `No significant style tilts beyond the market (R² ${F.num(ff.r2)}).`]);
    }
    const big = [...D.holdings].sort((x, y) => y.weight - x.weight)[0];
    if (big && big.weight > 0.2) out.push(['warn', `Largest position <b>${esc(big.short)}</b> is ${F.pct(big.weight, 0)} of holdings.`]);
    const sa = slice('account', 'YTD'), sh = slice('holdings', 'YTD');
    if (D.series.account && sa.r.length > 10) {
      const ya = compound(sa.r), yb = compound(sa.b);
      out.push([ya >= yb ? 'good' : 'info', `Account is <b>${F.pct(ya, 1, true)}</b> year-to-date (time-weighted, incl. cash) vs ${F.pct(yb, 1, true)} for the ${esc(benchName())}; the current holdings alone ${F.pct(compound(sh.r), 1, true)}.`]);
    }
    const loser = [...D.holdings].filter(h => ok(h.pnl_pct)).sort((x, y) => x.pnl_pct - y.pnl_pct)[0];
    if (loser && loser.pnl_pct < -0.1) out.push(['info', `Biggest unrealised loss: <b>${esc(loser.short)}</b> ${F.pct(loser.pnl_pct, 1, true)} (${F.money(loser.pnl, 0, true)}).`]);
    return out.slice(0, 7);
  }

  // ------------------------------------------------------------------ BROKERS
  // Every broker in use, plus the one new money should go to when it isn't connected yet
  function brokerList() {
    const a = D.account; const L = (D.brokers || []).length ? [...D.brokers] : [{ name: 'Trading 212', status: 'ok', value: a.total_value, cash: a.cash, invested: a.invested }];
    if (D.meta.new_money && !L.some(b => b.name === D.meta.new_money)) L.push({ name: D.meta.new_money, status: 'setup', value: null, cash: null, invested: null });
    return L;
  }
  const atBroker = (h, name) => (h.brokers ? h.brokers[name] : name === 'Trading 212' ? h : null) || null;
  // a holding as one broker sees it; weights stay a share of all holdings together
  function brokerRow(h, name) {
    const p = atBroker(h, name); if (!p) return null;
    const f = h.value ? p.value / h.value : 0;
    return { ...h, quantity: p.quantity, value: p.value, cost: p.cost, pnl: p.pnl, avg_price: p.avg_price, pnl_pct: p.cost ? p.pnl / p.cost : NaN,
      weight: h.weight * f, day_pl: ok(h.day_pl) ? h.day_pl * f : h.day_pl, risk_share: ok(h.risk_share) ? h.risk_share * f : h.risk_share };
  }
  function brokersCard() {
    const L = brokerList(); if (L.length < 2) return '';
    const t = T(); const total = sum(L.map(b => b.value || 0)); const nm = D.meta.new_money;
    const status = b => ({
      ok: '<span class="badge-s good">Up to date</span>', saved: `<span class="badge-s warn">Positions of ${F.date(b.as_of)}</span>`,
      missing: '<span class="badge-s warn">Sign-in needed</span>', setup: '<span class="badge-s info">Not connected yet</span>',
    }[b.status] || '');
    const big = [...L].filter(b => ok(b.value)).sort((x, y) => y.value - x.value)[0];
    const setup = L.some(b => b.status === 'setup' && b.name === 'Saxo') ? (D.meta.saxo_env === 'sim'
      ? ' The Saxo keys in use are for its simulation (play money), so your real account is not included. It needs a live app from developer.saxo.' : ' Your Saxo account is not set up in the dashboard yet.') : '';
    return card('Your money by broker', `<div style="display:flex;gap:2px;height:12px;border-radius:6px;overflow:hidden;background:var(--card2);margin-bottom:10px" aria-hidden="true">${L.map((b, i) => (b.value > 0 ? `<i style="flex:${b.value / total};background:${t.s[i]}"></i>` : '')).join('')}</div>
      <div class="tbl-wrap"><table><thead><tr><th class="l">Broker</th><th>Value</th><th>Share</th><th>Holdings</th><th>Cash</th><th>Positions</th><th class="l">Status</th></tr></thead><tbody>${L.map((b, i) => `<tr class="click" data-broker="${esc(b.name)}">
        <td class="l"><i style="display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:8px;background:${t.s[i]}"></i><b>${esc(b.name)}</b>${b.name === nm ? ' <span class="pill buy">New money</span>' : ''}</td>
        <td>${ok(b.value) ? F.money(b.value) : '–'}</td><td>${ok(b.value) ? F.pct(b.value / total) : '–'}</td><td>${ok(b.invested) ? F.money(b.invested) : '–'}</td><td>${ok(b.cash) ? F.money(b.cash) : '–'}</td>
        <td>${ok(b.value) ? D.holdings.filter(h => atBroker(h, b.name)).length : '–'}</td><td class="l">${status(b)}</td></tr>`).join('')}</tbody></table></div>
      <p class="note">${big && total ? `${esc(big.name)} holds ${F.pct(big.value / total, 0)} of the money shown here.` : ''}${nm ? ` New savings go to ${esc(nm)}.` : ''}${setup}</p>`, 'Click a broker to see its positions');
  }

  // ------------------------------------------------------------------ HOLDINGS
  const H_VIEWS = {
    overview: [
      ['value', 'Value', h => F.money(h.value)], ['weight', 'Weight', h => `${F.pct(h.weight)}<span class="wbar" style="width:${(h.weight * 120).toFixed(0)}px"></span>`],
      ['day_ret', 'Session', h => `<span class="${tone(h.day_ret)}">${F.pct(h.day_ret, 2, true)}</span>`],
      ['day_pl', 'Session €', h => `<span class="${toneM(h.day_pl)}">${F.money(h.day_pl, 0, true)}</span>`],
      ['pnl', 'Unrealised', h => `<span class="${toneM(h.pnl)}">${F.money(h.pnl, 0, true)}</span>`],
      ['pnl_pct', 'P/L %', h => `<span class="${tone(h.pnl_pct)}">${F.pct(h.pnl_pct, 1, true)}</span>`],
      ['spark', '90 days', h => spark(h.spark), true],
    ],
    returns: [
      ['ret_1m', '1M', h => `<span class="${tone(h.ret_1m)}">${F.pct(h.ret_1m, 1, true)}</span>`],
      ['ret_ytd', 'YTD', h => `<span class="${tone(h.ret_ytd)}">${F.pct(h.ret_ytd, 1, true)}</span>`],
      ['ret_1y', '1Y', h => `<span class="${tone(h.ret_1y)}">${F.pct(h.ret_1y, 1, true)}</span>`],
      ['vol_1y', 'Volatility', h => F.pct(h.vol_1y)], ['max_dd_1y', 'Max DD 1Y', h => F.pct(h.max_dd_1y)],
      ['beta', 'Beta', h => F.num(h.beta)], ['risk_share', 'Share of risk', h => F.pct(h.risk_share)],
    ],
    details: [
      ['quantity', 'Quantity', h => F.qty(h.quantity)], ['avg_price', 'Avg price', h => F.num(h.avg_price, 2) + ' <span class="tk">' + esc(h.currency) + '</span>'],
      ['current_price', 'Price', h => F.num(h.current_price, 2)], ['cost', 'Cost', h => F.money(h.cost)],
      ['country_label', 'Country', h => esc(h.country_label), false, 'l'], ['top_sector', 'Main sector', h => esc(h.top_sector), false, 'l'],
      ['realised', 'Realised', h => `<span class="${toneM(h.realised)}">${F.money(h.realised, 0, true)}</span>`], ['trades', 'Trades', h => h.trades ?? '–'],
    ],
  };

  function renderHoldings(el) {
    const BL = brokerList(); const multi = BL.length > 1;
    if (!BL.some(b => b.name === S.hBroker)) S.hBroker = 'all';
    const one = multi && S.hBroker !== 'all' ? BL.find(b => b.name === S.hBroker) : null;
    const split = multi && !one && S.hView !== 'returns' ? BL.filter(b => ok(b.value)) : [];
    const cols = [...H_VIEWS[S.hView]];
    const key = S.hView === 'details' ? 'quantity' : 'value';
    if (split.length > 1) cols.splice(1, 0, ...split.map(b => ['at:' + b.name, esc(b.name), h => (ok(h['at:' + b.name]) ? (key === 'value' ? F.money : F.qty)(h['at:' + b.name]) : '<span class="mut">–</span>')]));
    const base = one ? D.holdings.map(h => brokerRow(h, one.name)).filter(Boolean)
      : split.length > 1 ? D.holdings.map(h => ({ ...h, ...Object.fromEntries(split.map(b => ['at:' + b.name, (atBroker(h, b.name) || {})[key]])) })) : D.holdings;
    const q = S.hSearch.toLowerCase();
    let rows = base.filter(h => !q || (h.name + ' ' + h.ticker + ' ' + (h.symbol || '') + ' ' + (h.country_label || '')).toLowerCase().includes(q));
    const k = S.hSort.key;
    rows.sort((x, y) => {
      const a = k === 'name' ? x.short : x[k], b = k === 'name' ? y.short : y[k];
      if (typeof a === 'string' || typeof b === 'string') return S.hSort.dir * String(a ?? '').localeCompare(String(b ?? ''));
      return S.hSort.dir * ((ok(a) ? a : -1e18) - (ok(b) ? b : -1e18));
    });
    const arr = key => (S.hSort.key === key ? `<span class="arr">${S.hSort.dir > 0 ? '▲' : '▼'}</span>` : '');
    const head = `<th class="l" data-k="name">Holding${arr('name')}</th>` + cols.map(c => `<th data-k="${c[0]}" class="${c[4] || ''}">${c[1]}${c[3] ? '' : arr(c[0])}</th>`).join('');
    const body = rows.map(h => `<tr class="click" tabindex="0" data-sym="${esc(h.symbol || h.ticker)}"><td class="l"><div class="nm">${esc(fullName(h))}</div><div class="tk">${esc(h.ticker)}${h.symbol ? ' · ' + esc(h.symbol) : ''}${h.type ? ' · ' + esc(h.type) : ''}${(D.brokers || []).length > 1 && h.brokers ? ' · ' + Object.keys(h.brokers).map(esc).join(' + ') : ''}</div></td>${cols.map(c => `<td class="${c[4] || ''}">${c[2](h)}</td>`).join('')}</tr>`).join('');
    const tot = { value: sum(rows.map(h => h.value)), pnl: sum(rows.map(h => h.pnl)), day: sum(rows.map(h => h.day_pl || 0)), cost: sum(rows.map(h => h.cost)) };
    const foot = S.hView === 'overview' ? `<tr class="tfoot"><td class="l">Total holdings (${rows.length})</td><td>${F.money(tot.value)}</td>${split.length > 1 ? split.map(b => `<td>${F.money(sum(rows.map(h => h['at:' + b.name] || 0)))}</td>`).join('') : ''}<td>${F.pct(sum(rows.map(h => h.weight)))}</td><td></td><td class="${toneM(tot.day)}">${F.money(tot.day, 0, true)}</td><td class="${toneM(tot.pnl)}">${F.money(tot.pnl, 0, true)}</td><td class="${toneM(tot.pnl)}">${F.pct(tot.cost ? tot.pnl / tot.cost : NaN, 1, true)}</td><td></td></tr>` : '';
    // cash next to the holdings: per broker, and what the account adds up to
    const CB = (one ? [one] : BL).filter(b => ok(b.cash)); const cash = sum(CB.map(b => b.cash)); const acct = sum(CB.map(b => b.value));
    const pend = b => (b.value || 0) - (b.invested || 0) - (b.cash || 0); const pending = sum(CB.map(pend)); const held = sum(base.map(h => h.value));
    const pendTxt = 'Mostly card payments still being processed'; const cp = cashPlan();
    const cashTop = CB.length ? `<div class="kpis" id="h-cash">${[
      kpi('Holdings', F.money(held), `${base.length} positions${acct ? ', ' + F.pct(held / acct, 0) + ' of the account' : ''}`),
      kpi(one ? `Cash at ${esc(one.name)}` : 'Cash', F.money(cash), acct ? F.pct(cash / acct, 0) + ' of the account' : ''),
      ...(CB.length > 1 ? CB.map(b => kpi(`Cash at ${esc(b.name)}`, F.money(b.cash), b.status === 'saved' ? `as of ${F.date(b.as_of)}` : `${F.pct(cash ? b.cash / cash : 0, 0)} of your cash`)) : []),
      ...(!one && ok(cp.spare) ? [kpi(cp.spare >= 0 ? 'Free to invest' : 'Short of buffer', F.money(Math.abs(cp.spare)), `${cp.months}-month buffer is ${F.money(cp.buffer)}`)] : []),
      kpi(one ? `Total at ${esc(one.name)}` : 'Account total', F.money(acct), Math.abs(pending) >= 1 ? `incl. ${F.money(pending)} not yet booked` : 'holdings and cash'),
    ].join('')}</div>` : '';
    const showCash = CB.length > 0 && (!q || 'cash'.includes(q));
    const cashRow = (label, sub, f, cls = '') => { const v = sum(CB.map(f)); const cell = c => c[0] === 'value' ? F.money(v) : c[0].startsWith('at:') && key === 'value' ? (b => (b ? F.money(f(b)) : '–'))(CB.find(b => 'at:' + b.name === c[0])) : c[0] === 'weight' && acct ? `<span class="tk">${F.pct(v / acct)} of account</span>` : '';
      const vals = cols.map(cell); const inName = !cols.some(c => c[0] === 'value');
      return `<tr class="${cls}"><td class="l"><div class="nm">${label}${inName ? ` <span class="num">${F.money(v)}</span>` : ''}</div>${sub ? `<div class="tk">${sub}</div>` : ''}</td>${vals.map(x => `<td>${x}</td>`).join('')}</tr>`; };
    const cashRows = showCash ? cashRow('Cash', CB.map(b => `${esc(b.name)} ${F.money(b.cash)}`).join(' · '), b => b.cash, 'cash') + (q ? '' : (Math.abs(pending) >= 1 ? cashRow('Not yet booked', pendTxt, pend, 'cash') : '') + cashRow(one ? `Total at ${esc(one.name)}` : 'Account total', '', b => b.value, 'tfoot')) : '';
    const t = T();
    el.innerHTML = `<div class="controls">
        <input type="search" id="h-search" placeholder="Search holdings, cash, countries…" value="${esc(S.hSearch)}">
        ${seg('hView', [['overview', 'Overview'], ['returns', 'Returns & risk'], ['details', 'Details']], S.hView)}
        ${multi ? seg('hBroker', [['all', 'Both brokers'], ...BL.map(b => [b.name, esc(b.name)])], S.hBroker) : ''}
        <span class="card-s">${base.length} positions${one ? ` at ${esc(one.name)}${ok(one.cash) ? ` · ${F.money(one.cash)} cash` : ''} · weights are a share of all your holdings` : ''} · click a row for details</span>
      </div>
      ${one && !base.length ? `<div class="card"><p class="mut">${one.status === 'setup' ? `${esc(one.name)} is not connected yet, so its positions can't be shown.` : one.status === 'missing' ? `Sign in to ${esc(one.name)} to see its positions.` : `No positions at ${esc(one.name)} yet.`}</p></div><div class="gap"></div>` : ''}
      ${cashTop}
      <div class="card flush"><div class="tbl-wrap"><table class="sortable" id="h-table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody><tfoot>${foot}${cashRows}</tfoot></table></div></div>
      <div class="gap"></div>
      <div class="grid g2">
        ${card('Unrealised P/L by holding', chart('h-pnl', Math.max(260, rows.length * 26 + 40)))}
        ${card('Return vs volatility (1Y)', chart('h-scatter', Math.max(260, rows.length * 26 + 40)), 'Bubble size = position value')}
      </div>
      <div class="gap"></div>${rebalanceCard()}`;
    const s2 = [...base].sort((a, b) => a.pnl - b.pnl);
    plot('h-pnl', [{ type: 'bar', orientation: 'h', y: s2.map(h => h.short), x: s2.map(h => h.pnl), marker: { color: s2.map(h => (h.pnl >= 0 ? t.s[0] : t.divNeg)), cornerradius: 4 },
      customdata: s2.map(h => [F.money(h.pnl, 0, true), F.pct(h.pnl_pct, 1, true)]), hovertemplate: '%{y}: %{customdata[0]} (%{customdata[1]})<extra></extra>' }],
    layout({ xaxis: { tickprefix: '€', tickformat: ',.0f', zeroline: true, zerolinecolor: t.axis }, yaxis: { showgrid: false } }));
    const sc = base.filter(h => ok(h.vol_1y) && ok(h.ret_1y));
    const maxV = Math.max(...sc.map(h => h.value), 1);
    plot('h-scatter', [{ type: 'scatter', mode: 'markers+text', x: sc.map(h => h.vol_1y), y: sc.map(h => h.ret_1y), text: spread(sc.map(h => h.vol_1y), sc.map(h => h.ret_1y), sc.map(h => brief(h).split(' ').slice(0, 3).join(' ')), sc.map(h => h.value)),
      textposition: 'top center', textfont: { size: 10, color: t.ink2 }, customdata: sc.map(h => h.symbol),
      marker: { size: sc.map(h => 10 + 30 * Math.sqrt(h.value / maxV)), color: rgba(t.s[0], 0.55), line: { color: t.card, width: 2 } },
      hovertext: sc.map(h => h.short), hovertemplate: '%{hovertext}<br>Return %{y:.1%} · Volatility %{x:.1%}<extra></extra>' }],
    layout({ xaxis: { tickformat: '.0%', title: { text: 'Volatility' } }, yaxis: { tickformat: '.0%', title: { text: '1-year return' }, zeroline: true, zerolinecolor: t.axis } }));
    const scEl = document.getElementById('h-scatter'); scEl.on && scEl.on('plotly_click', ev => openHolding(ev.points[0].customdata));
    const hp = document.getElementById('h-pnl'); hp.on && hp.on('plotly_click', ev => { const h = D.holdings.find(x => x.short === ev.points[0].y); if (h) openHolding(h.symbol); });

    const search = $('#h-search', el);
    search.addEventListener('input', () => { S.hSearch = search.value; const pos = search.selectionStart; render(); const s = $('#h-search'); s.focus(); s.setSelectionRange(pos, pos); });
    $$('th[data-k]', el).forEach(th => th.addEventListener('click', () => {
      const key = th.dataset.k; if (key === 'spark') return;
      S.hSort = { key, dir: S.hSort.key === key ? -S.hSort.dir : (key === 'name' || key === 'country_label' || key === 'top_sector' ? 1 : -1) }; render();
    }));
    $$('tr.click', el).forEach(tr => { tr.addEventListener('click', () => openHolding(tr.dataset.sym)); tr.addEventListener('keydown', e => { if (e.key === 'Enter') openHolding(tr.dataset.sym); }); });
    bindSegs(el, { hView: v => { S.hView = v; render(); }, hBroker: v => { S.hBroker = v; render(); } });
  }

  function rebalanceCard() {
    const rules = D.rebalance || []; if (!rules.length) return '';
    const gauge = r => {
      const max = Math.max(r.high * 1.6, r.weight * 1.15); const p = v => (v / max * 100).toFixed(1) + '%';
      return `<div style="position:relative;height:22px;min-width:220px"><div style="position:absolute;top:9px;left:0;right:0;height:4px;border-radius:2px;background:var(--card2)"></div>
        <div style="position:absolute;top:6px;height:10px;left:${p(r.low)};width:calc(${p(r.high)} - ${p(r.low)});background:${rgba(T().s[0], 0.25)};border-radius:3px" title="Band"></div>
        <div style="position:absolute;top:3px;height:16px;width:2px;left:${p(r.target)};background:var(--ink2)" title="Target ${F.pctT(r.target)}"></div>
        <div style="position:absolute;top:4px;width:14px;height:14px;margin-left:-7px;border-radius:50%;left:${p(r.weight)};background:${r.status === 'in band' ? 'var(--s1)' : 'var(--crit)'};border:2px solid var(--card)" title="Now ${F.pct(r.weight)}"></div></div>`;
    };
    const statusPill = r => r.status === 'in band' ? '<span class="pill">In band</span>'
      : r.capped || (!r.held && r.status === 'below band') ? `<span class="pill buy">${r.held ? 'Build up' : 'Start'}</span>`
      : `<span class="pill" style="background:var(--crit);color:#fff">${r.status === 'above band' ? 'Trim' : 'Top up'}</span>`;
    const order = r => r.status === 'in band'
      ? `<span class="mut">No action. Trim above ${F.money(r.trim_at)}, top up below ${F.money(r.topup_at)} (at today's invested total).</span>`
      : `<b>${r.action} ${F.money(Math.abs(r.trade_value))}</b>${ok(r.trade_shares) ? ` ≈ ${F.num(Math.abs(r.trade_shares), 1)} shares at ~${F.num(r.price, 3)} ${esc(r.currency)}` : ''}${r.capped ? `<div class="tk">This month's share of your sleeve budget; ${F.money(r.uncapped_trade)} to go to the ${F.pctT(r.target)} target</div>` : ''}`;
    const row = (r, sub) => `<tr><td class="l" style="white-space:normal;min-width:240px${sub ? ';padding-left:26px' : ''}"><div class="nm">${esc(r.name)}</div><div class="tk">${esc(r.ticker)}${r.symbol ? ' · ' + esc(r.symbol) : ''}${r.held ? '' : ' · not held yet'}${r.note ? ' · ' + esc(r.note) : ''}</div></td>
      <td>${F.pct(r.weight)}</td><td>${F.pctT(r.target)} <span class="tk">(${F.pctT(r.low)}–${F.pctT(r.high)})</span></td><td>${gauge(r)}</td>
      <td class="l">${statusPill(r)}</td><td class="l wrap-txt" style="min-width:210px">${order(r)}</td></tr>`;
    const groups = D.rebalance_groups || [];
    const grow = g => `<tr class="grp"><td class="l"><div class="nm">${esc(g.name)}</div><div class="tk">Sleeve of ${g.members.length} · budget ${g.phase === 'not started' ? `${F.money(g.initial_budget)} to start, then ` : ''}${F.money(g.monthly_budget)}/month</div></td>
      <td><b>${F.pct(g.weight)}</b></td><td>${F.pctT(g.target)} <span class="tk">(${F.pctT(g.low)}–${F.pctT(g.high)})</span></td><td>${gauge({ ...g })}</td>
      <td class="l">${g.status === 'in band' ? '<span class="pill">In band</span>' : `<span class="pill ${g.status === 'below band' ? 'buy' : ''}">${g.status === 'below band' ? 'Build up' : 'Above band'}</span>`}</td>
      <td class="l wrap-txt mut" style="min-width:210px">${g.gap_to_target > 0 ? `${F.money(g.gap_to_target)} to target at today's size · see Upcoming months on the Trades page for when it gets there` : 'At or above target'}</td></tr>`;
    const inGroup = new Set(groups.flatMap(g => g.members));
    const rowsHtml = groups.map(g => grow(g) + rules.filter(r => g.members.includes(r.ticker)).map(r => row(r, true)).join('')).join('')
      + rules.filter(r => !inGroup.has(r.ticker)).map(r => row(r, false)).join('');
    return `<div class="card" style="margin-bottom:14px"><div class="card-h"><div class="card-t">Rebalancing targets</div><div class="card-s">Weight = share of invested holdings, assuming trade proceeds stay invested · set under [rebalance] in config.toml, or ask the agent</div></div>
      <div class="tbl-wrap"><table><thead><tr><th class="l">Holding</th><th>Now</th><th>Target (band)</th><th>Position in band</th><th class="l">Status</th><th class="l">Order</th></tr></thead><tbody>${rowsHtml}</tbody></table></div></div>`;
  }

  // ------------------------------------------------------------------ PERFORMANCE
  function renderPerformance(el) {
    const t = T(); const hasAcct = !!D.series.account;
    if (!hasAcct) S.perfMode = 'holdings';
    const mode = S.perfMode; const bn = benchName();
    const sl = slice(mode, S.range);
    const label = mode === 'account' ? 'Account (time-weighted)' : 'Current holdings';
    const m = metrics(sl.r, sl.b, S.conf, 1);
    const periods = ['1W', '1M', '3M', 'YTD', '1Y', '3Y', 'MAX'];
    const prow = (name, md, which) => `<tr><td class="l">${name}</td>${periods.map(p => { const s = slice(md, p); const v = s.r.length ? compound(which === 'b' ? s.b : s.r) : NaN; return `<td class="${which === 'b' ? '' : tone(v)}">${F.pct(v, 1, true)}</td>`; }).join('')}</tr>`;
    const ptable = `<table><thead><tr><th class="l"></th>${periods.map(p => `<th>${p === 'MAX' ? 'Max' : p}</th>`).join('')}</tr></thead><tbody>
      ${hasAcct ? prow('Account (time-weighted, incl. cash)', 'account', 'r') : ''}
      ${prow('Current holdings (today’s weights)', 'holdings', 'r')}
      ${prow(esc(bn), 'holdings', 'b')}</tbody></table>`;

    // monthly heatmap
    const full = slice(mode, 'MAX');
    const mm = monthly(full.dates, full.r), mb = monthly(full.dates, full.b);
    const years = [...new Set([...mm.keys()].map(k => k.slice(0, 4)))].sort().reverse();
    const months = ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12'];
    const cell = v => { if (!ok(v)) return '<td></td>'; const a = Math.min(Math.abs(v) / 0.08, 1); const c = v >= 0 ? t.divPos : t.divNeg; return `<td style="background:${rgba(c, 0.12 + a * 0.6)};color:${a > 0.6 ? '#fff' : 'var(--ink)'}">${(v * 100).toFixed(1)}</td>`; };
    const heat = `<table class="heat"><thead><tr><th class="l"></th>${months.map(mo => `<th>${new Date('2000-' + mo + '-01').toLocaleString('en-GB', { month: 'short' })}</th>`).join('')}<th>Year</th><th>${esc(bn)}</th></tr></thead><tbody>${years.map(y => {
      const ys = full.dates.map((d, i) => (d.startsWith(y) ? i : -1)).filter(i => i >= 0);
      return `<tr><td class="l">${y}</td>${months.map(mo => cell(mm.get(y + '-' + mo))).join('')}${cell(compound(ys.map(i => full.r[i])))}<td class="mut">${F.pct(compound(ys.map(i => full.b[i])), 1)}</td></tr>`;
    }).join('')}</tbody></table>`;

    el.innerHTML = `
      <div class="controls">
        ${hasAcct ? seg('perfMode', [['account', 'Actual account'], ['holdings', 'Current holdings']], mode) : ''}
        ${seg('range', [['1M', '1M'], ['3M', '3M'], ['6M', '6M'], ['YTD', 'YTD'], ['1Y', '1Y'], ['3Y', '3Y'], ['MAX', 'Max']], S.range)}
        <span class="card-s">${mode === 'account' ? 'Real returns of the whole account including cash, net of deposits and withdrawals' : 'Today’s holdings and weights replayed over history'}</span>
      </div>
      <div class="kpis">
        ${kpi(label, F.pct(m?.total, 1, true), `${F.date(sl.dates[0])} – ${F.date(sl.dates[sl.dates.length - 1])}`, tone(m?.total), 'sm')}
        ${kpi(bn, F.pct(m ? compound(sl.b) : NaN, 1, true), 'Same period', '', 'sm')}
        ${kpi('Difference', F.pct(m ? m.total - compound(sl.b) : NaN, 1, true), 'Return minus benchmark', tone(m ? m.total - compound(sl.b) : NaN), 'sm')}
        ${kpi('Annualised', F.pct(m?.annRet, 1, true), `Benchmark ${F.pct(m?.annB, 1, true)}`, '', 'sm')}
        ${kpi('Volatility', F.pct(m?.vol), `Benchmark ${F.pct(m?.volB)}`, '', 'sm')}
        ${kpi('Max drawdown', F.pct(m?.mdd), `Benchmark ${F.pct(m ? Math.min(...drawdownSeries(sl.b)) : NaN)}`, '', 'sm')}
      </div>
      <div class="gap"></div>
      ${card('Growth of 100', `<div class="legend" style="margin-bottom:4px"><span><i style="background:${t.s[0]}"></i>${label}</span><span><i style="background:${t.s[1]}"></i>${esc(bn)}</span></div>${chart('p-cum', 340)}`)}
      <div class="gap"></div>
      <div class="grid g2">
        ${card('Drawdown from peak', chart('p-dd', 240))}
        ${card('Calendar-year returns', chart('p-years', 240), '* partial year')}
      </div>
      <h2 class="sec">Returns by period</h2>
      ${card('', `<div class="tbl-wrap">${ptable}</div>`)}
      <h2 class="sec">Monthly returns (%) <span class="card-s" style="font-weight:400">${label}</span></h2>
      ${card('', `<div class="tbl-wrap">${heat}</div>`)}
      <h2 class="sec">What drove the return</h2>
      <div class="grid g2">
        ${card('Contribution by holding', chart('p-contrib', Math.max(280, D.holdings.length * 24 + 40)), `Current holdings, ${S.range === 'MAX' ? 'full period' : S.range} · sum of weight × daily return`)}
        ${card('Rolling 3-month return', chart('p-roll', Math.max(280, D.holdings.length * 24 + 40)))}
      </div>`;

    const growth = a => { let w = 100; return a.map(x => (w *= 1 + x)); };
    plot('p-cum', [
      { x: sl.dates, y: growth(sl.r), name: label, line: { color: t.s[0], width: 2 }, hovertemplate: '%{y:.1f}<extra>' + label + '</extra>' },
      { x: sl.dates, y: growth(sl.b), name: bn, line: { color: t.s[1], width: 2 }, hovertemplate: '%{y:.1f}<extra>' + esc(bn) + '</extra>' },
    ], layout({ hovermode: 'x unified', yaxis: { tickformat: ',.0f' } }));
    plot('p-dd', [
      { x: sl.dates, y: drawdownSeries(sl.r), name: label, fill: 'tozeroy', line: { color: t.s[0], width: 1.5 }, fillcolor: rgba(t.s[0], 0.18), hovertemplate: '%{y:.1%}<extra>' + label + '</extra>' },
      { x: sl.dates, y: drawdownSeries(sl.b), name: bn, line: { color: t.s[1], width: 1.5 }, hovertemplate: '%{y:.1%}<extra>' + esc(bn) + '</extra>' },
    ], layout({ hovermode: 'x unified', yaxis: { tickformat: '.0%' } }));
    const yrs = [...years].reverse();
    const yLabel = y => { const first = full.dates.find(d => d.startsWith(y)); const last = [...full.dates].reverse().find(d => d.startsWith(y)); return (first > y + '-01-10' || last < y + '-12-20') ? `${y}*` : y; };
    const yr = (arr) => yrs.map(y => compound(full.dates.map((d, i) => (d.startsWith(y) ? arr[i] : 0))));
    plot('p-years', [
      { type: 'bar', x: yrs.map(yLabel), y: yr(full.r), name: label, marker: { color: t.s[0], cornerradius: 4 }, hovertemplate: '%{x}: %{y:.1%}<extra>' + label + '</extra>' },
      { type: 'bar', x: yrs.map(yLabel), y: yr(full.b), name: bn, marker: { color: t.s[1], cornerradius: 4 }, hovertemplate: '%{x}: %{y:.1%}<extra>' + esc(bn) + '</extra>' },
    ], layout({ barmode: 'group', bargap: 0.35, bargroupgap: 0.08, yaxis: { tickformat: '.0%' }, xaxis: { type: 'category' } }));

    // contribution by holding (current holdings)
    const hs = slice('holdings', S.range);
    const w = D.series.weights; const assets = D.series.assets;
    const contrib = Object.keys(w).map(s => {
      const a = assets[s]; const bb = D.series.benchmarks[bn];
      return [s, sum(hs.idx.map(i => w[s] * (ok(a[i]) ? a[i] : (bb[i] || 0))))];
    }).sort((x, y) => x[1] - y[1]);
    plot('p-contrib', [{ type: 'bar', orientation: 'h', y: contrib.map(c => shortOf(c[0])), x: contrib.map(c => c[1]),
      marker: { color: contrib.map(c => (c[1] >= 0 ? t.s[0] : t.divNeg)), cornerradius: 4 }, hovertemplate: '%{y}: %{x:.2%}<extra></extra>' }],
    layout({ xaxis: { tickformat: '.1%', zeroline: true, zerolinecolor: t.axis }, yaxis: { showgrid: false } }));
    const roll = rolling(full.dates, full.r, full.b, 63, (a) => compound(a));
    const rollB = rolling(full.dates, full.b, null, 63, (a) => compound(a));
    plot('p-roll', [
      { x: roll.x, y: roll.y, name: label, line: { color: t.s[0], width: 2 }, hovertemplate: '%{y:.1%}<extra>' + label + '</extra>' },
      { x: rollB.x, y: rollB.y, name: bn, line: { color: t.s[1], width: 1.5 }, hovertemplate: '%{y:.1%}<extra>' + esc(bn) + '</extra>' },
    ], layout({ hovermode: 'x unified', yaxis: { tickformat: '.0%', zeroline: true, zerolinecolor: t.axis } }));
    bindSegs(el, {
      perfMode: v => { S.perfMode = v; store.set('perfMode', v); render(); },
      range: v => { S.range = v; store.set('range', v); render(); },
    });
  }

  // ------------------------------------------------------------------ RISK
  function renderRisk(el) {
    const t = T(); const bn = benchName(); const a = D.account;
    const hasAcct = !!D.series.account;
    if (!hasAcct) S.riskMode = 'holdings';
    const sl = slice(S.riskMode, S.riskWin);
    const m = metrics(sl.r, sl.b, S.conf, S.horizon);
    const mb = metrics(sl.b, sl.b, S.conf, S.horizon);
    const base = S.riskMode === 'account' ? a.total_value : a.invested;
    const hz = S.horizon === 1 ? '1-day' : S.horizon + '-day';
    const cf = (S.conf * 100).toFixed(S.conf === 0.975 ? 1 : 0) + '%';
    const rm = riskModel(S.riskWin === '3M' || S.riskWin === '6M' ? '1Y' : S.riskWin);

    const rows = [
      ['Total return', 'total', 'pct'], ['Annualised return', 'annRet', 'pct'], ['Volatility (annualised)', 'vol', 'pct'],
      ['Sharpe ratio', 'sharpe', 'num'], ['Sortino ratio', 'sortino', 'num'], ['Max drawdown', 'mdd', 'pct'], ['Current drawdown', 'curDD', 'pct'],
      ['Calmar ratio', 'calmar', 'num'], [`${hz} VaR ${cf} (historical)`, 'varH', 'pct2'], [`${hz} VaR ${cf} (parametric)`, 'varP', 'pct2'],
      [`${hz} expected shortfall ${cf}`, 'esH', 'pct2'], ['Beta', 'beta', 'num'], ['Correlation', 'corr', 'num'], ["Jensen's alpha (ann.)", 'alpha', 'pct'],
      ['Tracking error', 'te', 'pct'], ['Information ratio', 'ir', 'num'], ['Skewness', 'skew', 'num'], ['Excess kurtosis', 'kurt', 'num'],
      ['Best day', 'best', 'pct2'], ['Worst day', 'worst', 'pct2'], ['Positive days', 'hit', 'pct'],
    ];
    const fv = (v, k) => (k === 'num' ? F.num(v) : F.pct(v, k === 'pct2' ? 2 : 1));
    const benchSame = new Set(['beta', 'corr', 'te', 'ir', 'alpha']);
    const mtable = `<table><thead><tr><th class="l">Metric</th><th>${S.riskMode === 'account' ? 'Account' : 'Holdings'}</th><th>${esc(bn)}</th><th>In €</th></tr></thead><tbody>${rows.map(([l, k, f]) => `<tr><td class="l">${l}</td><td>${m ? fv(m[k], f) : '–'}</td><td class="mut">${mb && !benchSame.has(k) ? fv(mb[k], f) : '–'}</td><td class="mut">${m && ['varH', 'varP', 'esH', 'worst'].includes(k) ? F.money(Math.abs(m[k]) * base) : ''}</td></tr>`).join('')}</tbody></table>`;

    // stress presets + scenario builder
    const si = D.stress_inputs || {};
    const presets = `<table><thead><tr><th class="l">Scenario</th><th>P/L</th><th>% invested</th></tr></thead><tbody>${D.stress.map(s => `<tr><td class="l wrap-txt">${esc(s.name)}</td><td class="${tone(s.pnl)}">${F.money(s.pnl, 0, true)}</td><td class="${tone(s.pnl)}">${F.pct(s.pnl / si.invested, 1, true)}</td></tr>`).join('')}</tbody></table>`;
    const countriesOpt = D.country.filter(c => c.country !== 'Other' && c.weight > 0.005);
    const sliders = [
      ['mkt', `${esc(bn)} move`, -40, 20, 0], ['usd', 'USD vs EUR', -20, 20, 0],
      ['smb', 'Size factor (small – big)', -15, 15, 0], ['hml', 'Value factor (value – growth)', -15, 15, 0], ['mom', 'Momentum factor', -25, 15, 0],
    ];
    const scen = `<div class="sliders">${sliders.map(([id, l, mn, mx, v]) => `<div class="slider"><label for="sl-${id}">${l}</label><input type="range" id="sl-${id}" min="${mn}" max="${mx}" step="1" value="${v}"><output id="o-${id}">0%</output></div>`).join('')}
      <div class="slider"><label><select id="sl-country" class="btn" style="height:28px;padding:0 6px;max-width:160px">${countriesOpt.map(c => `<option value="${esc(c.country)}">${esc(c.country)} (${F.pct(c.weight, 0)})</option>`).join('')}</select></label><input type="range" id="sl-cty" min="-40" max="20" step="1" value="0"><output id="o-cty">0%</output></div></div>
      <div class="gap"></div><div class="card-s">Estimated P/L on invested capital</div><div class="scenario-total" id="sc-total">€0</div><div id="sc-break" class="note"></div>
      <p class="note">Adds up independent shocks: market × beta (${F.num(si.beta)}), USD × look-through USD exposure (${F.pct(si.usd, 0)}), factor shocks × Fama-French loadings, country shock × country exposure. Overlaps (e.g. a US fall is also a market fall) are not netted.</p>`;

    // drawdown episodes
    const full = slice(S.riskMode, 'MAX');
    const eps = drawdownEpisodes(full.dates, full.r);
    const epsT = `<table class="tight"><thead><tr><th class="l">Peak</th><th class="l">Trough</th><th class="l">Recovered</th><th>Depth</th></tr></thead><tbody>${eps.map(e => `<tr><td class="l">${F.date(e.start)}</td><td class="l">${F.date(e.trough)}</td><td class="l">${e.recovery ? F.date(e.recovery) : '<span class="mut">not yet</span>'}</td><td class="neg">${F.pct(e.depth, 1)}</td></tr>`).join('')}</tbody></table>`;

    el.innerHTML = `
      <div class="controls">
        ${hasAcct ? seg('riskMode', [['holdings', 'Current holdings'], ['account', 'Actual account']], S.riskMode) : ''}
        <span class="lbl">Window</span>${seg('riskWin', [['3M', '3M'], ['6M', '6M'], ['1Y', '1Y'], ['2Y', '2Y'], ['3Y', '3Y']], S.riskWin)}
        <span class="lbl">Confidence</span>${seg('conf', [[0.95, '95%'], [0.975, '97.5%'], [0.99, '99%']], S.conf)}
        <span class="lbl">Horizon</span>${seg('horizon', [[1, '1 day'], [5, '1 week'], [10, '10 days'], [21, '1 month']], S.horizon)}
      </div>
      <div class="kpis">
        ${kpi(`VaR ${cf}, ${hz}`, F.money(m?.varH * base), F.pct(m?.varH, 2) + ` of ${S.riskMode === 'account' ? 'account' : 'invested'} (historical)`, '', 'sm')}
        ${kpi(`Expected shortfall ${cf}`, F.money(m?.esH * base), F.pct(m?.esH, 2) + ' average loss beyond VaR', '', 'sm')}
        ${kpi('Volatility', F.pct(m?.vol), `${esc(bn)} ${F.pct(mb?.vol)}`, '', 'sm')}
        ${kpi('Beta', F.num(m?.beta), `Correlation ${F.num(m?.corr)}`, '', 'sm')}
        ${kpi('Max drawdown', F.pct(m?.mdd), `Current ${F.pct(m?.curDD)}`, '', 'sm')}
        ${kpi('Sharpe', F.num(m?.sharpe), `Information ratio ${F.num(m?.ir)}`, '', 'sm')}
      </div>
      <div class="gap"></div>
      <div class="grid g-main">
        ${card('Risk metrics', `<div class="tbl-wrap">${mtable}</div>`, `${m ? m.n : 0} trading days`)}
        <div class="stack">
          ${card(`Distribution of ${hz} returns`, chart('r-dist', 270), 'With normal curve, VaR and expected shortfall')}
          ${card('Worst drawdowns', `<div class="tbl-wrap">${epsT}</div>`)}
        </div>
      </div>
      <div class="gap"></div>
      <div class="grid g2">
        ${card('Rolling 3-month volatility', chart('r-vol', 250))}
        ${card(`Rolling 6-month beta and correlation vs ${esc(bn)}`, chart('r-beta', 250))}
      </div>
      <h2 class="sec">Where the risk comes from</h2>
      <div class="grid g2">
        ${card('Weight vs share of risk', chart('r-contrib', Math.max(300, (rm ? rm.n : 5) * 30 + 40)), rm ? `Weekly returns, ${rm.weeks} weeks · portfolio volatility ${F.pct(rm.portVol)} · diversification ratio ${F.num(rm.divRatio)}×` : '')}
        ${card('Correlation (weekly returns)', chart('r-corr', Math.max(300, (rm ? rm.n : 5) * 30 + 60)))}
      </div>
      <h2 class="sec">Stress tests</h2>
      <div class="grid g2">
        ${card('Scenarios', `<div class="tbl-wrap">${presets}</div>`, 'On current holdings')}
        ${card('Build your own scenario', scen)}
      </div>`;

    // distribution
    if (m) {
      const rh = hReturns(sl.r, S.horizon); const mn = Math.min(...rh), mx = Math.max(...rh); const bins = 45; const size = (mx - mn) / bins || 0.001;
      const mu = mean(rh), sd = std(rh); const xs = Array.from({ length: 120 }, (_, i) => mn + (mx - mn) * i / 119);
      const pdf = xs.map(x => rh.length * size * Math.exp(-0.5 * ((x - mu) / sd) ** 2) / (sd * Math.sqrt(2 * Math.PI)));
      plot('r-dist', [
        { type: 'histogram', x: rh, xbins: { start: mn, end: mx + size, size }, marker: { color: rgba(t.s[0], 0.8), line: { color: t.card, width: 1 } }, hovertemplate: '%{x:.2%}: %{y} periods<extra></extra>' },
        { x: xs, y: pdf, mode: 'lines', line: { color: t.ink2, width: 1.5 }, hoverinfo: 'skip' },
      ], layout({
        bargap: 0.02, xaxis: { tickformat: '.1%' },
        shapes: [{ type: 'line', x0: -m.varH, x1: -m.varH, yref: 'paper', y0: 0, y1: 1, line: { color: t.s[1], width: 2, dash: 'dot' } },
          { type: 'line', x0: -m.esH, x1: -m.esH, yref: 'paper', y0: 0, y1: 1, line: { color: t.divNeg, width: 2, dash: 'dot' } }],
        annotations: [{ x: -m.varH, yref: 'paper', y: 1, text: 'VaR', showarrow: false, xanchor: 'left', font: { color: t.ink2, size: 11 } },
          { x: -m.esH, yref: 'paper', y: 0.88, text: 'ES', showarrow: false, xanchor: 'right', font: { color: t.ink2, size: 11 } }],
      }));
    }
    const fl = slice(S.riskMode, 'MAX');
    const rv = rolling(fl.dates, fl.r, null, 63, a => std(a) * Math.sqrt(TD));
    const rvb = rolling(fl.dates, fl.b, null, 63, a => std(a) * Math.sqrt(TD));
    plot('r-vol', [
      { x: rv.x, y: rv.y, name: S.riskMode === 'account' ? 'Account' : 'Holdings', line: { color: t.s[0], width: 2 }, hovertemplate: '%{y:.1%}<extra>Portfolio</extra>' },
      { x: rvb.x, y: rvb.y, name: bn, line: { color: t.s[1], width: 1.5 }, hovertemplate: '%{y:.1%}<extra>' + esc(bn) + '</extra>' },
    ], layout({ hovermode: 'x unified', showlegend: true, yaxis: { tickformat: '.0%' } }));
    const rb = rolling(fl.dates, fl.r, fl.b, 126, (x, y) => cov(x, y) / cov(y, y));
    const rc = rolling(fl.dates, fl.r, fl.b, 126, (x, y) => cov(x, y) / (std(x) * std(y)));
    plot('r-beta', [
      { x: rb.x, y: rb.y, name: 'Beta', line: { color: t.s[0], width: 2 }, hovertemplate: '%{y:.2f}<extra>Beta</extra>' },
      { x: rc.x, y: rc.y, name: 'Correlation', line: { color: t.s[2], width: 2 }, hovertemplate: '%{y:.2f}<extra>Correlation</extra>' },
    ], layout({ hovermode: 'x unified', showlegend: true }));
    if (rm) {
      const ord = [...rm.rows].sort((x, y) => x.share - y.share);
      plot('r-contrib', [
        { type: 'bar', orientation: 'h', y: ord.map(r => shortOf(r.sym)), x: ord.map(r => r.w), name: 'Weight', marker: { color: t.s[1], cornerradius: 4 }, hovertemplate: '%{y}: %{x:.1%} of value<extra></extra>' },
        { type: 'bar', orientation: 'h', y: ord.map(r => shortOf(r.sym)), x: ord.map(r => r.share), name: 'Share of risk', marker: { color: t.s[0], cornerradius: 4 }, hovertemplate: '%{y}: %{x:.1%} of risk<extra></extra>' },
      ], layout({ barmode: 'group', bargap: 0.25, bargroupgap: 0.06, showlegend: true, xaxis: { tickformat: '.0%' }, yaxis: { showgrid: false } }));
      const ordC = [...rm.rows].sort((x, y) => y.w - x.w).map(r => rm.syms.indexOf(r.sym));
      const lbl = ordC.map(i => shortOf(rm.syms[i]).split(' ').slice(0, 3).join(' '));
      const z = ordC.map(i => ordC.map(j => rm.corr[i][j]));
      plot('r-corr', [{ type: 'heatmap', z, x: lbl, y: lbl, zmin: -1, zmax: 1, colorscale: divScale(t), xgap: 2, ygap: 2,
        text: z.map(r => r.map(v => v.toFixed(2))), texttemplate: z.length <= 10 && innerWidth > 700 ? '%{text}' : '', textfont: { size: 10 }, hovertemplate: '%{y} vs %{x}: %{z:.2f}<extra></extra>', colorbar: { thickness: 10, outlinewidth: 0 } }],
      layout({ yaxis: { autorange: 'reversed', showgrid: false }, xaxis: { showgrid: false, tickangle: -35 } }));
    }
    // scenario builder
    const ld = si.loadings || {};
    const update = () => {
      const g = id => +$('#sl-' + id, el).value / 100;
      const cty = $('#sl-country', el).value; const cw = (D.country.find(c => c.country === cty) || {}).weight || 0;
      const parts = [['Market', (si.beta || 1) * g('mkt')], ['USD', (si.usd || 0) * g('usd')], ['Size', (ld.SMB || 0) * g('smb')],
        ['Value', (ld.HML || 0) * g('hml')], ['Momentum', (ld.MOM || 0) * g('mom')], [cty, cw * g('cty')]];
      ['mkt', 'usd', 'smb', 'hml', 'mom', 'cty'].forEach(id => { $('#o-' + id, el).textContent = F.pct(g(id), 0, true); });
      const tot = sum(parts.map(p => p[1])) * si.invested;
      const tEl = $('#sc-total', el); tEl.textContent = F.money(tot, 0, true) + '  (' + F.pct(tot / si.invested, 1, true) + ')'; tEl.className = 'scenario-total ' + tone(tot);
      $('#sc-break', el).innerHTML = parts.filter(p => p[1]).map(p => `${esc(p[0])} <span class="${tone(p[1])}">${F.money(p[1] * si.invested, 0, true)}</span>`).join(' · ');
    };
    $$('input[type=range], #sl-country', el).forEach(i => i.addEventListener('input', update));
    update();
    bindSegs(el, {
      riskMode: v => { S.riskMode = v; store.set('riskMode', v); render(); }, riskWin: v => { S.riskWin = v; store.set('riskWin', v); render(); },
      conf: v => { S.conf = v; store.set('conf', v); render(); }, horizon: v => { S.horizon = v; store.set('horizon', v); render(); },
    });
  }

  // ------------------------------------------------------------------ FACTORS
  function renderFactors(el) {
    const t = T(); const f = D.factors; const models = f.models || {};
    if (!Object.keys(models).length) { el.innerHTML = card('Factor loadings', '<p class="mut">Factor data unavailable.</p>'); return; }
    if (!models[S.model]) S.model = Object.keys(models)[0];
    const m = models[S.model]; const keys = Object.keys(m.loadings);
    const lab = k => (f.labels[k] || k);
    const sigTxt = tv => (Math.abs(tv) > 2.58 ? '**' : Math.abs(tv) > 1.96 ? '*' : '');
    const allF = f.model_factors['FF5 + Momentum'];
    const mt = `<table><thead><tr><th class="l">Model</th><th>Alpha p.a.</th>${allF.map(k => `<th title="${esc(lab(k))}">${k}</th>`).join('')}<th>R²</th></tr></thead><tbody>${Object.entries(models).map(([name, r]) => `<tr><td class="l">${esc(name)}</td><td>${F.pct(r.alpha_ann, 1, true)}${sigTxt(r.alpha_t)}<div class="tk">t ${F.num(r.alpha_t, 1)}</div></td>${allF.map(k => (k in r.loadings ? `<td>${F.num(r.loadings[k], 2, true)}${sigTxt(r.t_stats[k])}<div class="tk">t ${F.num(r.t_stats[k], 1)}</div></td>` : '<td class="mut">·</td>')).join('')}<td>${F.num(r.r2)}</td></tr>`).join('')}</tbody></table>`;
    const vs = m.variance_share || {};
    const attr = m.attribution || {};
    const fh = f.holdings || {};
    const hsyms = Object.keys(fh).sort((a, b) => ((holdingBySym(b) || {}).weight || 0) - ((holdingBySym(a) || {}).weight || 0));
    const glossary = [['Market', 'Sensitivity to the overall equity market (developed markets, excess over T-bills). 1 = moves with the market.'],
      ['Size (SMB)', 'Positive = behaves like small caps; negative = large caps.'], ['Value (HML)', 'Positive = cheap / value stocks; negative = growth stocks.'],
      ['Profitability (RMW)', 'Positive = high-profitability, quality companies.'], ['Investment (CMA)', 'Positive = conservative investors (low asset growth); negative = aggressive growers.'],
      ['Momentum (MOM)', 'Positive = recent winners; negative = recent losers / contrarian.']];
    el.innerHTML = `
      <div class="controls">${seg('model', Object.keys(models).map(k => [k, k]), S.model)}
        <span class="card-s">Weekly USD returns of current holdings · ${esc(D.meta.factor_region)} factors (Kenneth French) · ${F.date(D.meta.factor_start)} – ${F.date(D.meta.factor_end)}</span></div>
      <div class="kpis">
        ${kpi('Market beta', F.num(m.loadings['Mkt-RF']), `t-stat ${F.num(m.t_stats['Mkt-RF'], 1)}`, '', 'sm')}
        ${kpi('Alpha (annualised)', F.pct(m.alpha_ann, 1, true), `t-stat ${F.num(m.alpha_t, 1)} ${Math.abs(m.alpha_t) < 1.96 ? '· not significant' : ''}`, '', 'sm')}
        ${kpi('R²', F.num(m.r2), 'Share of variance explained', '', 'sm')}
        ${kpi('Specific risk', F.pct(vs.Specific, 0), 'Variance not explained by factors', '', 'sm')}
        ${kpi('Observations', m.obs, 'weeks', '', 'sm')}
      </div>
      <div class="gap"></div>
      <div class="grid g2">
        ${card(`Loadings · ${esc(S.model)}`, chart('f-load', 300), 'Bars show 95% confidence intervals (Newey-West)')}
        ${card('Where the variance comes from', chart('f-var', 300), 'Share of weekly return variance')}
      </div>
      <div class="gap"></div>
      <div class="grid g2">
        ${card('Return attribution, last 52 weeks', chart('f-attr', 300), `Total ${F.pct(m.attribution_total, 1, true)} (sum of weekly USD returns)`)}
        ${card('Rolling loadings (52-week window)', chart('f-roll', 300), 'Carhart 4-factor model')}
      </div>
      <h2 class="sec">All models</h2>
      ${card('', `<div class="tbl-wrap">${mt}</div><p class="note">* significant at 5%, ** at 1%.</p>`)}
      <h2 class="sec">Loadings by holding <span class="card-s" style="font-weight:400">FF5 + Momentum</span></h2>
      ${card('', chart('f-hold', Math.max(260, hsyms.length * 30 + 70)))}
      <h2 class="sec">What the factors mean</h2>
      ${card('', `<div class="gloss">${glossary.map(([a, b]) => `<div><b>${a}</b></div><div>${b}</div>`).join('')}</div>`)}`;

    plot('f-load', [{ type: 'bar', x: keys.map(k => lab(k).split(' (')[0]), y: keys.map(k => m.loadings[k]),
      error_y: { type: 'data', array: keys.map(k => 1.96 * m.se[k]), color: t.mut, thickness: 1.5, width: 6 },
      marker: { color: keys.map(k => (m.loadings[k] >= 0 ? t.s[0] : t.divNeg)), cornerradius: 4 },
      customdata: keys.map(k => m.t_stats[k]), hovertemplate: '%{x}: %{y:.2f} (t %{customdata:.1f})<extra></extra>' }],
    layout({ bargap: 0.45, yaxis: { zeroline: true, zerolinecolor: t.axis } }));
    const vk = Object.keys(vs).sort((a, b) => vs[a] - vs[b]);
    plot('f-var', [{ type: 'bar', orientation: 'h', y: vk.map(k => (k === 'Specific' ? 'Specific (stock-level)' : lab(k).split(' (')[0])), x: vk.map(k => vs[k]),
      marker: { color: vk.map(k => (k === 'Specific' ? t.mut : vs[k] >= 0 ? t.s[0] : t.divNeg)), cornerradius: 4 }, hovertemplate: '%{y}: %{x:.1%}<extra></extra>' }],
    layout({ xaxis: { tickformat: '.0%' }, yaxis: { showgrid: false } }));
    const ak = [...keys, 'Alpha', 'Risk-free', 'Residual'].filter(k => k in attr);
    plot('f-attr', [{ type: 'waterfall', x: [...ak.map(k => (f.labels[k] || k).split(' (')[0]), 'Total'], y: [...ak.map(k => attr[k]), 0],
      measure: [...ak.map(() => 'relative'), 'total'], connector: { line: { color: t.axis, width: 1 } },
      increasing: { marker: { color: t.s[0] } }, decreasing: { marker: { color: t.divNeg } }, totals: { marker: { color: t.ink2 } },
      hovertemplate: '%{x}: %{y:.1%}<extra></extra>' }],
    layout({ yaxis: { tickformat: '.0%' }, xaxis: { tickangle: -20 } }));
    if (f.rolling) {
      const cols = Object.keys(f.rolling.cols);
      plot('f-roll', cols.map((c, i) => ({ x: f.rolling.dates, y: f.rolling.cols[c], name: lab(c).split(' (')[0], line: { color: t.s[[0, 2, 1, 6][i] ?? i], width: 2 }, hovertemplate: '%{y:.2f}<extra>' + lab(c).split(' (')[0] + '</extra>' })),
        layout({ hovermode: 'x unified', showlegend: true, yaxis: { zeroline: true, zerolinecolor: t.axis } }));
    }
    if (hsyms.length) {
      const z = hsyms.map(s => allF.map(k => fh[s].loadings[k]));
      plot('f-hold', [{ type: 'heatmap', z, x: allF.map(k => lab(k).split(' (')[0]), y: hsyms.map(shortOf), zmid: 0, zmin: -1.5, zmax: 1.5, colorscale: divScale(t), xgap: 2, ygap: 2,
        text: z.map(r => r.map(v => v.toFixed(2))), texttemplate: '%{text}', textfont: { size: 11 }, customdata: hsyms.map(s => allF.map(k => fh[s].t_stats[k])),
        hovertemplate: '%{y} · %{x}: %{z:.2f} (t %{customdata:.1f})<extra></extra>', colorbar: { thickness: 10, outlinewidth: 0 } }],
      layout({ yaxis: { autorange: 'reversed', showgrid: false }, xaxis: { side: 'top', showgrid: false } }));
    }
    bindSegs(el, { model: v => { S.model = v; render(); } });
  }

  // ------------------------------------------------------------------ COUNTRIES
  const RATING_BUCKETS = ['Aaa', 'Aa', 'A', 'Baa', 'Ba', 'B', 'Caa or lower', 'Unrated / other'];
  const ratingBucket = r => { if (!r) return 'Unrated / other'; const m = String(r).match(/^(Aaa|Aa|A|Baa|Ba|B|Caa|Ca|C)/); if (!m) return 'Unrated / other'; return ['Caa', 'Ca', 'C'].includes(m[1]) ? 'Caa or lower' : m[1]; };
  function renderCountries(el) {
    const t = T(); const cs = D.country_summary || {}; const rows = D.country;
    const real = rows.filter(r => !['Other', 'Unclassified'].includes(r.country));
    const regions = {}; rows.forEach(r => { const k = r.region || 'Other / unclassified'; regions[k] = (regions[k] || 0) + r.weight; });
    const buckets = {}; rows.forEach(r => { const k = ratingBucket(r.rating); buckets[k] = (buckets[k] || 0) + r.weight; });
    const k = S.cSort.key;
    const sorted = rows.filter(r => r.weight >= 0.0005).sort((a, b) => { const x = a[k], y = b[k]; if (typeof x === 'string' || typeof y === 'string') return S.cSort.dir * String(x ?? '').localeCompare(String(y ?? '')); return S.cSort.dir * ((ok(x) ? x : -1) - (ok(y) ? y : -1)); });
    const arr = key => (S.cSort.key === key ? `<span class="arr">${S.cSort.dir > 0 ? '▲' : '▼'}</span>` : '');
    const th = (key, l, c = '') => `<th data-k="${key}" class="${c}">${l}${arr(key)}</th>`;
    const ctable = `<table class="sortable" id="c-table"><thead><tr>${th('country', 'Country', 'l')}${th('weight', 'Exposure')}${th('region', 'Region', 'l')}${th('rating', "Moody's", 'l')}${th('default_spread', 'Default spread')}${th('crp', 'Country risk premium')}${th('total_erp', 'Equity risk premium')}${th('currency', 'Currency', 'l')}<th class="l">Via</th></tr></thead><tbody>${sorted.map(r => `<tr><td class="l"><b>${esc(r.country)}</b></td><td>${F.pct(r.weight)}</td><td class="l mut">${esc(r.region || '–')}</td><td class="l">${esc(r.rating || '–')}</td><td>${F.pct(r.default_spread, 2)}</td><td>${F.pct(r.crp, 2)}</td><td>${F.pct(r.total_erp, 2)}</td><td class="l">${esc(r.currency || '')}</td><td class="l wrap-txt tk" style="max-width:260px">${r.holdings.slice(0, 3).map(h => esc(h.name) + ' ' + F.pct(h.weight)).join(', ')}</td></tr>`).join('')}</tbody></table>`;
    const metricOpts = [['weight', 'Exposure'], ['crp', 'Country risk premium'], ['total_erp', 'Equity risk premium']];
    el.innerHTML = `
      <div class="kpis">
        ${kpi('Weighted country risk premium', F.pct(cs.weighted_crp, 2), 'Exposure-weighted (Damodaran)', '', 'sm')}
        ${kpi('Weighted equity risk premium', F.pct(cs.weighted_erp, 2), 'Mature market + country premium', '', 'sm')}
        ${kpi('Higher-risk countries', F.pct(cs.em_weight, 0), 'Exposure with CRP above 2%', '', 'sm')}
        ${kpi('Sub-investment grade', F.pct(cs.below_inv_grade, 1), "Moody's Ba1 or lower", '', 'sm')}
        ${kpi(`${esc(D.meta.base)} countries`, F.pct(cs.home_bias, 0), 'Home-currency exposure', '', 'sm')}
        ${kpi('Countries', real.length, 'with look-through exposure', '', 'sm')}
      </div>
      <div class="gap"></div>
      ${card('Look-through exposure map', `<div class="controls" style="margin:0 0 4px">${seg('mapMetric', metricOpts, S.mapMetric)}</div>${chart('c-map', 420)}`)}
      <div class="gap"></div>
      <div class="grid g3">
        ${card('By region', chart('c-region', 260))}
        ${card("By sovereign rating (Moody's)", chart('c-rating', 260))}
        ${card('Exposure vs country risk', chart('c-bubble', 260), 'Bubble size = exposure')}
      </div>
      <h2 class="sec">Country risk table</h2>
      <div class="card flush"><div class="tbl-wrap">${ctable}</div></div>
      <h2 class="sec">Currencies and sectors</h2>
      <div class="grid g2">
        ${card('Currency exposure', chart('c-ccy', 320), 'Economic (where the companies are) vs listing currency')}
        ${card('Sectors (ETF look-through)', chart('c-sector', 320))}
      </div>`;
    const names = { Korea: 'South Korea' };
    const mv = real.map(r => (S.mapMetric === 'weight' ? r.weight : r[S.mapMetric]));
    plot('c-map', [{ type: 'choropleth', locationmode: 'country names', locations: real.map(r => names[r.country] || r.country), z: mv,
      colorscale: seqScale(t), marker: { line: { color: t.card, width: 0.5 } }, colorbar: { tickformat: S.mapMetric === 'weight' ? '.0%' : '.1%', thickness: 10, len: 0.7, outlinewidth: 0 },
      customdata: real.map(r => [F.pct(r.weight), r.rating || '–', F.pct(r.crp, 2)]), hovertemplate: '<b>%{location}</b><br>Exposure %{customdata[0]}<br>Moody\'s %{customdata[1]} · CRP %{customdata[2]}<extra></extra>' }],
    layout({ margin: { l: 0, r: 0, t: 0, b: 0 }, geo: { showframe: false, showcoastlines: false, projection: { type: 'natural earth' }, lataxis: { range: [-58, 85] }, bgcolor: 'rgba(0,0,0,0)', landcolor: t.card2, showland: true, showcountries: true, countrycolor: t.line, lakecolor: 'rgba(0,0,0,0)' } }));
    const hbar = (id, obj, color) => { const e = Object.entries(obj).sort((a, b) => a[1] - b[1]); plot(id, [{ type: 'bar', orientation: 'h', y: e.map(x => x[0]), x: e.map(x => x[1]), marker: { color: color || t.s[0], cornerradius: 4 }, text: e.map(x => F.pct(x[1])), textposition: 'outside', cliponaxis: false, textfont: { color: t.ink2, size: 11 }, hovertemplate: '%{y}: %{x:.1%}<extra></extra>' }], layout({ xaxis: { tickformat: '.0%', range: [0, Math.max(...e.map(x => x[1])) * 1.25] }, yaxis: { showgrid: false } })); };
    hbar('c-region', regions);
    const bk = {}; RATING_BUCKETS.forEach(b => { if (buckets[b]) bk[b] = buckets[b]; });
    const be = RATING_BUCKETS.filter(b => bk[b]).reverse();
    plot('c-rating', [{ type: 'bar', orientation: 'h', y: be, x: be.map(b => bk[b]), marker: { color: be.map(b => (['Aaa', 'Aa', 'A', 'Baa'].includes(b) ? t.s[0] : b.startsWith('Unrated') ? t.mut : t.divNeg)), cornerradius: 4 }, text: be.map(b => F.pct(bk[b])), textposition: 'outside', cliponaxis: false, textfont: { color: t.ink2, size: 11 }, hovertemplate: '%{y}: %{x:.1%}<extra></extra>' }],
      layout({ xaxis: { tickformat: '.0%', range: [0, Math.max(...be.map(b => bk[b])) * 1.25] }, yaxis: { showgrid: false } }));
    const bb = real.filter(r => ok(r.crp));
    const mw = Math.max(...bb.map(r => r.weight), 0.01);
    plot('c-bubble', [{ type: 'scatter', mode: 'markers+text', x: bb.map(r => r.crp), y: bb.map(r => r.weight), text: spread(bb.map(r => r.crp), bb.map(r => r.weight), bb.map(r => r.country), bb.map(r => r.weight), 300, 190), textposition: 'top center', textfont: { size: 10, color: t.ink2 },
      marker: { size: bb.map(r => 8 + 34 * Math.sqrt(r.weight / mw)), color: rgba(t.s[0], 0.5), line: { color: t.card, width: 2 } }, customdata: bb.map(r => r.country), hovertemplate: '%{customdata}: exposure %{y:.1%}, CRP %{x:.2%}<extra></extra>' }],
    layout({ xaxis: { tickformat: '.1%', title: { text: 'Country risk premium' } }, yaxis: { tickformat: '.0%', title: { text: 'Exposure' } } }));
    const ccys = [...new Set([...Object.keys(D.econ_currency), ...Object.keys(D.listing_currency)])].sort((a, b) => (D.econ_currency[b] || 0) - (D.econ_currency[a] || 0)).filter(c => (D.econ_currency[c] || 0) > 0.004 || (D.listing_currency[c] || 0) > 0.004).slice(0, 14);
    plot('c-ccy', [
      { type: 'bar', x: ccys, y: ccys.map(c => D.econ_currency[c] || 0), name: 'Economic', marker: { color: t.s[0], cornerradius: 4 }, hovertemplate: '%{x}: %{y:.1%}<extra>Economic</extra>' },
      { type: 'bar', x: ccys, y: ccys.map(c => D.listing_currency[c] || 0), name: 'Listing', marker: { color: t.s[1], cornerradius: 4 }, hovertemplate: '%{x}: %{y:.1%}<extra>Listing</extra>' },
    ], layout({ barmode: 'group', bargap: 0.3, bargroupgap: 0.06, showlegend: true, yaxis: { tickformat: '.0%' } }));
    hbar('c-sector', D.sector);
    $$('#c-table th[data-k]', el).forEach(thEl => thEl.addEventListener('click', () => { const key = thEl.dataset.k; S.cSort = { key, dir: S.cSort.key === key ? -S.cSort.dir : (['country', 'region', 'rating', 'currency'].includes(key) ? 1 : -1) }; render(); }));
    bindSegs(el, { mapMetric: v => { S.mapMetric = v; render(); } });
  }

  // ------------------------------------------------------------------ ACTIVITY
  function renderActivity(el) {
    const t = T(); const act = D.activity; const a = D.account;
    const mrows = act.monthly || [];
    const last12 = mrows.slice(-12);
    const s12 = k => sum(last12.map(r => r[k] || 0));
    const q = S.tSearch.toLowerCase();
    let trades = act.trades.filter(x => (S.tSide === 'all' || x.side === S.tSide) && (!q || (x.name + ' ' + x.ticker).toLowerCase().includes(q)));
    const nTrades = trades.length; trades = trades.slice(0, S.tLimit);
    const ttable = `<table><thead><tr><th class="l">Date</th><th class="l">Instrument</th><th class="l">Side</th><th>Quantity</th><th>Price</th><th>Value</th><th>Realised</th><th class="l">Via</th></tr></thead><tbody>${trades.map(x => `<tr><td class="l">${F.date(x.date)}</td><td class="l"><div class="nm" style="min-width:140px">${esc(x.name)}</div><div class="tk">${esc(x.ticker)}</div></td><td class="l"><span class="pill ${x.side === 'BUY' ? 'buy' : 'sell'}">${x.side === 'BUY' ? 'Buy' : 'Sell'}</span></td><td>${F.qty(x.qty)}</td><td>${F.num(x.price, 2)} <span class="tk">${esc(x.currency || '')}</span></td><td>${F.money(x.value, 2)}</td><td class="${toneM(x.realised)}">${x.side === 'SELL' ? F.money(x.realised, 2, true) : ''}</td><td class="l tk">${esc((x.source || '').toLowerCase())}</td></tr>`).join('')}</tbody></table>`;
    const pos = (act.positions || []).slice().sort((x, y) => (y.realised || 0) - (x.realised || 0));
    const ptable = `<table><thead><tr><th class="l">Instrument</th><th class="l">Status</th><th class="l">First trade</th><th class="l">Last trade</th><th>Trades</th><th>Bought</th><th>Sold</th><th>Realised P/L</th></tr></thead><tbody>${pos.map(p => `<tr><td class="l"><div class="nm" style="min-width:140px">${esc(p.name)}</div><div class="tk">${esc(p.ticker)}</div></td><td class="l">${p.open ? '<span class="pill buy">Open</span>' : '<span class="pill">Closed</span>'}</td><td class="l">${F.date(p.first)}</td><td class="l">${F.date(p.last)}</td><td>${p.trades}</td><td>${F.money(p.bought)}</td><td>${F.money(p.sold)}</td><td class="${tone(p.realised)}">${F.money(p.realised, 2, true)}</td></tr>`).join('')}</tbody><tr class="tfoot"><td class="l">Total</td><td></td><td></td><td></td><td>${sum(pos.map(p => p.trades || 0))}</td><td>${F.money(sum(pos.map(p => p.bought || 0)))}</td><td>${F.money(sum(pos.map(p => p.sold || 0)))}</td><td class="${tone(sum(pos.map(p => p.realised || 0)))}">${F.money(sum(pos.map(p => p.realised || 0)), 2, true)}</td></tr></table>`;
    const dtable = act.dividends.length ? `<table><thead><tr><th class="l">Paid</th><th class="l">Instrument</th><th>Shares</th><th>Per share</th><th>Amount</th></tr></thead><tbody>${act.dividends.map(d => `<tr><td class="l">${F.date(d.date)}</td><td class="l">${esc(d.name)}</td><td>${F.qty(d.quantity)}</td><td>${F.num(d.per_share, 4)}</td><td>${F.money(d.amount, 2)}</td></tr>`).join('')}</tbody></table>` : '<p class="mut">No dividends received yet.</p>';
    el.innerHTML = `
      <div class="kpis">
        ${kpi('Net money in (all time)', F.money(a.net_deposits), 'Deposits − withdrawals − card spending + refunds ± CFD transfers')}
        ${kpi('Gain on money put in', F.money(a.total_value - (a.net_deposits || 0), 0, true), 'Account value − net money in', tone(a.total_value - (a.net_deposits || 0)))}
        ${kpi('Deposited, 12 months', F.money(s12('deposits')), `Withdrawn ${F.money(-s12('withdrawals'))}`)}
        ${kpi('Interest, 12 months', F.money(s12('interest')), `≈ ${F.pct(s12('interest') / Math.max(a.cash, 1), 1)} on today’s cash`)}
        ${kpi('Dividends, 12 months', F.money(s12('dividends')), `${act.dividends.length} payments on record`)}
        ${kpi('Realised P/L (all time)', F.money(a.realized_pl, 0, true), 'Per Trading 212', tone(a.realized_pl))}
      </div>
      <div class="gap"></div>
      ${card('Monthly cash flows', chart('a-flows', 300), 'Money in and out of the account')}
      <div class="gap"></div>
      <div class="grid g2">
        ${card('Monthly investing', chart('a-invest', 260), 'Buys and sells')}
        ${card('Monthly income', chart('a-income', 260), 'Interest on cash and dividends')}
      </div>
      <h2 class="sec">Trades</h2>
      <div class="controls"><input type="search" id="t-search" placeholder="Search trades…" value="${esc(S.tSearch)}">${seg('tSide', [['all', 'All'], ['BUY', 'Buys'], ['SELL', 'Sells']], S.tSide)}<span class="card-s">${nTrades} trades</span></div>
      <div class="card flush"><div class="tbl-wrap">${ttable}</div>${nTrades > S.tLimit ? `<div style="padding:10px 14px"><button class="btn" id="t-more">Show more</button></div>` : ''}</div>
      <h2 class="sec">Positions and realised P/L</h2>
      <div class="card flush"><div class="tbl-wrap">${ptable}</div></div>
      <h2 class="sec">Dividends</h2>
      <div class="card flush"><div class="tbl-wrap">${dtable}</div></div>`;
    const mx = mrows.map(r => r.month);
    plot('a-flows', [
      { type: 'bar', x: mx, y: mrows.map(r => r.deposits), name: 'Deposits', marker: { color: t.s[0] }, hovertemplate: '%{y:,.0f}<extra>Deposits</extra>' },
      { type: 'bar', x: mx, y: mrows.map(r => r.withdrawals), name: 'Withdrawals', marker: { color: t.s[1] }, hovertemplate: '%{y:,.0f}<extra>Withdrawals</extra>' },
      { type: 'bar', x: mx, y: mrows.map(r => r.transfers), name: 'CFD account', marker: { color: t.s[6] }, hovertemplate: '%{y:,.0f}<extra>CFD account</extra>' },
      { type: 'scatter', mode: 'lines+markers', x: mx, y: mrows.map(r => r.net_flow), name: 'Net', line: { color: t.ink2, width: 1.5 }, marker: { size: 6 }, hovertemplate: '%{y:,.0f}<extra>Net</extra>' },
    ], layout({ barmode: 'relative', bargap: 0.25, showlegend: true, hovermode: 'x unified', yaxis: { tickprefix: '€', tickformat: ',.0f' }, xaxis: { type: 'category', tickangle: -45 } }));
    plot('a-invest', [
      { type: 'bar', x: mx, y: mrows.map(r => -r.bought), name: 'Bought', marker: { color: t.s[0] }, hovertemplate: '%{y:,.0f}<extra>Bought</extra>' },
      { type: 'bar', x: mx, y: mrows.map(r => -r.sold), name: 'Sold', marker: { color: t.s[1] }, hovertemplate: '%{y:,.0f}<extra>Sold</extra>' },
    ], layout({ barmode: 'relative', bargap: 0.25, showlegend: true, hovermode: 'x unified', yaxis: { tickprefix: '€', tickformat: ',.0f' }, xaxis: { type: 'category', tickangle: -45 } }));
    plot('a-income', [
      { type: 'bar', x: mx, y: mrows.map(r => r.interest), name: 'Interest', marker: { color: t.s[2] }, hovertemplate: '%{y:,.2f}<extra>Interest</extra>' },
      { type: 'bar', x: mx, y: mrows.map(r => r.dividends), name: 'Dividends', marker: { color: t.s[0] }, hovertemplate: '%{y:,.2f}<extra>Dividends</extra>' },
    ], layout({ barmode: 'stack', bargap: 0.25, showlegend: true, hovermode: 'x unified', yaxis: { tickprefix: '€', tickformat: ',.0f' }, xaxis: { type: 'category', tickangle: -45 } }));
    const ts = $('#t-search', el);
    ts.addEventListener('input', () => { S.tSearch = ts.value; const p = ts.selectionStart; render(); const n = $('#t-search'); n.focus(); n.setSelectionRange(p, p); });
    const more = $('#t-more', el); if (more) more.addEventListener('click', () => { S.tLimit += 100; render(); });
    bindSegs(el, { tSide: v => { S.tSide = v; render(); } });
  }

  // ------------------------------------------------------------------ SAVINGS
  // Fixed colour per bucket (colour follows the bucket, never its rank); the rest fold into grey.
  const BUCKET_SLOT = { 'Groceries': 0, 'Eating & drinking out': 1, 'Holidays & travel': 2, 'Transport': 3, 'Clothing': 4, 'Shopping & home': 5, 'Sport & entertainment': 6 };
  const bucketColor = (b, t) => (b in BUCKET_SLOT ? t.s[BUCKET_SLOT[b]] : t.mut);
  const fold = b => (b in BUCKET_SLOT ? b : 'Everything else');
  function linreg(y) {
    const x = y.map((_, i) => i); const mx = mean(x), my = mean(y);
    const b = sum(x.map((xi, i) => (xi - mx) * (y[i] - my))) / Math.max(sum(x.map(xi => (xi - mx) ** 2)), 1e-9);
    return { slope: b, intercept: my - b * mx };
  }
  function savWindow() {
    const months = D.savings.months; const cur = new Date().toISOString().slice(0, 7);
    // The first month holds the initial deposit; it is left out unless the toggle includes it.
    const complete = months.filter((m, i) => m < cur && (S.savFirst || i > 0));
    const n = { '6M': 6, '1Y': 12, '2Y': 24 }[S.savRange] || complete.length;
    const sel = complete.slice(-n);
    return { months: sel, idx: sel.map(m => months.indexOf(m)), cur, curIdx: months.indexOf(cur) };
  }
  function renderSavings(el) {
    const t = T(); const sv = D.savings;
    if (!sv) { el.innerHTML = card('Savings', '<p class="mut">No transaction history available.</p>'); return; }
    const w = savWindow(); const pick = arr => w.idx.map(i => arr[i] || 0);
    const net = pick(sv.net_saving), spend = pick(sv.spending), inn = pick(sv.money_in), bank = pick(sv.to_bank);
    const lr = linreg(net);
    const cfdOut = -sum(sv.cfd.filter(c => c.amount < 0).map(c => c.amount)), cfdIn = sum(sv.cfd.filter(c => c.amount > 0).map(c => c.amount));
    const now = new Date(); const day = now.getDate(); const dim = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    const curSpend = w.curIdx >= 0 ? sv.spending[w.curIdx] : 0;
    const btot = sv.buckets.map(b => [b, sum(pick(sv.by_bucket[b]))]).filter(b => b[1] > 0.5).sort((a, b) => b[1] - a[1]);
    const totalSpend = sum(btot.map(b => b[1])) || 1;
    const nm = w.months.length || 1;
    const fmtM = m => F.month(m);
    const winTxt = S.savRange === 'MAX' ? 'all complete months' : `last ${nm} complete months`;

    // transactions table
    const q = S.sSearch.toLowerCase();
    let tx = sv.card.filter(c => (S.sBucket === 'all' || c.bucket === S.sBucket) && (!q || (c.merchant + ' ' + c.bucket + ' ' + c.category).toLowerCase().includes(q)));
    const nTx = tx.length; const txSum = sum(tx.map(c => c.amount)); tx = tx.slice(0, S.sLimit);
    const trips = sv.trips;
    const tripName = id => { const tr = trips[id]; return tr ? `${F.date(tr.start)}` : ''; };
    const txTable = `<table><thead><tr><th class="l">Date</th><th class="l">Merchant</th><th class="l">Bucket</th><th class="l">Card category</th><th>Amount</th></tr></thead><tbody>${tx.map(c => `<tr><td class="l">${F.date(c.date)}</td><td class="l"><div class="nm" style="min-width:160px">${esc(c.merchant)}</div>${c.trip != null ? `<div class="tk">Trip of ${tripName(c.trip)}</div>` : ''}</td><td class="l"><span class="pill" style="box-shadow:inset 3px 0 0 ${bucketColor(c.bucket, t)}">${esc(c.bucket)}</span></td><td class="l tk">${esc((c.category || '').replace(/_/g, ' ').toLowerCase())}</td><td class="${c.amount < 0 ? 'pos' : ''}">${F.money(c.amount, 2)}</td></tr>`).join('')}</tbody></table>`;
    const tripT = trips.length ? `<table><thead><tr><th class="l">Dates</th><th class="l">Travel signals</th><th>Transactions</th><th>Spent</th></tr></thead><tbody>${[...trips].reverse().map(tr => `<tr><td class="l">${F.date(tr.start)}${tr.end !== tr.start ? ' – ' + F.date(tr.end) : ''}</td><td class="l wrap-txt">${tr.anchors.map(esc).join(', ')}</td><td>${tr.transactions}</td><td>${F.money(tr.spend)}</td></tr>`).join('')}</tbody></table>` : '<p class="mut">No trips detected.</p>';
    const merchT = `<table><thead><tr><th class="l">Merchant</th><th class="l">Bucket</th><th>Payments</th><th>Total</th><th class="l">Last</th></tr></thead><tbody>${sv.merchants.slice(0, 25).map(m => `<tr><td class="l">${esc(m.merchant)}</td><td class="l tk">${esc(m.bucket)}</td><td>${m.count}</td><td>${F.money(m.spend)}</td><td class="l tk">${F.date(m.last)}</td></tr>`).join('')}</tbody></table>`;
    let cum = 0; const cfdRows = sv.cfd.map(c => ({ ...c, cum: (cum += c.amount) }));
    const cfdT = `<table><thead><tr><th class="l">Date</th><th class="l">Direction</th><th>Amount</th><th>Net to CFD so far</th></tr></thead><tbody>${[...cfdRows].reverse().map(c => `<tr><td class="l">${F.date(c.date)}</td><td class="l">${c.amount < 0 ? '<span class="pill sell">To CFD</span>' : '<span class="pill buy">From CFD</span>'}</td><td>${F.money(Math.abs(c.amount), 2)}</td><td>${F.money(-c.cum, 0)}</td></tr>`).join('')}</tbody></table>`;

    el.innerHTML = `
      <div class="controls">${seg('savRange', [['6M', '6 months'], ['1Y', '12 months'], ['2Y', '24 months'], ['MAX', 'All']], S.savRange)}
        <span title="${esc(`${fmtM(sv.months[0])}: net ${F.money(sv.net_saving[0])}, usually the initial deposit`)}">${seg('savFirst', [[0, `Without ${fmtM(sv.months[0])}`], [1, `With ${fmtM(sv.months[0])}`]], S.savFirst ? 1 : 0)}</span>
        <span class="card-s">Net saving = deposits + cashback + refunds − card spending − withdrawals to your bank. CFD transfers and investment returns are shown separately.</span></div>
      <div class="kpis">
        ${kpi('Net saving / month', F.money(mean(net)), `Average, ${winTxt}`, tone(mean(net)))}
        ${kpi('Saved in period', F.money(sum(net), 0, true), `${fmtM(w.months[0])} – ${fmtM(w.months[nm - 1])}`, tone(sum(net)))}
        ${kpi('Trend', F.money(lr.slope, 0, true) + ' / month', `Each month vs the one before (fitted line)`, tone(lr.slope))}
        ${kpi('Card spending / month', F.money(mean(spend)), `Money in ${F.money(mean(inn))} / month`)}
        ${kpi('This month so far', F.money(curSpend), `Pace ${F.money(curSpend / Math.max(day, 1) * dim)} vs avg ${F.money(mean(spend))}`, curSpend / Math.max(day, 1) * dim > mean(spend) * 1.1 ? 'neg' : '')}
        ${kpi('Net sent to CFD account', F.money(cfdOut - cfdIn), `Sent ${F.money(cfdOut)} · returned ${F.money(cfdIn)}`, '')}
      </div>
      <div class="gap"></div>
      <div class="grid g2">
        ${card('Net saving per month', `<div class="legend" style="margin-bottom:4px"><span><i style="background:${t.s[0]}"></i>Saved</span><span><i style="background:${t.divNeg}"></i>Dissaved</span><span><i style="background:${t.ink};height:3px"></i>3-month average</span><span><i style="background:${t.mut};height:2px"></i>Trend</span>${w.curIdx >= 0 ? `<span><i style="background:${rgba(t.s[0], 0.45)}"></i>${esc(fmtM(w.cur))} so far (not in averages)</span>` : ''}</div>${chart('s-net', 280)}`)}
        ${card('Money in vs money out', `<div class="legend" style="margin-bottom:4px"><span><i style="background:${t.s[0]}"></i>Money in</span><span><i style="background:${t.s[1]}"></i>Card spending</span><span><i style="background:${t.s[3]}"></i>To bank account</span></div>${chart('s-inout', 280)}`)}
      </div>
      <div class="gap"></div>
      <div class="grid g-main">
        ${card('Spending by bucket per month', `<div class="legend" style="margin-bottom:4px">${[...Object.keys(BUCKET_SLOT), 'Everything else'].map(b => `<span><i style="background:${bucketColor(b, t)}"></i>${esc(b)}</span>`).join('')}</div>${chart('s-stack', 300)}`)}
        ${card('Where the money goes', chart('s-buckets', 300), `${winTxt} · click a bar to see its payments`)}
      </div>
      <div class="gap"></div>
      <div class="grid g2">
        ${card('Cumulative net saving', chart('s-cum', 240), S.savFirst ? 'All months' : `From ${fmtM(sv.months[Math.min(1, sv.months.length - 1)])}, without the first month`)}
        ${card('CFD account', `${chart('s-cfd', 240)}<p class="note">Transfers between this account and your Trading 212 CFD account. The CFD account's own balance and P/L are not available through the API, so whether these trades made money isn't visible here.</p>`, `${sv.cfd.length} transfers`)}
      </div>
      <h2 class="sec">Holidays and trips <span class="card-s" style="font-weight:400">detected from flights, hotels, ski lifts, car hire; eating out and groceries during a trip count as holiday spending</span></h2>
      ${card('', `<div class="tbl-wrap">${tripT}</div>`)}
      <h2 class="sec">Card payments</h2>
      <div class="controls"><input type="search" id="s-search" placeholder="Search merchants…" value="${esc(S.sSearch)}">
        <label class="select"><span>Bucket</span><select id="s-bucket"><option value="all">All</option>${sv.buckets.map(b => `<option ${S.sBucket === b ? 'selected' : ''}>${esc(b)}</option>`).join('')}</select></label>
        <span class="card-s">${nTx} payments · ${F.money(txSum)}</span></div>
      <div class="card flush"><div class="tbl-wrap">${txTable}</div>${nTx > S.sLimit ? '<div style="padding:10px 14px"><button class="btn" id="s-more">Show more</button></div>' : ''}</div>
      <div class="gap"></div>
      <div class="grid g2">
        ${card('Top merchants (all time)', `<div class="tbl-wrap">${merchT}</div>`, 'Wrong bucket? Add the merchant under [spending.merchants] in config.toml')}
        ${card('CFD transfers', `<div class="tbl-wrap" style="max-height:520px;overflow:auto">${cfdT}</div>`)}
      </div>`;

    // charts: the complete months plus the month in progress (lighter, “so far”); averages and the trend use complete months only
    const cidx = w.curIdx >= 0 ? [...w.idx, w.curIdx] : w.idx; const hasCur = w.curIdx >= 0;
    const xm = cidx.map((i, k) => fmtM(sv.months[i]) + (hasCur && k === cidx.length - 1 ? ' (so far)' : ''));
    const pickC = arr => cidx.map(i => arr[i] || 0);
    const netC = pickC(sv.net_saving), innC = pickC(sv.money_in), spendC = pickC(sv.spending), bankC = pickC(sv.to_bank);
    const op = cidx.map((_, k) => (hasCur && k === cidx.length - 1 ? 0.45 : 1));
    const avg3 = net.map((_, i) => (i >= 2 ? mean(net.slice(i - 2, i + 1)) : null));
    plot('s-net', [
      { type: 'bar', x: xm, y: netC, marker: { color: netC.map(v => (v >= 0 ? t.s[0] : t.divNeg)), opacity: op, cornerradius: 3 }, hovertemplate: '%{x}: %{y:,.0f}<extra>Net saving</extra>' },
      { x: xm.slice(0, net.length), y: avg3, mode: 'lines', line: { color: t.ink, width: 2 }, hovertemplate: '%{y:,.0f}<extra>3-month average</extra>' },
      { x: xm.slice(0, net.length), y: net.map((_, i) => lr.intercept + lr.slope * i), mode: 'lines', line: { color: t.mut, width: 1.5, dash: 'dash' }, hoverinfo: 'skip' },
    ], layout({ hovermode: 'x unified', bargap: 0.3, yaxis: { tickprefix: '€', tickformat: ',.0f', zeroline: true, zerolinecolor: t.axis }, xaxis: { type: 'category' } }));
    plot('s-inout', [
      { type: 'bar', x: xm, y: innC, name: 'Money in', marker: { color: t.s[0], opacity: op, cornerradius: 3 }, hovertemplate: '%{y:,.0f}<extra>Money in</extra>' },
      { type: 'bar', x: xm, y: spendC, name: 'Card spending', marker: { color: t.s[1], opacity: op, cornerradius: 3 }, hovertemplate: '%{y:,.0f}<extra>Card spending</extra>' },
      { type: 'bar', x: xm, y: bankC.map(v => -v), name: 'To bank account', marker: { color: t.s[3], opacity: op, cornerradius: 3 }, hovertemplate: '%{y:,.0f}<extra>To bank account</extra>' },
    ], layout({ hovermode: 'x unified', barmode: 'group', bargap: 0.25, bargroupgap: 0.05, yaxis: { tickprefix: '€', tickformat: ',.0f' }, xaxis: { type: 'category' } }));
    const folded = {}; sv.buckets.forEach(b => { const f = fold(b); folded[f] = (folded[f] || cidx.map(() => 0)).map((v, i) => v + (sv.by_bucket[b][cidx[i]] || 0)); });
    const order = [...Object.keys(BUCKET_SLOT), 'Everything else'].filter(b => folded[b]);
    plot('s-stack', order.map(b => ({ type: 'bar', x: xm, y: folded[b], name: b, marker: { color: bucketColor(b, t), opacity: op }, hovertemplate: '%{y:,.0f}<extra>' + esc(b) + '</extra>' })),
      layout({ barmode: 'stack', bargap: 0.25, hovermode: 'x unified', yaxis: { tickprefix: '€', tickformat: ',.0f' }, xaxis: { type: 'category' } }));
    const bs = [...btot].reverse();
    plot('s-buckets', [{ type: 'bar', orientation: 'h', y: bs.map(b => b[0]), x: bs.map(b => b[1]), marker: { color: bs.map(b => bucketColor(b[0], t)), cornerradius: 4 },
      text: bs.map(b => `${F.money(b[1] / nm)}/mo · ${F.pct(b[1] / totalSpend, 0)}`), textposition: 'outside', cliponaxis: false, textfont: { size: 11, color: t.ink2 },
      hovertemplate: '%{y}: %{x:,.0f}<extra></extra>' }],
    layout({ xaxis: { tickprefix: '€', tickformat: ',.0f', range: [0, Math.max(...bs.map(b => b[1])) * 1.45] }, yaxis: { showgrid: false } }));
    const sb = document.getElementById('s-buckets'); sb.on && sb.on('plotly_click', ev => { S.sBucket = ev.points[0].y; S.sLimit = 60; render(); setTimeout(() => $('#s-search')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 50); });
    const c0 = S.savFirst ? 0 : Math.min(1, sv.months.length - 1);
    let c2 = 0; const cumAll = sv.net_saving.slice(c0).map(v => (c2 += v || 0));
    plot('s-cum', [{ x: sv.months.slice(c0).map(fmtM), y: cumAll, mode: 'lines', fill: 'tozeroy', line: { color: t.s[0], width: 2 }, fillcolor: rgba(t.s[0], 0.15), hovertemplate: '%{x}: %{y:,.0f}<extra>Cumulative net saving</extra>' }],
      layout({ yaxis: { tickprefix: '€', tickformat: ',.0f' }, xaxis: { type: 'category', nticks: 10 } }));
    if (sv.cfd.length) {
      const first = sv.cfd[0].date.slice(0, 7); const mi = sv.months.map((m, i) => (m >= first ? i : -1)).filter(i => i >= 0);
      let run = 0; const netRun = mi.map(i => (run += (sv.cfd_in[i] || 0) + (sv.cfd_out[i] || 0)));
      plot('s-cfd', [
        { type: 'bar', x: mi.map(i => fmtM(sv.months[i])), y: mi.map(i => sv.cfd_out[i] || 0), name: 'Sent to CFD', marker: { color: t.s[6], cornerradius: 3 }, hovertemplate: '%{y:,.0f}<extra>Sent to CFD</extra>' },
        { type: 'bar', x: mi.map(i => fmtM(sv.months[i])), y: mi.map(i => sv.cfd_in[i] || 0), name: 'Back from CFD', marker: { color: t.s[2], cornerradius: 3 }, hovertemplate: '%{y:,.0f}<extra>Back from CFD</extra>' },
        { x: mi.map(i => fmtM(sv.months[i])), y: netRun, mode: 'lines+markers', name: 'Running net', line: { color: t.ink2, width: 1.5 }, marker: { size: 5 }, hovertemplate: '%{y:,.0f}<extra>Running net (− = sent)</extra>' },
      ], layout({ barmode: 'relative', bargap: 0.3, showlegend: true, hovermode: 'x unified', yaxis: { tickprefix: '€', tickformat: ',.0f', zeroline: true, zerolinecolor: t.axis }, xaxis: { type: 'category' } }));
    }
    const ss = $('#s-search', el);
    ss.addEventListener('input', () => { S.sSearch = ss.value; const p = ss.selectionStart; render(); const n = $('#s-search'); n.focus(); n.setSelectionRange(p, p); });
    $('#s-bucket', el).addEventListener('change', e => { S.sBucket = e.target.value; S.sLimit = 60; render(); });
    const more = $('#s-more', el); if (more) more.addEventListener('click', () => { S.sLimit += 150; render(); });
    bindSegs(el, {
      savRange: v => { S.savRange = v; store.set('savRange', v); render(); },
      savFirst: v => { S.savFirst = !!v; store.set('savFirst', S.savFirst); render(); },
    });
  }

  // ------------------------------------------------------------------ IDEAS (suggestions + portfolio lab)
  const coreName = () => (D.meta.benchmarks.includes('MSCI ACWI') ? 'MSCI ACWI' : D.meta.default_benchmark);
  function labSeries(weights) {
    const s = D.series; const fb = s.benchmarks[D.meta.default_benchmark];
    const keys = Object.keys(weights).filter(k => weights[k] > 0); const tot = sum(keys.map(k => weights[k])) || 1;
    return s.dates.map((_, i) => sum(keys.map(k => {
      const arr = k.startsWith('B:') ? s.benchmarks[k.slice(2)] : k.startsWith('C:') ? (s.extra || {})[k.slice(2)] : s.assets[k];
      const v = arr && ok(arr[i]) ? arr[i] : fb[i];
      return weights[k] / tot * (ok(v) ? v : 0);
    })));
  }
  function labPresets() {
    const cur = { ...D.series.weights }; const core = 'B:' + coreName();
    const mix = c => { const o = {}; Object.entries(cur).forEach(([k, v]) => { o[k] = v * (1 - c); }); o[core] = c; return o; };
    const capped = {}; let left = 1; Object.entries(cur).forEach(([k, v]) => { capped[k] = Math.min(v, 0.05); left -= capped[k]; }); capped[core] = left;
    const sl = slice('holdings', '1Y'); const inv = {};
    Object.keys(cur).forEach(k => { const a = sl.idx.map(i => D.series.assets[k][i]).filter(ok); inv[k] = a.length > 20 ? 1 / std(a) : 0; });
    const it = sum(Object.values(inv)) || 1; Object.keys(inv).forEach(k => { inv[k] /= it; });
    return {
      current: ['Current', cur], core70: ['70% global core + 30% current', mix(0.7)], core50: ['50% global core + 50% current', mix(0.5)],
      capped: ['Each position max 5%, rest global', capped], invvol: ['Same funds, risk-balanced', inv], global: ['100% global index', { [core]: 1 }],
    };
  }
  function labMetrics(r, win) {
    const s = D.series; const b = s.benchmarks[D.meta.default_benchmark];
    const start = rangeStart(s.dates[s.dates.length - 1], win);
    const idx = s.dates.map((d, i) => (d > start && ok(r[i]) && ok(b[i]) ? i : -1)).filter(i => i >= 0);
    const rr = idx.map(i => r[i]), bb = idx.map(i => b[i]); const m = metrics(rr, bb, 0.95, 1);
    if (!m) return null;
    const mo = [...monthly(idx.map(i => s.dates[i]), rr).values()];
    return { ...m, worstMonth: Math.min(...mo), dates: idx.map(i => s.dates[i]), r: rr };
  }
  function recommendations() {
    const out = []; const a = D.account; const hs = D.holdings; const inv = a.invested;
    const P = labPresets(); const win = '3Y';
    const cur = labMetrics(labSeries(P.current[1]), win), c70 = labMetrics(labSeries(P.core70[1]), win);
    const isCore = h => /\b(WORLD|ACWI|US)\)/.test(h.country_method || '') && !/small|semicon|robot/i.test(h.name);
    const coreW = sum(hs.filter(isCore).map(h => h.weight));
    const rm = riskModel('3Y');
    if (cur && c70 && coreW < 0.6 && c70.vol < cur.vol * 0.97) out.push({ lvl: 'warn', title: `Build a global core: about ${F.pct(1 - c70.vol / cur.vol, 0)} less volatility`,
      body: `Broad funds are <b>${F.pct(coreW, 0)}</b> of your holdings; the rest are narrower bets. With 70% in one global index fund and your current funds as the other 30%, volatility over the last 3 years would have been <b>${F.pct(c70.vol)}</b> instead of ${F.pct(cur.vol)}, and the deepest fall ${F.pct(c70.mdd)} instead of ${F.pct(cur.mdd)}. Risk is the argument here; which mix returned more in 3 years says little about the next 10.`, preset: 'core70' });
    if (rm) {
      const rows = rm.rows;
      const hot = rows.filter(r => r.share > 0.1 && r.share / r.w > 1.3).sort((x, y) => y.share - x.share);
      if (hot.length) out.push({ lvl: 'warn', title: `Trim the risk hotspot${hot.length > 1 ? 's' : ''}: ${hot.map(r => esc(shortOf(r.sym))).join(', ')}`,
        body: hot.map(r => `<b>${esc(shortOf(r.sym))}</b> is ${F.pct(r.w, 0)} of holdings but ${F.pct(r.share, 0)} of portfolio risk (volatility ${F.pct(r.vol, 0)} a year)`).join('; ') + '. Halving such a position cuts portfolio risk by more than its weight; keep it as a deliberate satellite with a size cap (e.g. 5%).' });
      const pairs = [];
      for (let i = 0; i < rm.syms.length; i++) for (let j = i + 1; j < rm.syms.length; j++) if (rm.corr[i][j] > 0.85) pairs.push([rm.syms[i], rm.syms[j], rm.corr[i][j]]);
      if (pairs.length) out.push({ lvl: 'info', title: 'Several funds move almost in lockstep',
        body: pairs.sort((x, y) => y[2] - x[2]).slice(0, 4).map(p => `<b>${esc(shortOf(p[0]))}</b> and <b>${esc(shortOf(p[1]))}</b> move together (correlation ${F.num(p[2])})`).join('; ') + '. Pairs above ~0.95 are essentially the same exposure (one global fund covers both); pairs around 0.85 are different labels on the same growth/tech risk, so they do not diversify each other much.' });
    }
    const tiny = hs.filter(h => h.weight < 0.025);
    if (tiny.length >= 2) out.push({ lvl: 'info', title: `${tiny.length} positions under 2.5% barely move the needle`,
      body: `${tiny.map(h => esc(h.short) + ' ' + F.pct(h.weight, 1)).join(', ')}. Together ${F.pct(sum(tiny.map(h => h.weight)), 0)} of holdings. Either give each one a size that matters or fold it into a broader fund.` });
    const sv = D.savings;
    if (sv) {
      const cp = cashPlan(); const spend = cp.spend, buffer = cp.buffer, excess = cp.spare; const bm = S.bufMonths;
      if (excess > 2000) out.push({ lvl: 'info', title: `About ${F.money(excess)} of cash is above your ${bm}-month buffer`,
        body: `You spend about <b>${F.money(spend)}</b> a month from this account (card plus transfers to your bank), so ${bm} months is ~${F.money(buffer)}. You hold ${F.money(a.cash)} (${F.pct(a.cash / a.total_value, 0)} of the account), earning ~${F.pct((a.income_12m?.interest || 0) / Math.max(a.cash, 1), 1)}. If that money is long-term savings, moving the excess in gradually raises expected return; Quant → Next trades shows what to buy.` });
      else if (ok(excess) && excess < 0) out.push({ lvl: 'warn', title: `Cash is ${F.money(-excess)} below your ${bm}-month buffer`,
        body: `You spend about <b>${F.money(spend)}</b> a month from this account (card plus transfers to your bank), so ${bm} months is ~${F.money(buffer)} against ${F.money(a.cash)} in cash. At your average saving of ${F.money(cp.saving)} a month it is full in about ${F.num(cp.monthsToFill, 1)} months; keep new savings in cash until then. Change the buffer length in Quant → Next trades.` });
      const cfdNet = -sum(sv.cfd.map(c => c.amount));
      if (sv.cfd.length) out.push({ lvl: cfdNet > 0 ? 'warn' : 'info', title: `CFD account: ${F.money(Math.abs(cfdNet))} net ${cfdNet > 0 ? 'sent' : 'received'} over ${sv.cfd.length} transfers`,
        body: 'CFDs are leveraged and Trading 212 itself warns that most retail CFD accounts lose money. The API can\'t see the CFD balance, so check its result in the app; if it isn\'t clearly positive after costs, that money is better in the core portfolio.' });
    }
    const ff = D.factors.models['FF5 + Momentum'];
    if (ff && Math.abs(ff.alpha_t) < 2) out.push({ lvl: 'good', title: 'The tilts have not produced reliable extra return',
      body: `After adjusting for market, size, value, profitability, investment and momentum, alpha is ${F.pct(ff.alpha_ann, 1, true)} a year with t-stat ${F.num(ff.alpha_t, 1)} (not significant), and ${F.pct(1 - ff.r2, 0)} of the variance is stock-specific noise. That is the usual result: a few years of data rarely prove skill.` });
    const ter = fundAgg(D.series.weights).ter;
    if (ok(ter) && ter > 0.0025) out.push({ lvl: 'info', title: `Your funds cost ${F.pct(ter, 2)} a year on average`,
      body: `That is about <b>${F.money(ter * inv)}</b> a year on your holdings. Broad index funds cost roughly 0.1–0.2%. A higher fee is only worth paying for an exposure with its own reason to exist, like the strategies above.` });
    return out;
  }
  const ST_V = { supported: ['good', '✓', 'Supported'], promising: ['warn', '~', 'Promising'], rejected: ['crit', '✕', 'Rejected'] };
  const ST_F = { SMB: 'size', HML: 'value', RMW: 'profitability', CMA: 'investment' };
  function strategyAction(s) { // what the strategy means for this portfolio: your own targets and cash buffer always come first
    const inv = D.account.invested, cp = cashPlan(), n = s.now || {}, f = s.fit;
    if (s.verdict === 'rejected') {
      const extra = s.kind === 'vol' && ok(n.equity_share) ? ` For reference, the rule would hold ${F.pct(n.equity_share, 0)} equities today (volatility ${F.pct(n.volatility, 0)}).`
        : s.kind === 'dip' && ok(n.drawdown) ? ` For reference, ${esc(D.meta.default_benchmark)} is ${F.pct(Math.abs(n.drawdown), 1)} below its three-year high.`
          : s.kind === 'contrarian' && n.laggards ? ` For reference, the laggards are now ${n.laggards.map(k => ST_F[k]).join(' and ')}.` : '';
      return ['info', `<b>No trade.</b> The logic sounds reasonable, but the evidence does not support paying for it.${extra}`];
    }
    if (s.kind === 'assets') {
      const held = g => sum((D.quant?.candidates || []).filter(c => c.group === g).map(c => D.series.weights[c.symbol] || 0));
      return ['info', `This changes your whole mix, so decide it as a target rather than a trade. You hold about <b>${F.pct(held('Bonds'), 0)}</b> bonds and <b>${F.pct(held('Gold'), 0)}</b> gold (known funds only), against 25% and 15% in the rule. A smaller version keeps the logic at lower cost to expected return.`];
    }
    if (!f) return ['info', 'Your factor loadings are not available, so the fit cannot be judged.'];
    if (s.verdict === 'promising') return ['info', `<b>Watch, don't buy yet.</b> It misses ${Object.values(s.tests).filter(v => v !== true).length} of the 6 tests${s.plan_edge < 0.005 ? ', and the edge left to plan on is too small to be worth a trade' : ''}. You have ${F.pct(f.have, 0)} of this tilt now.`];
    if (f.have >= 0.5) return ['good', `<b>You already have ${F.pct(Math.min(f.have, 9.99), 0)} of this tilt.</b> No trade needed.`];
    const first = (D.rebalance || []).filter(r => r.status !== 'in band' && r.action === 'Buy' && r.trade_value);
    const fund = f.funds.find(x => { const p = policyOf(x.symbol); return !p || p.status !== 'in band'; });
    if (!f.funds.length) return ['info', 'None of the funds in your list clearly carries this tilt. Add candidates under <code>[analysis.candidates]</code> or ask the agent to find one.'];
    if (!fund) return ['info', 'The matching funds are inside your own target bands, so your rules say to leave them alone.'];
    const need = fund.share > 0.55 ? inv * (0.5 - f.have) / (fund.share - 0.5) : Infinity;
    const reserved = sum(first.map(r => Math.abs(r.trade_value))), free = Math.max(0, cp.investable - reserved);
    const pilot = Math.floor(Math.min(need, 0.05 * inv, free) / 50) * 50;
    const why = `You have ${F.pct(f.have, 0)} of this tilt now. <b>${esc(fund.name)}</b> (${esc(fund.symbol)}) ${fund.share >= 1 ? 'carries the full tilt' : `carries ${F.pct(fund.share, 0)} of it`}.${Object.keys(fund.side_bets).length ? ` It also brings a bet the strategy does not ask for: ${Object.entries(fund.side_bets).map(([k, v]) => `${ST_F[k]} ${F.num(v, 1)}`).join(', ')}.` : ''}`;
    const order = first.length ? ` Your own targets come first (${first.map(r => esc(r.name)).join(', ')}: ${F.money(reserved)}).` : '';
    if (pilot < 100) return ['info', `${why}${order} There is no spare cash above your buffer for a pilot now; new savings could build it.`];
    return ['good', `${why}${order} <b>Pilot: up to ${F.money(pilot)}</b>, at most 5% of your holdings and only from cash above your buffer.`];
  }
  function strategyDetail(s) {
    const L = s.later_is_publication ? `since publication (${s.since})` : 'in the later half of the data';
    const tests = [
      ['edge', 'Beats a fair rival after costs', `${F.pct(s.alpha, 1, true)} a year, t ${F.num(s.t, 1)} (needs 2)`],
      ['later', 'Still worked later', `${F.pct(s.later_alpha, 1, true)} a year ${L}, t ${F.num(s.later_t, 1)}${s.later_alpha > 0 && s.later_t < 2 ? ': positive, but not proof on its own' : ''}`],
      ['regions', 'Works in several regions', Object.entries(s.regions).map(([k, v]) => `${k} ${F.pct(v.alpha, 1, true)}`).join(' · ')],
      ['settings', 'Does not depend on exact settings', `positive in ${F.pct(s.settings_positive, 0)} of ${s.settings_n} nearby versions`],
      ['not_momentum', 'Is not momentum in disguise', `${F.pct(s.alpha_ex_momentum, 1, true)} a year after removing momentum`],
      ['many_tries', 'Survives the number of ideas tried', `t ${F.num(s.t, 1)} against ${F.num(s.bar_t, 1)} for ${s.tries} strategies`]];
    const mark = v => (v === true ? '<span class="pos">✓</span>' : v === false ? '<span class="neg">✕</span>' : '<span class="mut">–</span>');
    const [lvl, act] = strategyAction(s), inv = D.account.invested;
    return `<div class="st-body"><div class="st-cols"><div>
        <p><b>Why it should work.</b> ${esc(s.logic)}</p><p><b>Who is on the other side.</b> ${esc(s.other_side)}</p><p><b>Why it persists.</b> ${esc(s.persists)}</p>
        <p><b>The rule.</b> ${esc(s.rule)}</p><p><b>When to stop.</b> ${esc(s.kill)}</p><p class="note">${esc(s.source)}</p></div>
      <div><table class="st-tests"><tbody>${tests.map(([k, l, v]) => `<tr><td>${mark(s.tests[k])}</td><td class="l"><b>${l}</b><br><span class="mut">${v}</span></td></tr>`).join('')}</tbody></table></div></div>
      ${chart('st-curve', 220)}
      <p class="note">Cumulative edge over the rival at equal market exposure, after costs, ${esc(s.region)} data, ${s.start.slice(0, 4)}–${s.end.slice(0, 4)}. Longest wait for a new high: ${F.num(s.longest_wait, 0)} years. Deepest fall ${F.pct(s.max_dd, 0)}, rival ${F.pct(s.rival_max_dd, 0)}.</p>
      ${s.plan_edge > 0 && s.verdict !== 'rejected' ? `<p><b>What to plan on:</b> ${F.pct(s.plan_edge, 1)} a year at full size, about ${F.money(s.plan_edge * inv)} on your holdings, give or take ${F.pct(s.te, 1)} in a normal year.${ok(s.years_to_know) ? ` At that rate it would take ${s.years_to_know > 100 ? 'more than 100' : `about ${F.num(s.years_to_know, 0)}`} years of your own results to prove it works.` : ''}</p>` : ''}
      <div class="verdict ${lvl}"><span class="badge ${lvl}">${{ info: 'i', good: '✓' }[lvl]}</span><div>${act}</div></div>
      <button class="btn" data-st-ask="${esc(s.id)}" style="margin-top:12px">Challenge this with the agent</button></div>`;
  }
  function strategyLab() {
    const L = D.strategies; if (!L || !L.strategies.length) return card('Strategy lab', '<p class="mut">Not available: the long-run factor data could not be loaded. Refresh to try again.</p>');
    const n = v => L.strategies.filter(s => s.verdict === v).length;
    const open = S.strat === undefined ? L.strategies[0].id : S.strat;
    const trials = L.trials || [];
    return card('Strategy lab', `<p class="note" style="margin:0 0 12px">Each strategy starts from a reason why the return should exist, then has to pass six tests on decades of data. ${n('supported')} supported, ${n('promising')} promising, ${n('rejected')} rejected. Rejections are shown on purpose: they are ideas you can stop paying for.</p>
      <div class="st-list">${L.strategies.map(s => { const [b, ic, l] = ST_V[s.verdict]; const on = s.id === open; return `<div class="st ${on ? 'on' : ''}"><button class="st-h" data-st="${esc(s.id)}" aria-expanded="${on}"><span class="badge ${b}">${ic}</span><span class="st-n"><b>${esc(s.name)}</b><span class="mut">${l} · passes ${Object.values(s.tests).filter(v => v === true).length} of 6 tests</span></span><span class="st-e"><b class="${s.alpha > 0 ? 'pos' : 'neg'}">${F.pct(s.alpha, 1, true)}</b><span class="mut">edge a year</span></span></button>${on ? strategyDetail(s) : ''}</div>`; }).join('')}</div>
      ${trials.length ? `<h3 class="st-sub">Strategies the agent tested</h3><div class="tbl-wrap"><table><thead><tr><th class="l">Idea</th><th class="l">Verdict</th><th>Edge a year</th><th>t</th></tr></thead><tbody>${trials.map(x => `<tr><td class="l wrap-txt"><b>${esc(x.name)}</b><br><span class="mut">${esc(x.logic)}</span></td><td class="l">${(ST_V[x.verdict] || [])[2] || ''}</td><td>${F.pct(x.alpha, 1, true)}</td><td>${F.num(x.t, 1)}</td></tr>`).join('')}</tbody></table></div>` : ''}
      <button class="btn primary" id="st-new" style="margin-top:14px">Develop a new strategy with the agent</button>
      <p class="note">Simulated from Fama-French factor returns, which real funds capture only in part; ${F.pct(0.004, 1)} a year is deducted for fees and trading. The regions overlap, bond and gold data start in 2004, and taxes are ignored. These famous ideas were picked with hindsight, so read "supported" as "worth a small, patient position", not as proof.</p>`, `${L.tries} strategies tried so far`);
  }
  function renderIdeas(el) {
    const t = T(); const recs = recommendations(); const P = labPresets();
    if (!S.lab) S.lab = { preset: 'core70', w: { ...P.core70[1] } };
    const rowsH = D.holdings.filter(h => h.symbol && D.series.weights[h.symbol] != null);
    const cands = (D.quant?.candidates || []).map(c => c.key);
    const keys = [...rowsH.map(h => h.symbol), ...D.meta.benchmarks.map(b => 'B:' + b), ...cands.filter(k => S.labMore || (S.lab.w[k] || 0) > 0)];
    const label = k => (k.startsWith('B:') ? `${esc(k.slice(2))} index fund <span class="tk">${esc(D.meta.benchmark_symbols[k.slice(2)] || '')}</span>`
      : k.startsWith('C:') ? `${esc((D.quant.candidates.find(c => c.key === k) || {}).name || k.slice(2))} <span class="tk">${esc(k.slice(2))}</span>` : esc(shortOf(k)));
    const curW = k => D.series.weights[k] || 0;
    el.innerHTML = `
      ${LIVE ? card('Research desk', '<div id="dk-box"></div>', 'From paper or hunch to tested idea') + '<div class="gap"></div>' : ''}
      ${strategyLab()}<div class="gap"></div>
      <div class="card" style="margin-bottom:14px"><div class="card-t" style="margin-bottom:6px">Housekeeping for your portfolio</div><p class="note" style="margin:0 0 12px">Checks on risk, overlap, cash and costs in what you hold now. Rules of thumb, not personal advice.</p>
        <ul class="insights recs">${recs.map(r => `<li><span class="badge ${r.lvl}">${{ info: 'i', warn: '!', good: '✓' }[r.lvl]}</span><div><div class="rec-t">${r.title}</div><div>${r.body}</div>${r.preset ? `<button class="btn" data-preset="${r.preset}" style="margin-top:8px">Try it in the portfolio lab ↓</button>` : ''}</div></li>`).join('')}</ul></div>
      <h2 class="sec" id="lab">Portfolio lab <span class="card-s" style="font-weight:400">change target weights and see how that mix behaved; invested money only, cash excluded</span></h2>
      <div class="controls">${seg('preset', Object.entries(P).map(([k, v]) => [k, v[0]]), S.lab.preset)}<span class="lbl">Window</span>${seg('labWin', [['1Y', '1Y'], ['2Y', '2Y'], ['3Y', '3Y']], S.labWin)}</div>
      <div class="grid g-main">
        <div class="stack">
          ${card('How the mixes compare', '<div id="lab-metrics" class="tbl-wrap"></div>')}
          ${card('Growth of 100', chart('lab-growth', 280))}
        </div>
        ${card('Target weights', `<div class="tbl-wrap"><table id="lab-table"><thead><tr><th class="l">Fund</th><th>Now</th><th>Target %</th></tr></thead><tbody>${keys.map(k => `<tr><td class="l wrap-txt">${label(k)}</td><td class="mut">${curW(k) ? F.pct(curW(k), 1) : ''}</td><td><input type="number" min="0" max="100" step="0.5" data-k="${esc(k)}" value="${((S.lab.w[k] || 0) * 100).toFixed(1)}" style="width:76px"></td></tr>`).join('')}</tbody><tr class="tfoot"><td class="l">Total</td><td>100%</td><td id="lab-total"></td></tr></table></div><p class="note">Targets are rescaled to 100%. ${cands.length ? `<button class="btn ghost" id="lab-more" style="margin-left:6px">${S.labMore ? 'Hide' : 'Show'} factor, bond and gold funds</button>` : ''}</p>`)}
      </div>
      <div class="gap"></div>
      ${card('Trades to get from now to the target', '<div id="lab-trades" class="tbl-wrap"></div>', `On ${F.money(D.account.invested)} invested · ignores costs and taxes`)}`;

    const st = (D.strategies?.strategies || []).find(x => x.id === (S.strat === undefined ? D.strategies.strategies[0].id : S.strat));
    if (st) plot('st-curve', [{ x: st.curve.dates, y: st.curve.edge, line: { color: t.s[0], width: 2 }, hovertemplate: '%{x|%b %Y}: %{y:+.1%}<extra></extra>' }],
      layout({ yaxis: { tickformat: '+.0%' }, shapes: [{ type: 'line', yref: 'paper', y0: 0, y1: 1, x0: st.later_from, x1: st.later_from, line: { color: t.mut, width: 1, dash: 'dot' } }],
        annotations: [{ x: st.later_from, yref: 'paper', y: 1, text: st.later_is_publication ? 'published' : 'later half', showarrow: false, xanchor: 'left', xshift: 4, font: { size: 11, color: t.mut } }] }));
    $$('[data-st]', el).forEach(b => b.addEventListener('click', () => { S.strat = b.dataset.st === st?.id ? null : b.dataset.st; const y = scrollY; render(); scrollTo(0, y); }));
    $$('[data-st-ask]', el).forEach(b => b.addEventListener('click', () => agAsk(`Challenge the strategy "${st.name}" in my strategy lab. Read get_strategy_lab, make the strongest case against it (logic, decay since publication, costs, overlap with what I hold), then say whether a pilot makes sense for my portfolio, with which fund, how much, and when to stop.`)));
    if (LIVE) { drawDesk(); loadPipeline(); }
    const sn = $('#st-new', el); if (sn) sn.addEventListener('click', () => agAsk(AG_PROMPTS.find(p => p[0] === 'New strategy')[1]));

    const update = () => {
      const w = S.lab.w; const tot = sum(Object.values(w)) || 1;
      $('#lab-total', el).textContent = F.pct(tot, 1);
      const rP = labSeries(w), rC = labSeries(P.current[1]), rG = labSeries(P.global[1]);
      const mP = labMetrics(rP, S.labWin), mC = labMetrics(rC, S.labWin), mG = labMetrics(rG, S.labWin);
      const inv = D.account.invested;
      const rows = [['Annual return', 'annRet', 'pct'], ['Volatility', 'vol', 'pct'], ['Sharpe ratio', 'sharpe', 'num'], ['Max drawdown', 'mdd', 'pct'], ['Worst month', 'worstMonth', 'pct'],
        [`Beta vs ${esc(D.meta.default_benchmark)}`, 'beta', 'num'], ['1-day VaR 95%', 'varH', 'eur']];
      const fv = (m, k, f) => (!m ? '–' : f === 'num' ? F.num(m[k]) : f === 'eur' ? F.money(m[k] * inv) : F.pct(m[k], 1));
      const better = (k, a, b) => { if (!a || !b) return ''; const hi = ['annRet', 'sharpe', 'mdd', 'worstMonth'].includes(k); const d = a[k] - b[k]; if (Math.abs(d) < 1e-4) return ''; return (hi ? d > 0 : d < 0) ? 'pos' : 'neg'; };
      $('#lab-metrics', el).innerHTML = `<table><thead><tr><th class="l">${S.labWin}</th><th>Current</th><th>Target</th><th>Global index</th></tr></thead><tbody>${rows.map(([l, k, f]) => `<tr><td class="l">${l}</td><td>${fv(mC, k, f)}</td><td class="${better(k, mP, mC)}"><b>${fv(mP, k, f)}</b></td><td class="mut">${fv(mG, k, f)}</td></tr>`).join('')}</tbody></table>`;
      const g = r => { let v = 100; return r.map(x => (v *= 1 + x)); };
      plot('lab-growth', [
        { x: mC?.dates, y: g(mC?.r || []), name: 'Current', line: { color: t.s[1], width: 2 }, hovertemplate: '%{y:.1f}<extra>Current</extra>' },
        { x: mP?.dates, y: g(mP?.r || []), name: 'Target', line: { color: t.s[0], width: 2.5 }, hovertemplate: '%{y:.1f}<extra>Target</extra>' },
        { x: mG?.dates, y: g(mG?.r || []), name: 'Global index', line: { color: t.mut, width: 1.5, dash: 'dot' }, hovertemplate: '%{y:.1f}<extra>Global index</extra>' },
      ], layout({ hovermode: 'x unified', showlegend: true }));
      const tr = keys.map(k => [k, (w[k] || 0) / tot * inv - curW(k) * inv]).filter(x => Math.abs(x[1]) >= 25).sort((x, y) => x[1] - y[1]);
      $('#lab-trades', el).innerHTML = tr.length ? `<table><thead><tr><th class="l">Fund</th><th class="l">Action</th><th>Amount</th><th>Now</th><th>Target</th></tr></thead><tbody>${tr.map(([k, d]) => `<tr><td class="l">${label(k)}</td><td class="l"><span class="pill ${d > 0 ? 'buy' : 'sell'}">${d > 0 ? 'Buy' : 'Sell'}</span></td><td>${F.money(Math.abs(d))}</td><td class="mut">${F.pct(curW(k), 1)}</td><td>${F.pct((w[k] || 0) / tot, 1)}</td></tr>`).join('')}</tbody></table><p class="note">Selling at a gain can trigger tax; directing new deposits to the core gets you there without selling.</p>` : '<p class="mut">Target equals the current portfolio.</p>';
    };
    $$('#lab-table input', el).forEach(inp => inp.addEventListener('input', () => { S.lab.w[inp.dataset.k] = Math.max(0, +inp.value || 0) / 100; S.lab.preset = 'custom'; $$('[data-seg="preset"] button', el).forEach(b => b.classList.remove('on')); update(); }));
    const applyPreset = k => { S.lab = { preset: k, w: { ...P[k][1] } }; render(); };
    const lm = $('#lab-more', el); if (lm) lm.addEventListener('click', () => { S.labMore = !S.labMore; render(); });
    $$('[data-preset]', el).forEach(b => b.addEventListener('click', () => { applyPreset(b.dataset.preset); setTimeout(() => $('#lab').scrollIntoView({ behavior: 'smooth' }), 60); }));
    bindSegs(el, { preset: applyPreset, labWin: v => { S.labWin = v; render(); } });
    update();
  }

/*__QUANT__*/
/*__AGENT__*/

  // ------------------------------------------------------------------ METHOD
  function renderMethod(el) {
    const m = D.meta;
    el.innerHTML = `<div class="grid g-main"><div class="card method">
      <h3 style="margin-top:0">Data</h3>
      <ul><li><b>Trading 212</b> (account ${esc(m.account_id || '')}): positions, cash, P/L, orders, transactions and dividends via the public API.</li>
      ${(D.brokers || []).some(b => b.name === 'Saxo') ? '<li><b>Saxo Bank</b>: positions, cash and transactions via Saxo OpenAPI, read-only. The same listing at both brokers counts as one holding. Saxo joins the performance history only when its transactions add up to its positions and cash. The Savings page covers Trading 212 only.</li>' : ''}
      <li><b>Yahoo Finance</b>: daily prices for every instrument and benchmark, converted to ${esc(m.base)}. Prices to ${F.date(m.price_date)}. One-day spikes that fully revert the next day are removed as bad ticks.</li>
      <li><b>Kenneth French data library</b>: ${esc(m.factor_region)} Fama-French 5 factors and momentum (daily, compounded to weekly).</li>
      <li><b>Damodaran (NYU Stern)</b>: country risk premiums, default spreads, Moody's ratings (updated ${F.date(m.crp_updated)}).</li></ul>
      <h3>Two views of performance</h3>
      <p><b>Actual account</b> is rebuilt from your order, transaction and dividend history. It is anchored on today's exact quantities and cash, then walks backwards. Returns are time-weighted (deposits and withdrawals don't count as performance) and include cash. The money-weighted return (XIRR) does account for the timing of your deposits.</p>
      <p><b>Current holdings</b> replays today's positions at today's weights over the past ${m.lookback_years} years, using total-return prices. This is the forward-looking view used for risk, so cash is excluded. Holdings with shorter histories are filled with benchmark returns before they listed.</p>
      <h3>Strategy lab</h3>
      <p>Strategies are fixed in advance and simulated on daily Fama-French factors, monthly decisions using earlier data only. Costs: 0.4% a year for tilts and 0.15% per trade. Edge is the alpha against a rival with the same market exposure (Newey-West, 6 lags). "Supported" needs all six tests: t of at least 2, a positive edge after publication (or in the later half), in two of three regions, in 80% of nearby settings, after removing momentum, and a t-statistic above a Bonferroni bar that rises with every strategy tried, including the agent's. The planning edge is half the long-run edge, capped at the later one. The share of a tilt you hold comes from your FF5 + Momentum loadings, which are estimates from about three years of data.</p>
      <h3>Risk</h3>
      <p>Volatility, Sharpe, Sortino, drawdowns, beta, tracking error and information ratio use daily returns over the selected window. Historical VaR is the loss exceeded in (1 − confidence) of overlapping n-day periods; parametric VaR assumes normal returns; expected shortfall is the average loss beyond the historical VaR. Risk contributions and correlations use <i>weekly</i> returns, so markets that close at different times don't hide their co-movement. Diversification ratio = weighted average volatility ÷ portfolio volatility.</p>
      <h3>Factors</h3>
      <p>Weekly USD excess returns are regressed on the Fama-French factors with Newey-West (4 lag) standard errors. Variance shares split the explained variance across factors (Euler); "specific" is the residual. The attribution multiplies each loading by the factor's summed weekly return over the last 52 weeks.</p>
      <h3>Quant lab</h3>
      <p><b>Volatility</b>: GARCH(1,1) fitted by quasi-maximum likelihood on daily returns of the current holdings; EWMA with λ = 0.94 (RiskMetrics). VaR backtest: Kupiec proportion-of-failures test and the Basel traffic light. <b>Extreme tails</b>: peaks over threshold, Generalized Pareto distribution by maximum likelihood (Nelder–Mead), bootstrap confidence intervals; the conditional version fits the GPD to EWMA-standardised returns (McNeil & Frey 2000). <b>Covariance</b>: Ledoit-Wolf (2004) shrinkage to constant correlation, or a factor model (Fama-French 5 + momentum + EUR/USD, OLS per fund), on weekly returns. <b>Diversification</b>: PCA of the correlation matrix with the Marchenko-Pastur noise bound; effective number of bets after Meucci (2009); absorption ratio after Kritzman et al. (2011).</p>
      <p><b>Optimiser</b>: long-only, fully invested, optional cap per fund; mean-variance by accelerated projected gradient; tangency portfolio by golden-section search along the frontier; risk parity by cyclical coordinate descent; HRP after López de Prado (2016); maximum diversification after Choueifaty & Coignard (2008). Return models: factor premia (risk-free + beta × ERP + half the long-run Kenneth French premia × loadings), valuation (earnings yield + inflation − costs), CAPM equilibrium, or shrunk historical means. Walk-forward test: re-optimised every 4 weeks on the previous 52 weeks. <b>Projection</b>: 2,000 paths, stationary block bootstrap (mean block 8 weeks) of the portfolio’s weekly returns, re-centred on the model’s expected return. <b>Skill</b>: probabilistic Sharpe ratio and minimum track record length (Bailey & López de Prado 2012), stationary bootstrap of active returns. <b>Crisis replay</b>: weekly Kenneth French factor returns in each episode × the portfolio’s FF5 + momentum loadings, compounded. <b>Fundamentals</b>: Yahoo Finance (Morningstar) valuation of each fund’s holdings, expense ratios and top-10 holdings, refreshed weekly; portfolio ratios are averaged as yields.</p>
      <p><b>Next trades</b> (three-lens framework). <i>Quant lens</i>: a small purchase of fund i, funded pro rata, raises the portfolio's Sharpe ratio exactly when its alpha against your own portfolio is positive, α = (μᵢ − r<sub>f</sub>) − β<sub>i,p</sub>(μ<sub>p</sub> − r<sub>f</sub>); required under at least 2 of the 3 return models (factor premia, valuation, equilibrium). <i>Factor</i> and <i>fundamental lenses</i>: whether a 10% position moves the portfolio's FF5 + momentum loadings, or its earnings yield, book yield, look-through ROE and margins and cost, toward the target, measured in cross-sectional standard deviations along the gap. Target: the max-Sharpe portfolio averaged over the 3 return models × 6 block-bootstrap resamples (Michaud resampling), long-only, max 35% per fund. Trade plan: buys must pass the quant lens and one other; sizes maximise the <i>worst-case</i> Sharpe improvement across the three models, with post-trade caps of 35% (broad funds), 15% (single-country, sector or thematic) and 5% (single stocks). Evidence: every 4 weeks, characteristics measured on the previous 52 weeks are rank-correlated with the next 13 weeks' realised alpha versus your portfolio (Spearman IC; t-stats corrected for overlap).</p>
      <p><b>Not a momentum strategy.</b> Price history is used for <i>risk</i> only (volatility and correlations persist; past returns don't). By default the momentum premium is left out of expected returns and the momentum loading out of the factor target, because a 3-year momentum loading mostly records what went up recently. Your <code>[rebalance]</code> targets in <code>config.toml</code> come first: a fund that falls below its band is topped back up to target before any model trade (buying back after a fall is contrarian), a fund inside its band is neither topped up nor trimmed, and sleeve members (<code>[rebalance_groups]</code>) are built up within their monthly budget. Trims need all three lenses against a holding; after a fall of more than 20% a fund is only sold if it is still more expensive than the world market (loser guard). The Momentum check reports the rank correlation between scores and last-12-month returns.</p>
      <p><b>Research agent.</b> Claude Opus 5.5 (configurable under <code>[agent]</code> in <code>config.toml</code>) with adaptive thinking, run by the local server so the API key never reaches the browser. Its tools are read-only: portfolio, the Next-trades framework snapshot sent by this page, analyze_security (alpha against your own portfolio under the three return models, the exact condition for a small position to raise your Sharpe ratio, plus factor loadings, correlation, valuation, quality and costs), holding deep-dives, ticker search, risk context, the research journal, and web search and page reading. Anthropic's memory tool keeps what it learns about you in <code>data/agent/memory</code> (size-limited, secrets refused). Every idea is logged with that day's prices so its track record can be reviewed. Each question has a step limit and a cost limit; web content is treated as data, not instructions; requests to the local server must come from this page.</p>
      <p><b>Cash buffer and savings.</b> Buffer = N months (default 9) × average monthly spending over the last 12 complete months (card spending + transfers to your bank). Only cash above it counts as investable, in Next trades, Projection and Ideas. Projection contributions start at your average monthly net saving and rise by a fixed amount each month (default €10); in today's money each contribution is deflated from the month it is paid.</p>
      <h3>Profit & loss split</h3>
      <p><b>Trading P/L</b> = value of your holdings minus the net cash you spent buying them (realised + unrealised; it matches Trading 212's figures). <b>Interest & dividends</b> are cumulative income. <b>Total gain</b> = account value − net money in (deposits − withdrawals − card spending + card refunds and cashback ± CFD transfers; the Trading 212 card spends from the same cash). Cash is rebuilt forward from the account’s first transaction, so every past day matches the ledger exactly; card payments that are approved but not yet booked count in today’s value, as in Trading 212. Anything left (currency conversions, promotions) shows as "Other".</p>
      <h3>Savings and spending</h3>
      <p><b>Net saving</b> = deposits + cashback + card refunds − card spending − withdrawals to your bank account. Transfers to and from the <b>CFD account</b> are kept separate (they're your money moving between Trading 212 accounts), as are investment returns. Merchant names and card categories come from Trading 212's CSV export (refreshed at most every 12 hours); buckets use keyword rules you can override under <code>[spending.merchants]</code> in <code>config.toml</code>. Trips are detected from travel merchants (flights, hotels, ski lifts, car hire); eating out, groceries and transport within two days of them count as holiday spending.</p>
      <h3>Countries</h3>
      <p>Stocks map to the company's country. ETFs are looked through with approximate index country weights or recognised single-country/index names. Override any ETF under <code>[etf_lookthrough]</code> in <code>config.toml</code>.</p>
    </div>
    <div class="stack">
      ${card('Notes from this run', `<ul class="insights">${m.notes.map(n => `<li><span class="badge info">i</span><span>${esc(n)}</span></li>`).join('') || '<li class="mut">None</li>'}</ul>`)}
      ${card('This report', `<div class="kv"><div>Generated</div><div>${new Date(m.generated).toLocaleString('en-GB')}</div><div>Prices to</div><div>${F.date(m.price_date)}</div><div>Coverage</div><div>${F.pct(m.coverage, 0)} of invested value</div><div>Risk-free rate</div><div>${F.pct(m.rf, 1)}</div><div>Benchmarks</div><div>${m.benchmarks.length}</div><div>Daily email to</div><div style="white-space:normal">${(m.recipients || []).map(esc).join('<br>')}</div></div>`)}
    </div></div>`;
  }

  // ------------------------------------------------------------------ DRAWER (holding detail)
  function openHolding(sym) {
    const h = holdingBySym(sym) || D.holdings.find(x => x.ticker === sym); if (!h) return;
    const t = T();
    const body = $('#drawer-body'); purge(body);
    const trades = D.activity.trades.filter(x => x.ticker === h.ticker);
    const ctry = Object.entries(h.countries || {}).sort((a, b) => b[1] - a[1]).slice(0, 8);
    const sect = Object.entries(h.sectors || {}).sort((a, b) => b[1] - a[1]).slice(0, 8);
    const ff = h.ff;
    body.innerHTML = `
      <div class="tk">${esc(h.ticker)}${h.symbol ? ' · ' + esc(h.symbol) : ''}${h.isin ? ' · ' + esc(h.isin) : ''}${h.type ? ' · ' + esc(h.type) : ''}</div>
      <h2 class="d-title">${esc(h.name)}</h2>
      <button class="btn ag-ask-btn" id="d-ask"><span class="ag-ai">AI</span>Ask the agent about this holding</button>
      <div class="gap"></div>
      <div class="kpis">
        ${kpi('Value', F.money(h.value), `${F.pct(h.weight)} of holdings`, '', 'sm')}
        ${kpi('Unrealised P/L', F.money(h.pnl, 0, true), F.pct(h.pnl_pct, 1, true) + ' on cost', toneM(h.pnl), 'sm')}
        ${kpi('Latest session', F.pct(h.day_ret, 2, true), F.money(h.day_pl, 0, true), tone(h.day_ret), 'sm')}
      </div>
      <div class="gap"></div>
      ${card('Price', `<div class="controls" style="margin:0 0 4px"><div class="legend"><span><i style="background:${t.s[0]}"></i>Close (${esc(h.price_ccy || '')})</span><span><i style="background:${t.ink2};height:2px"></i>Your average price</span><span><i style="background:${t.s[2]};border-radius:50%"></i>Buys</span><span><i style="background:${t.s[1]};border-radius:50%"></i>Sells</span></div></div>${chart('d-price', 260)}`)}
      <div class="gap"></div>
      <div class="grid g2">
        ${card('Position', `<div class="kv">
          <div>Quantity</div><div>${F.qty(h.quantity)}${h.qty_in_pies ? ` <span class="tk">(${F.qty(h.qty_in_pies)} in pies)</span>` : ''}</div>${Object.keys(h.brokers || {}).length > 1 ? Object.entries(h.brokers).map(([n, b]) => `
          <div>At ${esc(n)}</div><div>${F.qty(b.quantity)} · ${F.money(b.value)}</div>`).join('') : ''}
          <div>Average price</div><div>${F.num(h.avg_price, 2)} ${esc(h.currency)}</div><div>Current price</div><div>${F.num(h.current_price, 2)} ${esc(h.currency)}</div>
          <div>Cost</div><div>${F.money(h.cost)}</div><div>Realised P/L</div><div class="${toneM(h.realised)}">${F.money(h.realised, 2, true)}</div>
          <div>Trades</div><div>${h.trades ?? '–'}</div><div>First bought</div><div>${F.date(h.first_buy || h.opened)}</div></div>`)}
        ${card('Return and risk', `<div class="kv">
          <div>1 month</div><div class="${tone(h.ret_1m)}">${F.pct(h.ret_1m, 1, true)}</div><div>Year to date</div><div class="${tone(h.ret_ytd)}">${F.pct(h.ret_ytd, 1, true)}</div>
          <div>1 year</div><div class="${tone(h.ret_1y)}">${F.pct(h.ret_1y, 1, true)}</div><div>Volatility (1Y)</div><div>${F.pct(h.vol_1y)}</div>
          <div>Max drawdown (1Y)</div><div>${F.pct(h.max_dd_1y)}</div><div>Beta vs ${esc(D.meta.default_benchmark)}</div><div>${F.num(h.beta)}</div>
          <div>Share of portfolio risk</div><div>${F.pct(h.risk_share)}</div></div>`)}
      </div>
      <div class="gap"></div>
      ${ff ? card('Factor loadings (FF5 + Momentum)', chart('d-ff', 200), `R² ${F.num(ff.r2)}`) + '<div class="gap"></div>' : ''}
      <div class="grid g2">
        ${card('Countries', miniBars(ctry, 1), esc(h.country_method || ''))}
        ${card('Sectors', miniBars(sect, 1))}
      </div>
      ${trades.length ? `<div class="gap"></div>${card(`Trades (${trades.length})`, `<div class="tbl-wrap"><table><thead><tr><th class="l">Date</th><th class="l">Side</th><th>Qty</th><th>Price</th><th>Value</th></tr></thead><tbody>${trades.slice(0, 40).map(x => `<tr><td class="l">${F.date(x.date)}</td><td class="l"><span class="pill ${x.side === 'BUY' ? 'buy' : 'sell'}">${x.side === 'BUY' ? 'Buy' : 'Sell'}</span></td><td>${F.qty(x.qty)}</td><td>${F.num(x.price, 2)}</td><td>${F.money(x.value, 2)}</td></tr>`).join('')}</tbody></table></div>`)}` : ''}`;
    const dr = $('#drawer'); if (!dr.classList.contains('open')) drawerFrom = document.activeElement;
    dr.classList.add('open'); dr.inert = false; dr.setAttribute('aria-hidden', 'false'); dr.dataset.sym = h.symbol || h.ticker; dr.scrollTop = 0; $('#scrim').hidden = false; tipHide();
    if (!dr.contains(document.activeElement)) dr.focus({ preventScroll: true });
    $('#d-ask', body).addEventListener('click', () => {
      closeDrawer();
      agAsk(`Deep-dive my holding ${h.name} (${h.symbol || h.ticker}): fundamentals and quant combined. Is the thesis still intact? Should I hold, top up or trim it, and why? Respect my principles (momentum-neutral, my rebalancing targets, cash buffer).`);
    });
    requestAnimationFrame(() => {
      if (!$('#d-price')) return; const pr = D.prices; const cl = pr.close[h.symbol];
      if (cl) {
        const traces = [{ x: pr.dates, y: cl, name: 'Close', line: { color: t.s[0], width: 1.8 }, hovertemplate: '%{x|%d %b %Y}: %{y:,.2f}<extra></extra>' }];
        const lastClose = cl.filter(ok).slice(-1)[0];
        const sameUnits = ok(h.avg_price) && ok(lastClose) && Math.abs(h.current_price / lastClose - 1) < 0.2;
        const shapes = sameUnits ? [{ type: 'line', xref: 'paper', x0: 0, x1: 1, y0: h.avg_price, y1: h.avg_price, line: { color: t.ink2, width: 1.5, dash: 'dot' } }] : [];
        const near = x => { const i = pr.dates.findIndex(d => d >= x.date); const c = cl[i >= 0 ? i : cl.length - 1]; return ok(c) && ok(x.price) && Math.abs(x.price / c - 1) < 0.25; };
        const pts = sameUnits ? trades.filter(x => x.date >= pr.dates[0] && near(x)) : [];
        for (const [side, col] of [['BUY', t.s[2]], ['SELL', t.s[1]]]) {
          const p = pts.filter(x => x.side === side);
          if (p.length) traces.push({ x: p.map(x => x.date), y: p.map(x => x.price), mode: 'markers', name: side, marker: { color: col, size: 8, line: { color: t.card, width: 1.5 } }, hovertemplate: (side === 'BUY' ? 'Buy' : 'Sell') + ' %{y:,.2f}<extra></extra>' });
        }
        plot('d-price', traces, layout({ hovermode: 'closest', shapes, yaxis: { tickformat: ',.2f' } }));
      } else { $('#d-price').innerHTML = '<p class="mut">No price history available.</p>'; }
      if (ff) {
        const ks = Object.keys(ff.loadings);
        plot('d-ff', [{ type: 'bar', x: ks.map(k => (D.factors.labels[k] || k).split(' (')[0]), y: ks.map(k => ff.loadings[k]), marker: { color: ks.map(k => (ff.loadings[k] >= 0 ? t.s[0] : t.divNeg)), cornerradius: 4 }, customdata: ks.map(k => ff.t_stats[k]), hovertemplate: '%{x}: %{y:.2f} (t %{customdata:.1f})<extra></extra>' }],
          layout({ bargap: 0.45, yaxis: { zeroline: true, zerolinecolor: t.axis } }));
      }
    });
  }
  let drawerFrom = null;
  function closeDrawer() { const d = $('#drawer'); if (!d.classList.contains('open')) return; d.classList.remove('open'); d.inert = true; d.setAttribute('aria-hidden', 'true'); $('#scrim').hidden = true; purge(d); if (drawerFrom && drawerFrom.isConnected) drawerFrom.focus({ preventScroll: true }); }
  function stepHolding(k) { // walk through your holdings from large to small
    const L = [...D.holdings].sort((x, y) => y.value - x.value).map(h => h.symbol || h.ticker); const i = L.indexOf($('#drawer').dataset.sym); if (i >= 0) openHolding(L[(i + k + L.length) % L.length]);
  }


  // ------------------------------------------------------------------ ACCOUNTS
  function renderAccounts(el) {
    const t = T(); const b = BK; const inv = D.account.total_value;
    if (!b || !b.linked) {
      el.innerHTML = card('Bank accounts', `<p>${!LIVE ? 'Bank accounts are shown in the live dashboard only. They are never saved in this file.' : b ? 'No bank is linked yet. On your computer, run <code>python -m portfolio_dashboard bank setup</code>, then <code>bank link Rabobank</code>.' : 'Your bank accounts could not be read from the dashboard server.'}</p>`); return;
    }
    const net = b.total + inv; const ms = b.months.filter(m => m.full).slice(-12); const avg = k => (ms.length ? sum(ms.map(m => m[k])) / ms.length : NaN);
    const buckets = {}; ms.forEach(m => Object.entries(m.buckets).forEach(([k, v]) => { buckets[k] = (buckets[k] || 0) + v; }));
    const top = Object.entries(buckets).sort((x, y) => y[1] - x[1]).slice(0, 8); const most = top.length ? top[0][1] : 1;
    const stat = a => (a.ended ? '<span class="badge-s warn">Approve again</span>' : a.error ? `<span class="badge-s warn">${esc(a.error)}</span>` : a.days_left < 14 ? `<span class="badge-s warn">${a.days_left} days of access left</span>` : a.as_of ? `<span class="tk">${F.ago(a.as_of)}</span>` : '<span class="tk">Not read yet</span>');
    const row = (name, sub, value, right) => `<div class="acc-row"><div><b>${name}</b><div class="tk">${sub}</div></div><div class="acc-v"><b>${F.money(value)}</b><div>${right}</div></div></div>`;
    const kinds = { in: 'Money in', out: '', own: 'Between own accounts' };
    el.innerHTML = `<div class="kpis">
        ${kpi('Net worth', F.money(net), `Investments ${F.money(inv)}, banks ${F.money(b.total)}${b.complete ? '' : ', not every account could be read'}`)}
        ${kpi('Money in per month', F.money(avg('in')), ms.length ? `Average of ${ms.length} full months` : 'No full month yet')}
        ${kpi('Money out per month', F.money(avg('out')), 'Your share, without transfers to yourself')}
      </div><div class="gap"></div>
      <div class="grid g2">
        ${card('Accounts', `<div class="acc">${b.accounts.map(a => row(esc(a.label), `${esc(a.bank)} ··${esc(a.last4)}${a.joint ? `, joint: ${F.pct(a.share, 0)} of ${F.money(a.full)} is yours` : ''}`, a.value, stat(a))).join('')}${(D.brokers || []).length ? brokerList().map(x => row(esc(x.name), 'Investments', x.value, '')).join('') : row('Investments', '', inv, '')}</div>`)}
        ${card('Where the money goes', top.length ? `<div class="acc">${top.map(([k, v]) => `<div class="acc-b"><span>${esc(k)}</span><b>${F.money(v / ms.length)}</b><i style="width:${(v / most * 100).toFixed(1)}%;background:${t.s[0]}"></i></div>`).join('')}</div>` : '<p class="mut">No payments read yet.</p>', 'Bank payments, average per month')}
      </div><div class="gap"></div>
      ${card('Payments', b.payments.length ? `<div class="acc">${b.payments.slice(0, S.bLimit).map(p => `<div class="acc-row"><div><b>${esc(p.name)}</b><div class="tk">${F.date(p.date)}, ${esc(p.account)}${p.bucket || kinds[p.kind] ? ', ' + esc(p.bucket || kinds[p.kind]) : ''}</div></div><div class="acc-v ${p.kind === 'own' ? 'mut' : p.value > 0 ? 'pos' : ''}">${F.money(p.value, 2, true)}</div></div>`).join('')}</div>${b.payments.length > S.bLimit ? '<button class="btn" id="acc-more" style="margin-top:12px">Show more</button>' : ''}` : '<p class="mut">No payments read yet.</p>', 'Your share of each payment')}
      <p class="note">Banks are read at most every six hours. Payments with your Trading 212 card are on the Savings page and are not repeated here. Bank data never goes to the research agent, the daily email or the saved dashboard file.</p>`;
    const more = $('#acc-more', el); if (more) more.addEventListener('click', () => { S.bLimit += 60; render(); });
  }

  // ------------------------------------------------------------------ app shell
  const RENDER = { overview: renderOverview, holdings: renderHoldings, performance: renderPerformance, risk: renderRisk, factors: renderFactors, quant: renderQuant, agent: renderAgent, countries: renderCountries, savings: renderSavings, activity: renderActivity, ideas: renderIdeas, method: renderMethod, trades: renderTrades, accounts: renderAccounts };
  if (CLOUD) { delete RENDER.agent; delete RENDER.ideas; }
  const NAV = [['', ['overview', 'trades']], ['Portfolio', ['holdings', 'performance', 'countries']], ['Analysis', ['risk', 'factors', 'quant']], ['Money', ['accounts', 'savings', 'activity']], ['Research', ['agent', 'ideas', 'method']]].map(([g, ks]) => [g, ks.filter(k => RENDER[k])]);
  const NAV_IC = { // 20px line icons
    overview: 'M3 10.5 10 4l7 6.5M5 9v7h10V9', trades: 'M4 7h11l-3-3M16 13H5l3 3', holdings: 'M3 4h8v6H3zM13 4h4v6h-4zM3 12h5v4H3zM10 12h7v4h-7z', performance: 'M3 15l4.5-5 3.5 3 6-8M13 5h4v4',
    countries: 'M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM3 10h14M10 3c2.5 2 2.5 12 0 14M10 3c-2.5 2-2.5 12 0 14', risk: 'M10 3l7 13H3zM10 8v4M10 14v.1', factors: 'M4 4v12M10 4v12M16 4v12M2.5 8h3M8.500 12h3M14.500 7h3', quant: 'M3 16c4 0 4-11 7-11s3 11 7 11',
    accounts: 'M3 8l7-4 7 4H3zM5 8v6M10 8v6M15 8v6M3 16h14',
    savings: 'M3 8h14v8H3zM3 8l10-4v4M13.500 12h.1', activity: 'M3 10h3l2-5 4 10 2-5h3', agent: 'M4 4h12v9H9l-4 3v-3H4zM8 8.500h.1M12 8.500h.1', ideas: 'M7 13a5 5 0 1 1 6 0v1.500H7zM8 17h4', method: 'M5 3h10v14H5zM8 7h4M8 10h4', more: 'M4 10h.1M10 10h.1M16 10h.1' };
  const navIcon = k => `<svg class="ni" viewBox="0 0 20 20" aria-hidden="true"><path d="${NAV_IC[k]}" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  const pageKey = k => { const i = Object.keys(RENDER).indexOf(k); return k === 'trades' ? 'P' : i < 10 ? String((i + 1) % 10) : ''; };
  const DOCK = CLOUD ? ['overview', 'holdings', 'accounts', 'trades'] : PHONE ? ['overview', 'holdings', 'accounts', 'agent'] : ['overview', 'trades', 'holdings', 'agent'];
  function buildShell() {
    $('#pages').innerHTML = Object.keys(RENDER).map(k => `<section class="tab" data-tab="${k}" aria-label="${TAB_LABELS[k]}"></section>`).join('');
    $('#nav-tabs').innerHTML = `<i class="nav-thumb" aria-hidden="true"></i>` + NAV.map(([g, ks]) => `<div class="ng" role="group" aria-label="${g || 'Start'}">${ks.map(k => `<a href="#${k}" data-tab="${k}" title="${TAB_HINTS[k]}${pageKey(k) ? ` (${pageKey(k)})` : ''}">${TAB_LABELS[k]}<em data-badge="${k}" hidden></em></a>`).join('')}</div>`).join('');
    new ResizeObserver(moveThumb).observe($('#nav-tabs')); scrollMark();
    $('#dock').innerHTML = DOCK.map(k => `<a href="#${k}" data-tab="${k}">${navIcon(k)}<span>${TAB_LABELS[k]}</span><em data-badge="${k}" hidden></em></a>`).join('') + `<button id="dock-more" aria-haspopup="dialog">${navIcon('more')}<span>More</span></button>`;
    $('#dock-more').addEventListener('click', openMore);
    // go straight to what you are about to open: prepare the chart library on the first sign of navigation
    $('#tabs').addEventListener('pointerover', () => { loadPlotly().catch(() => {}); }, { once: true });
  }
  // the yellow marker slides to the page you are on
  function moveThumb() {
    const a = $('#nav-tabs a.active'), t = $('.nav-thumb'); if (!a || !a.offsetWidth) return;
    Object.assign(t.style, { width: a.offsetWidth + 'px', height: a.offsetHeight + 'px', transform: `translate(${a.offsetLeft}px, ${a.offsetTop}px)` });
    if (!t.classList.contains('on')) requestAnimationFrame(() => t.classList.add('on')); // no slide the first time
  }

  // the R in the corner: its ring shows how far down the page you are, a click brings you back up
  function scrollMark() {
    const b = $('#to-top'), ring = $('.r-on', b); let due = false;
    const upd = () => { due = false; const max = document.documentElement.scrollHeight - innerHeight; const show = scrollY > 420 && max > 600; b.classList.toggle('show', show); b.tabIndex = show ? 0 : -1; ring.style.strokeDashoffset = 1 - Math.min(1, scrollY / (max || 1)); };
    addEventListener('scroll', () => { if (!due) { due = true; requestAnimationFrame(upd); } }, { passive: true });
    b.addEventListener('click', () => { window.scrollTo({ top: 0, behavior: REDUCED ? 'auto' : 'smooth' }); $('#main').focus({ preventScroll: true }); });
  }
  const loaderMark = () => `<svg class="mark" viewBox="0 0 32 32" aria-hidden="true"><path class="m-stem" d="M4 4h6v24H4z"/><path class="m-bowl" d="M12.4 6.5h4.4a5.2 5.2 0 0 1 0 10.4h-4.4" pathLength="1"/><path class="m-leg" d="M12.4 21.8h6.8l6.3 6.2h-7.3z"/></svg>`;
  const loadFailed = t => { $('#empty').classList.add('stop'); $('#empty-text').textContent = t; };

  function navBadges() {
    const n = D ? todo().items.length : 0;
    $$('[data-badge="trades"]').forEach(b => { b.hidden = !n; b.textContent = n; b.title = `${n} to do`; }); moveThumb();
  }

  // A page is drawn once and kept. It is drawn again only when its data, settings or theme changed since.
  let dataVer = 0; const drawn = {}; const scrolls = {}; let turn = 0;
  const darkNow = () => (S.theme === 'auto' ? window.matchMedia('(prefers-color-scheme: dark)').matches : S.theme === 'dark');
  const pageSig = () => JSON.stringify([dataVer, darkNow(), { ...S, tab: 0, auto: 0, privacy: 0 }]);
  const ALWAYS = new Set(['agent', 'ideas']); // these follow the research agent, which changes outside the settings
  function markNav() {
    $$('.tab').forEach(x => x.classList.toggle('active', x.dataset.tab === S.tab));
    $$('#nav-tabs a, #dock a').forEach(a => { const on = a.dataset.tab === S.tab; a.classList.toggle('active', on); if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
    $('#dock-more').classList.toggle('active', !DOCK.includes(S.tab));
    $('#page-title').textContent = TAB_LABELS[S.tab]; document.title = `${TAB_LABELS[S.tab]} · Rusch-Fund`; moveThumb();
  }
  function goTo(tab) {
    if (!RENDER[tab]) return; const same = tab === S.tab; scrolls[S.tab] = window.scrollY; S.tab = tab; tipHide(); if (!D) { markNav(); return; }
    const el = $(`.tab[data-tab="${tab}"]`); const kept = !ALWAYS.has(tab) && drawn[tab] && drawn[tab].sig === pageSig();
    if (kept) { markNav(); if (drawn[tab].w !== innerWidth) { drawn[tab].w = innerWidth; $$('.js-plotly-plot', el).forEach(p => Plotly.Plots.resize(p)); } }
    else { together = false; render(); if (!REDUCED) { el.classList.remove('enter'); void el.offsetWidth; el.classList.add('enter'); } }
    if (!same) window.scrollTo(0, kept ? scrolls[tab] || 0 : 0);
  }
  function render() {
    if (!D) return; markNav();
    const tab = S.tab; const el = $(`.tab[data-tab="${tab}"]`); const my = ++turn;
    if (tab === 'quant') { // the maths runs in the background; keep the old view (dimmed) or a placeholder until it is there
      const wait = quantPending(S.qView);
      if (wait) {
        const body = $('#qbody', el);
        if (body && el.dataset.qv === S.qView) body.classList.add('busy'); else { purge(el); el.innerHTML = quantNav() + '<div id="qbody"><div class="sk loader">' + loaderMark() + '<div role="status">Working out the numbers…</div></div><div class="sk-row"><div class="sk"></div><div class="sk"></div></div></div>'; bindQuantNav(el); el.dataset.qv = ''; }
        wait.then(() => { if (my === turn && S.tab === 'quant') render(); }); return;
      }
      el.dataset.qv = S.qView;
    }
    const y = window.scrollY; const redraw = !!drawn[tab]; if (redraw) { el.style.minHeight = el.offsetHeight + 'px'; together = true; }
    purge(el);
    try { RENDER[tab](el); } catch (e) { console.error(e); el.innerHTML = card('Something went wrong', `<pre class="mut" style="white-space:pre-wrap">${esc(e.stack || e)}</pre>`); }
    drawn[tab] = { sig: pageSig(), w: innerWidth };
    $$('.seg', el).forEach(slideThumb);
    if (redraw) { window.scrollTo(0, y); requestAnimationFrame(() => { el.style.minHeight = ''; }); }
  }

  function setStatus() {
    if (!D) return;
    const m = D.meta;
    const old = Date.now() - new Date(m.generated).getTime() > 6 * 36e5; const sl = $('#status-line'); sl.className = 'fresh' + (old ? ' old' : ''); sl.textContent = `${m.demo ? 'Demo, ' : ''}prices to ${F.date(m.price_date)}, updated ${F.ago(m.generated)}`;
    const banner = $('#banner');
    const msgs = [];
    if (m.demo) msgs.push('Demo mode: sample portfolio, not your Trading 212 account.');
    if (!LIVE) msgs.push('Snapshot from ' + new Date(m.generated).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) + '. Run “python -m portfolio_dashboard serve” for live data.');
    const sx = (D.brokers || []).find(b => b.name === 'Saxo' && b.status !== 'ok');
    const sxMsg = sx ? `<div>${sx.status === 'saved' ? `Your Saxo sign-in has lapsed. Showing its positions of ${F.date(sx.as_of)} at current prices.` : 'Saxo is not connected, so it is missing from these numbers.'}${PHONE ? ' Sign in on your computer.' : LIVE ? ' <button class="btn ghost" id="saxo-login">Sign in to Saxo</button>' : ''}</div>` : '';
    banner.hidden = !msgs.length && !sxMsg; banner.innerHTML = msgs.map(x => `<div>${esc(x)}</div>`).join('') + sxMsg;
    const sb = $('#saxo-login'); if (sb) sb.addEventListener('click', saxoLogin);
  }

  function populateBench() {
    const sel = $('#bench-select');
    const saved = store.get('bench', null);
    S.bench = D.meta.benchmarks.includes(saved) ? saved : D.meta.default_benchmark;
    sel.innerHTML = D.meta.benchmarks.map(b => `<option ${b === S.bench ? 'selected' : ''}>${esc(b)}</option>`).join('');
  }

  function setData(data, text) {
    D = data; CCY = D.meta.base || 'EUR'; dataVer++; planMemo = null; quantReset();
    populateBench(); setStatus(); navBadges();
    $('#empty').hidden = true;
    render();
    // once the page stands: load the chart library and warm up the Quant section
    const later = window.requestIdleCallback || (f => setTimeout(f, 200)); later(() => { loadPlotly().catch(() => {}); quantBoot(text || JSON.stringify(data)); });
  }

  let toastTimer = null;
  function toast(msg, err = false) {
    const t = $('#toast'); t.textContent = msg; t.className = 'toast show' + (err ? ' err' : '');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.className = 'toast' + (err ? ' err' : ''); }, err ? 7000 : 3500);
  }

  // live refresh -------------------------------------------------------------
  let refreshing = false;
  function setRefreshing(on, label) {
    refreshing = on;
    const b = $('#refresh-btn'); b.disabled = on; b.classList.toggle('spin', on); $('#mark').classList.toggle('busy', on);
    $('#refresh-label').textContent = on ? (label || 'Refreshing…') : 'Refresh';
    $('#progress').classList.toggle('on', on);
  }
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const UNREACHABLE = PHONE ? 'Your computer does not answer. It has to be on, awake and online.' : 'Could not reach the dashboard server. Is it still running?';
  async function pollUntilDone() {
    for (let missed = 0; ;) {
      let st; // a phone loses its connection when the screen locks or the network changes, while the refresh goes on
      try { st = await (await fetch('/api/status', { cache: 'no-store' })).json(); missed = 0; } catch (e) { if (++missed > 5) throw e; await sleep(2000); continue; }
      if (st.running) { setRefreshing(true, st.step || 'Refreshing…'); if (!D) $('#empty-text').textContent = st.step || 'Preparing…'; await sleep(600); continue; }
      return st;
    }
  }
  const early = k => { const p = window[k]; window[k] = null; return p; }; // requests the page started before this script ran
  async function loadReport() {
    const plan = (early('__PLAN__') || fetch('/api/plan', { cache: 'no-store' })).then(r => r.json()).catch(() => null);
    const bank = fetch('/api/bank', { cache: 'no-store' }).then(r => (r.ok ? r.json() : null)).catch(() => null);
    const r = await (early('__REPORT__') || fetch('/api/report', { cache: 'no-store' }));
    if (r.status !== 200) return false;
    const text = await r.text(); const data = JSON.parse(text);
    BK = await bank;
    const p = await plan; if (p) { data.plan = p.plan; data.changes = p.changes; } // else keep the plan from the report
    setData(data, text); return true;
  }
  async function saxoLogin() {
    const b = $('#saxo-login'); if (b) b.disabled = true;
    try {
      const r = await fetch('/api/saxo/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'dashboard' }, body: '{}' });
      if (!r.ok) throw new Error((await r.json()).error);
      toast('Sign in on the Saxo page that just opened.');
      for (;;) {
        const st = await (await fetch('/api/status', { cache: 'no-store' })).json();
        if (st.saxo_error) throw new Error(st.saxo_error);
        if (!st.saxo_login) break;
        await sleep(1000);
      }
      const st = await pollUntilDone(); setRefreshing(false);
      if (st.error) throw new Error(st.error);
      await loadReport(); toast('Saxo is connected.');
    } catch (e) { setRefreshing(false); toast('Saxo: ' + e.message, true); if (b) b.disabled = false; }
  }
  async function refresh(silent = false) {
    if (!LIVE) { window.open('http://127.0.0.1:8050/', '_blank'); toast('Opening the live dashboard. Run “python -m portfolio_dashboard serve” if it does not load.'); return; }
    if (refreshing) return;
    const before = D && D.account.total_value;
    try {
      setRefreshing(true, 'Starting…');
      if (PHONE && !silent) toast('Refreshing on your computer. This takes about a minute.'); // the button has no text on a phone
      await fetch('/api/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'dashboard' }, body: '{}' });
      const st = await pollUntilDone();
      if (st.error) { toast('Refresh failed: ' + st.error, true); return; }
      await loadReport();
      if (!silent) {
        const d = before != null ? D.account.total_value - before : null;
        toast(`Updated ${new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })} · ${F.money(D.account.total_value)}${d != null && Math.abs(d) >= 1 ? ` (${F.money(d, 0, true)})` : ''}`);
      }
    } catch (e) { toast(UNREACHABLE, true); } finally { setRefreshing(false); }
  }

  // theme & auto -------------------------------------------------------------
  const ICON = {
    light: '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4.2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M5.3 18.7l1.6-1.6M17.1 6.9l1.6-1.6" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
    dark: '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>',
    auto: '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor"/></svg>',
    eye: '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
    eyeOff: '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4l16 16M9.9 5.8A9.7 9.7 0 0 1 12 5.5C18 5.5 21.5 12 21.5 12a17 17 0 0 1-3 3.8M6.2 7.4A16.5 16.5 0 0 0 2.5 12S6 18.5 12 18.5c1.5 0 2.9-.4 4.1-1M9.9 9.9a3 3 0 0 0 4.2 4.2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  };
  function applyTheme() {
    const r = document.documentElement;
    themeReset();
    if (S.theme === 'auto') r.removeAttribute('data-theme'); else r.setAttribute('data-theme', S.theme);
    $('#theme-btn').innerHTML = ICON[S.theme];
    $('#theme-btn').title = `Theme: ${S.theme} (T to switch)`;
  }
  function cycleTheme() { S.theme = { auto: 'light', light: 'dark', dark: 'auto' }[S.theme]; store.set('theme', S.theme); applyTheme(); render(); toast(`Theme: ${S.theme}`); }
  function applyPrivacy() {
    document.body.classList.toggle('privacy', S.privacy);
    const b = $('#privacy-btn'); b.innerHTML = S.privacy ? ICON.eyeOff : ICON.eye; b.classList.toggle('on', S.privacy);
    watchAmounts(); b.setAttribute('aria-pressed', String(S.privacy)); b.title = S.privacy ? 'Show amounts (H)' : 'Blur amounts (H)';
  }
  // amounts inside running text get their own span, so blur mode hides them too; the observer covers whatever is drawn later
  const AMOUNT = /[−+\-~≈]?\s?(?:€|EUR\s?|\$)\s?[−\-]?\d[\d.,]*\s?[kKmM]?|\b\d[\d.,]*\s?(?:€|EUR\b)/g;
  let pvObs = null;
  function hideAmounts(root) {
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); const hits = [];
    while (walk.nextNode()) { const n = walk.currentNode; AMOUNT.lastIndex = 0; if (AMOUNT.test(n.data)) hits.push(n); }
    hits.forEach(n => {
      const e = n.parentElement; if (!e || e.closest('.pv, script, style, textarea, select')) return;
      if (e.namespaceURI !== 'http://www.w3.org/1999/xhtml') { e.classList.add('pv'); return; }
      const f = document.createDocumentFragment(); let at = 0;
      n.data.replace(AMOUNT, (m, i) => { f.append(n.data.slice(at, i)); const s = document.createElement('span'); s.className = 'pv'; s.textContent = m; f.append(s); at = i + m.length; });
      f.append(n.data.slice(at)); n.replaceWith(f);
    });
  }
  function watchAmounts() {
    if (!S.privacy) { if (pvObs) pvObs.disconnect(); pvObs = null; return; }
    hideAmounts(document.body); if (pvObs) return;
    pvObs = new MutationObserver(ms => ms.forEach(m => { if (m.type === 'characterData') { if (m.target.parentElement) hideAmounts(m.target.parentElement); } else m.addedNodes.forEach(n => { if (n.nodeType === 1) hideAmounts(n); else if (n.nodeType === 3 && n.parentElement) hideAmounts(n.parentElement); }); }));
    pvObs.observe(document.body, { childList: true, subtree: true, characterData: true });
  }
  function togglePrivacy() { S.privacy = !S.privacy; store.set('privacy', S.privacy); applyPrivacy(); }

  // command palette & shortcut help ---------------------------------------------
  const TAB_LABELS = { overview: 'Overview', holdings: 'Holdings', performance: 'Performance', risk: 'Risk', factors: 'Factors', quant: 'Quant', agent: 'Agent', countries: 'Countries', savings: 'Savings', activity: 'Activity', ideas: 'Ideas', method: 'Method', trades: 'Trades', accounts: 'Accounts' };
  const TAB_HINTS = { overview: 'Account value, what to do next, today’s moves', holdings: 'Every position, weights and P/L', performance: 'Returns against the benchmark', risk: 'Volatility, drawdowns, stress tests', factors: 'Fama-French factor loadings', quant: 'Next trades, risk models, optimiser, projection', agent: 'Research agent with memory (Claude)', countries: 'Look-through country and currency exposure', savings: 'Deposits, spending and net saving', activity: 'Orders, dividends and transfers', ideas: 'Suggestions and the portfolio lab', method: 'How every number is calculated', trades: 'This month’s orders and the plan after it', accounts: 'Net worth, bank balances and payments' };
  function closeModal() { const r = $('#modal-root'); if (r.firstChild) { r.innerHTML = ''; if (lastFocus) lastFocus.focus(); return true; } return false; }
  let lastFocus = null;
  function openPalette(prefill = '') {
    if (!D) return;
    lastFocus = document.activeElement;
    const items = [
      ...NAV.flatMap(x => x[1]).map(k => ({ group: 'Pages', label: TAB_LABELS[k], sub: TAB_HINTS[k], svg: navIcon(k), key: pageKey(k), run: () => { location.hash = k; } })),
      ...[...D.holdings].sort((x, y) => y.value - x.value).map(h => ({ group: 'Holdings', label: fullName(h), sub: `${h.ticker}, ${F.money(h.value)}, ${F.pct(h.weight)} of holdings, ${F.pct(h.pnl_pct, 1, true)} on cost`, ic: String(h.ticker || h.symbol || '?').replace(/[a-z]?_EQ$/, '').slice(0, 4), run: () => openHolding(h.symbol) })),
      { group: 'Agent', label: 'Open the research agent', sub: 'Research with memory, fundamentals and quant combined', ic: 'AI', key: 'A', run: () => { location.hash = 'agent'; } },
      { group: 'Agent', label: 'Ask for this month’s trade ideas', sub: 'Starts a new research conversation', ic: 'AI', run: () => agAsk(AG_PROMPTS[0][1]) },
      { group: 'Actions', label: S.privacy ? 'Show amounts' : 'Blur amounts', sub: 'Hide euro figures for screen sharing', ic: '◌', key: 'H', run: togglePrivacy },
      { group: 'Actions', label: 'Switch theme', sub: `Now ${S.theme}; cycles light, dark, auto`, ic: '◐', key: 'T', run: cycleTheme },
      { group: 'Actions', label: 'Refresh data', sub: LIVE ? 'Fetch the latest from Trading 212' : 'Opens the live dashboard', ic: '↻', key: 'R', run: () => refresh() },
      ...D.meta.benchmarks.map(b => ({ group: 'Benchmark', label: `Compare with ${b}`, sub: b === S.bench ? 'Current benchmark' : 'Use across all charts', ic: 'vs', run: () => { S.bench = b; store.set('bench', b); $('#bench-select').value = b; render(); toast(`Benchmark: ${b}`); } })),
    ];
    const root = $('#modal-root');
    root.innerHTML = `<div class="modal-scrim" id="pal-scrim"><div class="palette" role="dialog" aria-modal="true" aria-label="Jump to">
      <div class="palette-in"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true" style="color:var(--mut)"><circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M16 16l4.5 4.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
        <input id="pal-q" placeholder="Search holdings, pages and actions" autocomplete="off" spellcheck="false" aria-label="Search" value="${esc(prefill)}"><kbd>Esc</kbd></div>
      <div class="palette-list" id="pal-list" role="listbox"></div>
      <div class="palette-foot"><span><kbd>↑</kbd> <kbd>↓</kbd> to move</span><span><kbd>Enter</kbd> to open</span><span><kbd>?</kbd> all shortcuts</span></div>
    </div></div>`;
    const q = $('#pal-q'), list = $('#pal-list'); let sel = 0, shown = [];
    const draw = () => {
      const terms = q.value.toLowerCase().split(/\s+/).filter(Boolean);
      shown = items.filter(it => terms.every(tm => (it.label + ' ' + it.sub + ' ' + it.group).toLowerCase().includes(tm)));
      if (!terms.length) shown = shown.filter(it => it.group !== 'Benchmark');
      const qq = q.value.trim(); if (CLOUD) shown = shown.filter(it => it.group !== 'Agent');
      if (qq.length >= 3 && !CLOUD) shown.push({ group: 'Agent', label: `Ask the agent: “${qq}”`, sub: 'Starts a new research conversation', ic: 'AI', run: () => agAsk(qq) });
      sel = Math.min(sel, Math.max(shown.length - 1, 0));
      let g = null;
      list.innerHTML = shown.length ? shown.map((it, i) => `${it.group !== g ? `<div class="palette-group">${esc((g = it.group))}</div>` : ''}<div class="palette-item ${i === sel ? 'sel' : ''}" data-i="${i}" role="option" aria-selected="${i === sel}"><span class="pi-ic">${it.svg || esc(it.ic)}</span><span style="min-width:0"><div>${esc(it.label)}</div><div class="pi-sub">${esc(it.sub)}</div></span>${it.key ? `<kbd>${esc(it.key)}</kbd>` : ''}</div>`).join('')
        : `<div class="palette-empty">Nothing matches “${esc(q.value)}”. Try a ticker, a fund name or a page.</div>`;
      const s = list.querySelector('.sel'); if (s) s.scrollIntoView({ block: 'nearest' });
    };
    const go = i => { const it = shown[i]; if (!it) return; closeModal(); it.run(); };
    q.addEventListener('input', () => { sel = 0; draw(); });
    q.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(sel + 1, shown.length - 1); draw(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(sel - 1, 0); draw(); }
      else if (e.key === 'Enter') { e.preventDefault(); go(sel); }
    });
    list.addEventListener('mousemove', e => { const it = e.target.closest('.palette-item'); if (it && +it.dataset.i !== sel) { sel = +it.dataset.i; list.querySelectorAll('.palette-item').forEach(x => { const on = +x.dataset.i === sel; x.classList.toggle('sel', on); x.setAttribute('aria-selected', on); }); } });
    list.addEventListener('click', e => { const it = e.target.closest('.palette-item'); if (it) go(+it.dataset.i); });
    $('#pal-scrim').addEventListener('mousedown', e => { if (e.target.id === 'pal-scrim') closeModal(); });
    draw(); q.focus();
  }
  function openMore() { // phone: every page and the settings that do not fit in the top bar
    lastFocus = document.activeElement; const act = [['bench', `Compare with: ${S.bench}`], ['theme', `Theme: ${S.theme}`], ['auto', `Auto refresh: ${S.auto ? 'every 15 min' : 'off'}`], ...(PHONE ? [['lock', 'Lock now']] : [])];
    $('#modal-root').innerHTML = `<div class="modal-scrim sheet-scrim" id="more-scrim"><div class="sheet" role="dialog" aria-modal="true" aria-label="All pages" tabindex="-1">${NAV.slice(1).map(([g, ks]) => `<div class="ng-t">${g}</div><div class="sheet-g">${ks.map(k => `<a href="#${k}" class="${k === S.tab ? 'active' : ''}">${navIcon(k)}<span>${TAB_LABELS[k]}</span></a>`).join('')}</div>`).join('')}<div class="ng-t">Settings</div><div class="sheet-s">${act.map(([k, l]) => `<button class="btn" data-act="${k}">${esc(l)}</button>`).join('')}</div></div></div>`;
    $('#more-scrim').addEventListener('click', e => {
      const b = e.target.closest('[data-act]'); if (e.target.id === 'more-scrim' || e.target.closest('a')) { closeModal(); return; } if (!b) return;
      if (b.dataset.act === 'bench') { closeModal(); openPalette('compare with'); return; } if (b.dataset.act === 'lock') { window.lockPhone(); return; } if (b.dataset.act === 'theme') cycleTheme(); else $('#auto-btn').click(); closeModal();
    });
    $('.sheet').focus();
  }
  function openHelp() {
    lastFocus = document.activeElement;
    const rows = [[['Ctrl', 'K'], 'Search holdings, pages and actions'], [['/'], 'Search as well'], [['1'], 'to', ['0'], 'Jump to a page'], [['P'], 'Trades: this month’s plan'], [['R'], 'Refresh data'], [['H'], 'Blur or show amounts'], [['T'], 'Switch theme'], [['A'], 'Ask the research agent'], [['←', '→'], 'Walk through holdings, or through time on the chart'], [['Esc'], 'Close panels'], [['?'], 'This list']];
    $('#modal-root').innerHTML = `<div class="modal-scrim" id="help-scrim"><div class="help" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts" tabindex="-1">
      <h3>Keyboard shortcuts</h3>
      <div class="help-grid">${rows.map(r => r.length === 4 ? `<div><kbd>${r[0][0]}</kbd>–<kbd>${r[2][0]}</kbd></div><div>${r[3]}</div>` : `<div>${r[0].map(k => `<kbd>${k}</kbd>`).join('')}</div><div>${r[1]}</div>`).join('')}</div>
    </div></div>`;
    $('#help-scrim').addEventListener('mousedown', e => { if (e.target.id === 'help-scrim') closeModal(); });
    $('.help').focus();
  }
  let autoTimer = null;
  function applyAuto() {
    const b = $('#auto-btn'); b.classList.toggle('on', S.auto); b.setAttribute('aria-pressed', String(S.auto)); b.textContent = S.auto ? 'Every 15m' : 'Auto';
    clearInterval(autoTimer);
    if (S.auto && LIVE) autoTimer = setInterval(() => { if (document.visibilityState === 'visible') refresh(true); }, 15 * 60 * 1000);
  }

  // init ---------------------------------------------------------------------
  function init() {
    // Plotly finishes auto-margin layout asynchronously; when a chart is replaced mid-layout (quick setting changes)
    // that pending step rejects harmlessly. Swallow only that known message.
    window.addEventListener('unhandledrejection', e => { if (/_redrawFromAutoMarginCount/.test(String(e.reason && e.reason.message))) e.preventDefault(); });
    if (PHONE) document.body.classList.add('phone'); if (CLOUD) document.body.classList.add('cloud'); buildShell(); if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
    const hash = location.hash.slice(1); if (RENDER[hash]) S.tab = hash; markNav();
    window.addEventListener('hashchange', () => goTo(location.hash.slice(1)));
    $('#skip').addEventListener('click', e => { e.preventDefault(); $('#main').focus(); });
    $('#bench-select').addEventListener('change', e => { S.bench = e.target.value; store.set('bench', S.bench); render(); });
    $('#refresh-btn').addEventListener('click', () => refresh());
    $('#theme-btn').addEventListener('click', cycleTheme);
    $('#privacy-btn').addEventListener('click', togglePrivacy);
    $('#search-btn').addEventListener('click', () => openPalette());
    if (/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)) $('#kbd-k').textContent = '⌘ K';
    let rz = 0; window.addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(() => { const el = $('.tab.active'); if (el) $$('.seg', el).forEach(slideThumb); }, 120); });
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { const el = $('.tab.active'); if (el) $$('.seg', el).forEach(slideThumb); });
    $('#auto-btn').addEventListener('click', () => { if (!LIVE) { toast('Auto refresh works in the live dashboard (python -m portfolio_dashboard serve).'); return; } S.auto = !S.auto; store.set('auto', S.auto); applyAuto(); toast(S.auto ? 'Auto refresh every 15 minutes' : 'Auto refresh off'); });
    $('#drawer-prev').addEventListener('click', () => stepHolding(-1)); $('#drawer-next').addEventListener('click', () => stepHolding(1)); $('#drawer-close').addEventListener('click', closeDrawer); $('#scrim').addEventListener('click', closeDrawer);
    document.addEventListener('keydown', e => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) { e.preventDefault(); if (!closeModal()) openPalette(); return; }
      if (e.key === 'Escape') { if (!closeModal()) closeDrawer(); return; }
      if ($('#modal-root').firstChild) return;
      if (e.target.matches?.('input, select, textarea') || e.ctrlKey || e.metaKey || e.altKey) return;
      if ($('#drawer').classList.contains('open') && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { e.preventDefault(); stepHolding(e.key === 'ArrowLeft' ? -1 : 1); return; }
      if (e.key === '/') { e.preventDefault(); openPalette(); return; }
      if (e.key === 'p' || e.key === 'P') location.hash = 'trades';
      if (e.key === '?') { openHelp(); return; }
      if (e.key === 'r' || e.key === 'R') refresh();
      if (e.key === 'h' || e.key === 'H') togglePrivacy();
      if (e.key === 't' || e.key === 'T') cycleTheme();
      if (e.key === 'a' || e.key === 'A') { e.preventDefault(); location.hash = 'agent'; setTimeout(() => { const i = $('#ag-input'); if (i && !AG.running) i.focus(); }, 120); }
      const n = +e.key; if (e.key >= '0' && e.key <= '9') location.hash = Object.keys(RENDER)[n === 0 ? 9 : n - 1];
    });
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { themeReset(); if (S.theme === 'auto') render(); });
    setInterval(setStatus, 30000);
    applyTheme(); applyAuto(); applyPrivacy(); if (!CLOUD) agentInit();

    const embedded = JSON.parse($('#report-data').textContent || 'null');
    if (embedded) { setData(embedded, $('#report-data').textContent); return; }
    if (!LIVE) { $('#empty').hidden = false; loadFailed('No data in this file.'); return; }
    $('#empty').hidden = false;
    (async () => {
      try {
        // show the saved report at once; if a rebuild is running (first start of the day), swap in the new one when it is ready
        const shown = await loadReport(); let st = await (await fetch('/api/status', { cache: 'no-store' })).json();
        if (st.running) { st = await pollUntilDone(); setRefreshing(false); if (!st.error && await loadReport()) return; if (shown && st.error) toast('Refresh failed: ' + st.error, true); }
        if (!shown) {
          if (st.error) { loadFailed('Refresh failed: ' + st.error); return; }
          await refresh(true);
        }
      } catch (e) { setRefreshing(false); loadFailed('Could not reach the dashboard server.'); }
    })();
  }
  if (IN_WORKER) workerMain(); else if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
