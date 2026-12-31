  // ================================================================== QUANT LAB
  // Inlined into app.js (inside its closure) by payload.render_app. Everything here is computed in the
  // browser from the report: covariance estimation, PCA, optimisers, walk-forward tests, Monte Carlo,
  // significance tests and factor-based crisis replays. GARCH, factor premia and crisis factor paths
  // come precomputed from Python (quant.py).

  // ---------------------------------------------------------------- cache
  const QC = new Map();
  const memo = (k, fn) => { if (!QC.has(k)) QC.set(k, fn()); return QC.get(k); };
  function quantReset() { QC.clear(); }

  // ---------------------------------------------------------------- linear algebra & stats
  const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
  const matVec = (A, x) => A.map(r => dot(r, x));
  const quad = (A, x) => dot(x, matVec(A, x));
  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
  function jacobiEigen(M) {
    // symmetric eigen-decomposition (cyclic Jacobi); values descending, vectors[k] = k-th eigenvector
    const n = M.length; const a = M.map(r => r.slice()); const v = M.map((_, i) => M.map((__, j) => (i === j ? 1 : 0)));
    for (let sweep = 0; sweep < 80; sweep++) {
      let off = 0; for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) off += a[i][j] * a[i][j];
      if (off < 1e-24) break;
      for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) {
        const apq = a[p][q]; if (Math.abs(apq) < 1e-300) continue;
        const th = (a[q][q] - a[p][p]) / (2 * apq);
        const t = (th >= 0 ? 1 : -1) / (Math.abs(th) + Math.sqrt(th * th + 1));
        const c = 1 / Math.sqrt(t * t + 1), s = t * c;
        for (let k = 0; k < n; k++) { const x = a[k][p], y = a[k][q]; a[k][p] = c * x - s * y; a[k][q] = s * x + c * y; }
        for (let k = 0; k < n; k++) { const x = a[p][k], y = a[q][k]; a[p][k] = c * x - s * y; a[q][k] = s * x + c * y; }
        for (let k = 0; k < n; k++) { const x = v[k][p], y = v[k][q]; v[k][p] = c * x - s * y; v[k][q] = s * x + c * y; }
      }
    }
    const idx = [...Array(n).keys()].sort((i, j) => a[j][j] - a[i][i]);
    return { values: idx.map(i => a[i][i]), vectors: idx.map(i => v.map(r => r[i])) };
  }
  function solve(A, b) { // Gaussian elimination with partial pivoting (small systems)
    const n = b.length; const M = A.map((r, i) => [...r, b[i]]);
    for (let c = 0; c < n; c++) {
      let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
      [M[c], M[p]] = [M[p], M[c]]; const d = M[c][c] || 1e-12;
      for (let r = 0; r < n; r++) if (r !== c) { const f = M[r][c] / d; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; }
    }
    return M.map((r, i) => r[n] / (r[i] || 1e-12));
  }
  function normCdf(x) {
    const z = Math.abs(x) / Math.SQRT2; const t = 1 / (1 + 0.3275911 * z);
    const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z);
    return x >= 0 ? 0.5 * (1 + y) : 0.5 * (1 - y);
  }
  function rng32(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  const moments = r => { const m = mean(r), sd = std(r); return { m, sd, skew: mean(r.map(x => ((x - m) / sd) ** 3)), kurt: mean(r.map(x => ((x - m) / sd) ** 4)) }; }; // raw kurtosis
  const pctile = (sorted, q) => { const p = (sorted.length - 1) * q, lo = Math.floor(p), hi = Math.ceil(p); return sorted[lo] + (sorted[hi] - sorted[lo]) * (p - lo); };
  const corrOf = C => { const sd = C.map((r, i) => Math.sqrt(r[i])); return C.map((r, i) => r.map((c, j) => c / (sd[i] * sd[j] || 1))); };

  // covariance of N series (cols[i] has T values). Unbiased sample covariance.
  function sampleCov(cols) {
    const N = cols.length, T = cols[0].length; const mu = cols.map(mean); const y = cols.map((c, i) => c.map(x => x - mu[i]));
    const S = Array.from({ length: N }, () => new Array(N).fill(0));
    for (let i = 0; i < N; i++) for (let j = i; j < N; j++) { const v = dot(y[i], y[j]) / (T - 1); S[i][j] = S[j][i] = v; }
    return S;
  }
  // Ledoit & Wolf (2004) "Honey, I shrunk the sample covariance matrix": constant-correlation target.
  function ledoitWolf(cols) {
    const N = cols.length, T = cols[0].length; const mu = cols.map(mean); const y = cols.map((c, i) => c.map(x => x - mu[i]));
    const S = Array.from({ length: N }, () => new Array(N).fill(0));
    for (let i = 0; i < N; i++) for (let j = i; j < N; j++) { const v = dot(y[i], y[j]) / T; S[i][j] = S[j][i] = v; }
    const sd = S.map((r, i) => Math.sqrt(r[i]));
    let rs = 0; for (let i = 0; i < N; i++) for (let j = i + 1; j < N; j++) rs += S[i][j] / (sd[i] * sd[j]);
    const rbar = N > 1 ? 2 * rs / (N * (N - 1)) : 0;
    const F = S.map((r, i) => r.map((v, j) => (i === j ? v : rbar * sd[i] * sd[j])));
    const y2 = y.map(c => c.map(x => x * x));
    let piSum = 0, rho = 0, gam = 0; const piDiag = new Array(N).fill(0);
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
      let p = 0; for (let t = 0; t < T; t++) { const d = y[i][t] * y[j][t] - S[i][j]; p += d * d; } p /= T;
      piSum += p; if (i === j) piDiag[i] = p; gam += (F[i][j] - S[i][j]) ** 2;
    }
    rho = sum(piDiag);
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
      if (i === j) continue;
      let tii = 0, tjj = 0;
      for (let t = 0; t < T; t++) { const cij = y[i][t] * y[j][t] - S[i][j]; tii += (y2[i][t] - S[i][i]) * cij; tjj += (y2[j][t] - S[j][j]) * cij; }
      tii /= T; tjj /= T;
      rho += rbar / 2 * (Math.sqrt(S[j][j] / S[i][i]) * tii + Math.sqrt(S[i][i] / S[j][j]) * tjj);
    }
    const kappa = gam > 0 ? (piSum - rho) / gam : 0; const delta = clamp(kappa / T, 0, 1);
    const C = S.map((r, i) => r.map((v, j) => (delta * F[i][j] + (1 - delta) * v) * T / (T - 1)));
    return { C, delta, rbar };
  }
  // Statistical factor model: OLS of each asset on the Fama-French factors + EUR/USD, Σ = BΣfBᵀ + D
  function factorCov(cols, dates) {
    const fw = D.factors.weekly; if (!fw) return null;
    const names = ['Mkt-RF', 'SMB', 'HML', 'RMW', 'CMA', 'MOM', 'FX'].filter(k => fw.cols[k]);
    const pos = new Map(fw.dates.map((d, i) => [d, i]));
    const rows = dates.map((d, t) => [t, pos.get(d)]).filter(([, i]) => i != null && names.every(k => ok(fw.cols[k][i])));
    if (rows.length < 30) return null;
    const Fm = rows.map(([, i]) => names.map(k => fw.cols[k][i]));
    const K = names.length; const X = Fm.map(f => [1, ...f]);
    const XtX = Array.from({ length: K + 1 }, (_, a) => Array.from({ length: K + 1 }, (__, b) => sum(X.map(x => x[a] * x[b]))));
    const B = [], resid = [];
    cols.forEach(c => {
      const y = rows.map(([t]) => c[t]); const Xty = Array.from({ length: K + 1 }, (_, a) => sum(X.map((x, r) => x[a] * y[r])));
      const beta = solve(XtX, Xty); const u = y.map((v, r) => v - dot(X[r], beta));
      B.push(beta.slice(1)); resid.push(dot(u, u) / Math.max(u.length - K - 1, 1));
    });
    const Sf = sampleCov(names.map((_, k) => Fm.map(f => f[k])));
    const N = cols.length; const C = Array.from({ length: N }, () => new Array(N).fill(0));
    for (let i = 0; i < N; i++) for (let j = i; j < N; j++) {
      const v = dot(B[i], matVec(Sf, B[j])) + (i === j ? resid[i] : 0);
      C[i][j] = C[j][i] = v;
    }
    const sys = cols.map((_, i) => dot(B[i], matVec(Sf, B[i])) / C[i][i]);
    return { C, B, names, resid, sys, obs: rows.length };
  }

  // ---------------------------------------------------------------- optimisers (long-only, fully invested)
  function projCapSimplex(v, cap) { // Euclidean projection onto {0 ≤ w_i ≤ cap_i, Σw = 1}: bisection on the shift τ (cap: number or array)
    const cp = i => (typeof cap === 'number' ? cap : cap[i]);
    let lo = Infinity, hi = -Infinity, cmax = 0; for (let i = 0; i < v.length; i++) { if (v[i] < lo) lo = v[i]; if (v[i] > hi) hi = v[i]; cmax = Math.max(cmax, cp(i)); }
    lo -= cmax + 1; hi += 1; let t = 0;
    for (let it = 0; it < 60; it++) {
      t = (lo + hi) / 2; let s = 0; for (let i = 0; i < v.length; i++) { const d = v[i] - t, c = cp(i); s += d <= 0 ? 0 : d >= c ? c : d; }
      if (Math.abs(s - 1) < 1e-13) break; if (s > 1) lo = t; else hi = t;
    }
    return v.map((x, i) => clamp(x - t, 0, cp(i)));
  }
  function lamMax(C) { let x = C.map(() => 1); let l = 1; for (let i = 0; i < 60; i++) { const y = matVec(C, x); l = Math.sqrt(dot(y, y)); x = y.map(v => v / (l || 1)); } return l; }
  // maximise wᵀμ − γ/2 wᵀCw over the capped simplex (accelerated projected gradient)
  function mvSolve(C, mu, gamma, cap, w0, L) {
    const n = mu.length; const step = 1 / (gamma * L + 1e-12);
    let w = projCapSimplex((w0 || new Array(n).fill(1 / n)).slice(), cap), y = w.slice(), tk = 1;
    for (let it = 0; it < 500; it++) {
      const Cy = matVec(C, y); const g = y.map((v, i) => v + step * (mu[i] - gamma * Cy[i]));
      const wn = projCapSimplex(g, cap);
      let diff = 0, rs = 0; for (let i = 0; i < n; i++) { const d = wn[i] - w[i]; diff = Math.max(diff, Math.abs(d)); rs += (y[i] - wn[i]) * d; }
      if (rs > 0) { tk = 1; y = wn.slice(); w = wn; continue; } // adaptive restart (O'Donoghue & Candès 2015)
      const tn = (1 + Math.sqrt(1 + 4 * tk * tk)) / 2;
      y = wn.map((v, i) => v + (tk - 1) / tn * (v - w[i])); w = wn; tk = tn;
      if (diff < 1e-8) break;
    }
    return w;
  }
  function capRedistribute(w, cap) {
    let x = w.slice();
    for (let it = 0; it < 50; it++) {
      let ex = 0; x = x.map(v => { if (v > cap) { ex += v - cap; return cap; } return v; });
      if (ex < 1e-12) break;
      const free = sum(x.filter(v => v < cap - 1e-12)); if (free <= 0) break;
      x = x.map(v => (v < cap - 1e-12 ? v + ex * v / free : v));
    }
    const s = sum(x); return x.map(v => v / s);
  }
  function ercSolve(C) { // equal risk contributions, cyclical coordinate descent (Griveau-Billion, Richard & Roncalli 2013)
    const n = C.length; const b = 1 / n; const x = C.map((r, i) => 1 / Math.sqrt(r[i]));
    for (let it = 0; it < 500; it++) {
      let mx = 0;
      for (let i = 0; i < n; i++) {
        let c = 0; for (let j = 0; j < n; j++) if (j !== i) c += C[i][j] * x[j];
        const nx = (-c + Math.sqrt(c * c + 4 * C[i][i] * b)) / (2 * C[i][i]); mx = Math.max(mx, Math.abs(nx - x[i]) / (x[i] || 1)); x[i] = nx;
      }
      if (mx < 1e-10) break;
    }
    const s = sum(x); return x.map(v => v / s);
  }
  function hrpSolve(C) { // López de Prado (2016) hierarchical risk parity
    const n = C.length; const R = corrOf(C);
    const d = R.map(r => r.map(c => Math.sqrt(Math.max(0, 0.5 * (1 - c)))));
    const dd = d.map((_, i) => d.map((__, j) => Math.sqrt(sum(d.map((row, k) => (d[k][i] - d[k][j]) ** 2)))));
    let clusters = [...Array(n).keys()].map(i => ({ items: [i], left: null, right: null, h: 0 }));
    while (clusters.length > 1) {
      let best = [0, 1, Infinity];
      for (let a = 0; a < clusters.length; a++) for (let b = a + 1; b < clusters.length; b++) {
        let m = Infinity; for (const i of clusters[a].items) for (const j of clusters[b].items) m = Math.min(m, dd[i][j]);
        if (m < best[2]) best = [a, b, m];
      }
      const [a, b, h] = best; const nc = { items: [...clusters[a].items, ...clusters[b].items], left: clusters[a], right: clusters[b], h };
      clusters = clusters.filter((_, k) => k !== a && k !== b); clusters.push(nc);
    }
    const order = []; const walk = c => { if (!c.left) order.push(c.items[0]); else { walk(c.left); walk(c.right); } }; walk(clusters[0]);
    const w = new Array(n).fill(1);
    const cvar = items => { const iv = items.map(i => 1 / C[i][i]); const s = sum(iv); const ww = iv.map(v => v / s); let v = 0; items.forEach((i, a) => items.forEach((j, b) => { v += ww[a] * ww[b] * C[i][j]; })); return v; };
    const stack = [order];
    while (stack.length) {
      const it = stack.pop(); if (it.length < 2) continue;
      const h = Math.floor(it.length / 2); const L = it.slice(0, h), Rr = it.slice(h);
      const v1 = cvar(L), v2 = cvar(Rr); const al = 1 - v1 / (v1 + v2);
      L.forEach(i => { w[i] *= al; }); Rr.forEach(i => { w[i] *= 1 - al; }); stack.push(L, Rr);
    }
    return { w, order, tree: clusters[0] };
  }
  function enbOf(C, w, eig) { // Meucci (2009): effective number of uncorrelated (principal-component) bets
    const E = eig || jacobiEigen(C); const pv = quad(C, w);
    const p = E.vectors.map((v, k) => Math.max(0, dot(v, w) ** 2 * E.values[k] / pv));
    const s = sum(p) || 1; const pn = p.map(x => x / s);
    return { enb: Math.exp(-sum(pn.map(x => (x > 0 ? x * Math.log(x) : 0)))), p: pn };
  }

  // ---------------------------------------------------------------- universe and inputs
  const QGROUPS = ['Yours', 'Index', 'Factor', 'Bonds', 'Gold', 'Stock', 'Other'];
  const groupColor = (g, t) => t.s[Math.max(0, QGROUPS.indexOf(g))] || t.mut;
  const WIN_WEEKS = { '1Y': 52, '2Y': 104, '3Y': 156 };
  const candByKey = k => (D.quant?.candidates || []).find(c => c.key === k);
  function qLabel(k) {
    if (k.startsWith('B:')) return k.slice(2) + ' index';
    if (k.startsWith('C:')) return (candByKey(k) || {}).name || k.slice(2);
    return shortOf(k);
  }
  function qAssets(level) {
    return memo('assets:' + level, () => {
      const out = []; const held = new Set();
      Object.keys(D.series.weights).forEach(s => { if (D.weekly.assets[s]) { out.push({ key: s, sym: s, label: shortOf(s), group: 'Yours' }); held.add(s); } });
      if (level !== 'own') {
        D.meta.benchmarks.forEach(b => {
          const sym = (D.meta.benchmark_symbols || {})[b]; if (held.has(sym) || !(D.weekly.benchmarks || {})[b]) return;
          held.add(sym); out.push({ key: 'B:' + b, sym, label: b + ' index', group: 'Index' });
        });
      }
      if (level === 'all') (D.quant?.candidates || []).forEach(c => { if (held.has(c.symbol) || !(D.weekly.extra || {})[c.symbol]) return; held.add(c.symbol); out.push({ key: c.key, sym: c.symbol, label: c.name, group: c.group || 'Other' }); });
      return out;
    });
  }
  // broad, diversified funds may take up to 35% of the book; single-country, thematic or sector funds 15%; single stocks 5%
  function isBroad(a) {
    if (['Index', 'Bonds', 'Factor'].includes(a.group)) return true; // global index, aggregate bond and world factor funds
    if (a.group !== 'Yours') return false;
    const h = holdingBySym(a.key) || {};
    return /\b(WORLD|ACWI|US)\)/.test(h.country_method || '') && !/small|semicon|robot|cyber|staples|banks/i.test(h.name || '');
  }
  const wkSeries = k => (k.startsWith('B:') ? (D.weekly.benchmarks || {})[k.slice(2)] : k.startsWith('C:') ? (D.weekly.extra || {})[k.slice(2)] : D.weekly.assets[k]);
  function dailySeries(k) {
    const s = D.series; return k.startsWith('B:') ? s.benchmarks[k.slice(2)] : k.startsWith('C:') ? (s.extra || {})[k.slice(2)] : s.assets[k];
  }
  function qWindow(assets, nW, endIdx) {
    const dates = D.weekly.dates; const end = endIdx == null ? dates.length : endIdx; const st = Math.max(0, end - nW);
    return { dates: dates.slice(st, end), cols: assets.map(a => (wkSeries(a.key) || []).slice(st, end).map(v => (ok(v) ? v : 0))) };
  }
  function qCov(cols, dates, method) {
    if (method === 'fm') { const f = factorCov(cols, dates); if (f) return { C: f.C.map(r => r.map(v => v * 52)), info: f }; }
    if (method === 'sample') return { C: sampleCov(cols).map(r => r.map(v => v * 52)) };
    const lw = ledoitWolf(cols); return { C: lw.C.map(r => r.map(v => v * 52)), info: lw };
  }
  const loadingsOf = sym => ((D.factors.universe || {})[sym] || {}).loadings;
  function qMu(assets, cols, model, erp, refCol) {
    const rf = D.meta.rf || 0; const P = (D.factors.premia || {}).factors || {};
    const ref = (D.weekly.benchmarks || {})[coreName()];
    const capm = () => { // refCol: the market series aligned with cols (needed when cols are resampled)
      const n = cols[0].length; const rr = refCol || (ref || []).slice(-n).map(v => (ok(v) ? v : 0)); const vr = cov(rr, rr);
      return cols.map(c => rf + (vr > 0 ? cov(c, rr) / vr : 1) * erp);
    };
    if (model === 'ens') { // model averaging: factor premia, valuation and equilibrium, equally weighted
      const ms = ['factor', 'val', 'capm'].map(m => qMu(assets, cols, m, erp, refCol));
      return assets.map((_, i) => mean(ms.map(m => m[i])));
    }
    if (model === 'capm') return capm();
    if (model === 'hist') {
      const ex = cols.map(c => mean(c) * 52 - rf); const m = mean(ex); return ex.map(x => rf + 0.5 * x + 0.5 * m);
    }
    const cp = capm();
    if (model === 'val') { // earnings yield + inflation − costs; bonds use their yield; others fall back to factor premia
      const infl = D.quant?.inflation ?? 0.02; const fac = qMu(assets, cols, 'factor', erp);
      return assets.map((a, i) => {
        const m = fundMetrics(a.sym); if (!m) return fac[i];
        const eyv = m.kind === 'stock' && ok(m.ey_tr) && m.ey_tr > 0 && ok(m.ey) ? (m.ey + m.ey_tr) / 2 : m.ey; // stocks: blend forward with trailing
        if (ok(eyv) && eyv > 0) return clamp(eyv, 0, 0.2) + infl - (m.ter || 0);
        if (a.group === 'Bonds' && ok(m.dy) && m.dy > 0) return m.dy - (m.ter || 0);
        return fac[i];
      });
    }
    return assets.map((a, i) => {
      const L = loadingsOf(a.sym); if (!L) return cp[i];
      // momentum is excluded by default: a 3-year momentum loading mostly reflects what went up recently, so pricing it
      // in would make the model buy past winners and sell past losers
      const ks = S.qMom ? ['SMB', 'HML', 'RMW', 'CMA', 'MOM'] : ['SMB', 'HML', 'RMW', 'CMA'];
      return rf + L['Mkt-RF'] * erp + 0.5 * ks.reduce((s, k) => s + (L[k] || 0) * ((P[k] || {}).ann || 0), 0);
    });
  }
  function portLoadings(assets, w) {
    const fb = loadingsOf((D.meta.benchmark_symbols || {})[D.meta.default_benchmark]) || {};
    const out = { 'Mkt-RF': 0, SMB: 0, HML: 0, RMW: 0, CMA: 0, MOM: 0 };
    assets.forEach((a, i) => { if (!w[i]) return; const L = loadingsOf(a.sym) || fb; Object.keys(out).forEach(k => { out[k] += w[i] * (L[k] || 0); }); });
    return out;
  }
  function replay(ep, L) { // compounded weekly factor-model return through a historical episode
    let v = 1, m = 1; const path = [], mkt = [];
    ep.dates.forEach((_, t) => {
      const rf = ep.f.RF[t] || 0;
      v *= 1 + rf + Object.keys(L).reduce((s, k) => s + L[k] * (ep.f[k] ? ep.f[k][t] : 0), 0);
      m *= 1 + rf + ep.f['Mkt-RF'][t];
      path.push(v - 1); mkt.push(m - 1);
    });
    let peak = 1, mdd = 0, x = 1; path.forEach(p => { x = 1 + p; peak = Math.max(peak, x); mdd = Math.min(mdd, x / peak - 1); });
    return { total: v - 1, market: m - 1, path, mkt, mdd };
  }
  const curWeights = assets => { const W = D.series.weights; const w = assets.map(a => W[a.key] || 0); const s = sum(w) || 1; return w.map(x => x / s); };

  const PORTS = {
    current: ['Current', 'Your holdings at today’s weights.'],
    ew: ['Equal weight (1/N)', 'The same amount in every fund. DeMiguel, Garlappi & Uppal (2009) found optimised portfolios rarely beat it out of sample.'],
    minvar: ['Minimum variance', 'The lowest volatility the funds allow. Ignores expected returns entirely, so it is the most robust optimiser.'],
    maxsharpe: ['Max Sharpe', 'The most expected return per unit of risk (the tangency portfolio), under the return assumptions you picked.'],
    erc: ['Risk parity', 'Every fund contributes the same share of portfolio risk (equal risk contribution).'],
    hrp: ['Hierarchical risk parity', 'López de Prado (2016): clusters similar funds, then splits risk top-down between clusters. No matrix inversion, so it is stable.'],
    maxdiv: ['Max diversification', 'Choueifaty & Coignard (2008): maximises weighted-average volatility ÷ portfolio volatility.'],
  };
  function optimiseAll(assets, C, mu, cap, lite = false) {
    const n = assets.length; const capE = Math.max(cap, 1 / n + 1e-9); const L = lamMax(C); const rf = D.meta.rf || 0;
    const K = lite ? 12 : 28, GS = lite ? 10 : 16;
    const sd = C.map((r, i) => Math.sqrt(r[i]));
    const minvar = mvSolve(C, new Array(n).fill(0), 1, capE, null, L);
    // efficient frontier: sweep risk aversion; keep the upper branch
    const front = []; let w0 = minvar;
    for (let k = 0; k <= K; k++) {
      const g = Math.exp(Math.log(400) - k * (Math.log(400) - Math.log(0.4)) / K);
      const w = mvSolve(C, mu, g, capE, w0, L); w0 = w;
      front.push({ g, w, vol: Math.sqrt(quad(C, w)), ret: dot(mu, w) });
    }
    front.unshift({ g: Infinity, w: minvar, vol: Math.sqrt(quad(C, minvar)), ret: dot(mu, minvar) });
    const shp = p => (p.ret - rf) / p.vol;
    let bi = 0; front.forEach((p, i) => { if (shp(p) > shp(front[bi])) bi = i; });
    // refine the tangency portfolio with a golden-section search in log(γ) around the best grid point
    let ms = front[bi];
    if (bi > 0 && bi < front.length - 1) {
      let a = Math.log(front[bi + 1].g), b = Math.log(isFinite(front[bi - 1].g) ? front[bi - 1].g : front[bi].g * 3);
      const f = lg => { const w = mvSolve(C, mu, Math.exp(lg), capE, ms.w, L); const p = { w, vol: Math.sqrt(quad(C, w)), ret: dot(mu, w) }; return [shp(p), p]; };
      const gr = (Math.sqrt(5) - 1) / 2;
      for (let it = 0; it < GS; it++) { const c1 = b - gr * (b - a), c2 = a + gr * (b - a); const [s1, p1] = f(c1), [s2, p2] = f(c2); if (s1 > s2) { b = c2; if (s1 > shp(ms)) ms = p1; } else { a = c1; if (s2 > shp(ms)) ms = p2; } }
    }
    const R = corrOf(C);
    const z = mvSolve(R, new Array(n).fill(0), 1, 1, null, lamMax(R));
    const md = capRedistribute(z.map((v, i) => v / sd[i]).map((v, _, a) => v / sum(a)), capE);
    const h = hrpSolve(C);
    const frontier = front.filter((p, i) => i === 0 || p.ret > front[i - 1].ret - 1e-7).sort((x, y) => x.vol - y.vol);
    return {
      frontier, hrpOrder: h.order,
      w: { current: curWeights(assets), ew: new Array(n).fill(1 / n), minvar, maxsharpe: ms.w, erc: capRedistribute(ercSolve(C), capE), hrp: capRedistribute(h.w, capE), maxdiv: md },
    };
  }
  function portStats(assets, C, mu, w, eig, cur) {
    const vol = Math.sqrt(quad(C, w)), ret = dot(mu, w); const sd = C.map((r, i) => Math.sqrt(r[i])); const rf = D.meta.rf || 0;
    const L = portLoadings(assets, w); const eps = (D.factors.episodes || []).map(ep => ({ ep, r: replay(ep, L) }));
    const worst = eps.reduce((m, x) => (!m || x.r.total < m.r.total ? x : m), null);
    const Cw = matVec(C, w);
    return {
      ret, vol, sharpe: (ret - rf) / vol, enb: enbOf(C, w, eig).enb, dr: dot(w, sd) / vol, maxw: Math.max(...w),
      n: w.filter(x => x > 0.005).length, turnover: cur ? sum(w.map((x, i) => Math.abs(x - cur[i]))) / 2 : 0,
      loadings: L, worst, rc: w.map((x, i) => x * Cw[i] / (vol * vol)),
    };
  }
  function qOptimise(o) {
    const key = ['opt', o.uni, o.win, o.ret, o.cov, o.cap, o.erp, o.mom].join('|');
    return memo(key, () => {
      const assets = qAssets(o.uni); const wd = qWindow(assets, WIN_WEEKS[o.win] || 156);
      const { C, info } = qCov(wd.cols, wd.dates, o.cov); const mu = qMu(assets, wd.cols, o.ret, o.erp);
      const res = optimiseAll(assets, C, mu, o.cap); const eig = jacobiEigen(C); const cur = res.w.current;
      const stats = {}; Object.keys(res.w).forEach(k => { stats[k] = portStats(assets, C, mu, res.w[k], eig, cur); });
      const assetPts = assets.map((a, i) => ({ ...a, vol: Math.sqrt(C[i][i]), ret: mu[i] }));
      return { assets, C, mu, info, ...res, stats, assetPts, weeks: wd.dates.length };
    });
  }
  // walk-forward out-of-sample test: re-optimise every 4 weeks on the trailing 52 weeks, hold the weights
  // runs in small chunks (one rebalance per tick) so the page stays responsive; result cached
  function qWalk(o, onProgress) {
    const key = ['walk', o.uni, o.ret, o.cov, o.cap, o.erp, o.mom, benchName()].join('|');
    if (IN_WORKER) return new Promise(() => {}); // the page runs this one itself, in small steps with a progress bar
    if (QC.has(key)) return Promise.resolve(QC.get(key));
    if (QC.has(key + '|run')) return QC.get(key + '|run');
    const job = new Promise(resolve => {
      const assets = qAssets(o.uni); const T = D.weekly.dates.length; const look = 52, every = 4;
      if (T < look + 20) { QC.set(key, null); resolve(null); return; }
      const all = qWindow(assets, T, T).cols;
      const names = ['current', 'ew', 'minvar', 'maxsharpe', 'erc', 'hrp', 'maxdiv'];
      const ret = Object.fromEntries(names.map(k => [k, []])); const turn = Object.fromEntries(names.map(k => [k, 0]));
      let prev = null; const dates = []; const starts = []; for (let t0 = look; t0 < T; t0 += every) starts.push(t0);
      let j = 0; const gen = D;
      const step = () => {
        if (gen !== D) return; // data was refreshed meanwhile
        const t0 = starts[j];
        const cols = all.map(c => c.slice(t0 - look, t0)); const dts = D.weekly.dates.slice(t0 - look, t0);
        const { C } = qCov(cols, dts, o.cov); const mu = qMu(assets, cols, o.ret, o.erp);
        const res = optimiseAll(assets, C, mu, o.cap, true);
        names.forEach(k => { if (prev) turn[k] += sum(res.w[k].map((x, i) => Math.abs(x - prev[k][i]))) / 2; });
        for (let t = t0; t < Math.min(T, t0 + every); t++) { dates.push(D.weekly.dates[t]); names.forEach(k => ret[k].push(sum(res.w[k].map((x, i) => x * all[i][t])))); }
        prev = res.w; j++;
        if (onProgress) onProgress(j / starts.length);
        if (j < starts.length) { setTimeout(step, 0); return; }
        finish();
      };
      const finish = () => {
      const bw = ((D.weekly.benchmarks || {})[benchName()] || []).slice(T - dates.length).map(v => (ok(v) ? v : 0));
      const stat = r => { const n2 = r.length; const g = r.reduce((p, x) => p * (1 + x), 1); const vol = std(r) * Math.sqrt(52); const ann = g ** (52 / n2) - 1; return { ann, vol, sharpe: (mean(r) * 52 - (D.meta.rf || 0)) / vol, mdd: Math.min(...drawdownSeries(r)), total: g - 1 }; };
      const years = dates.length / 52;
      const stats = Object.fromEntries(names.map(k => [k, { ...stat(ret[k]), turnover: turn[k] / years }]));
      stats.bench = { ...stat(bw), turnover: 0 };
      const out = { dates, ret: { ...ret, bench: bw }, stats, years };
      QC.set(key, out); QC.delete(key + '|run'); resolve(out);
      };
      setTimeout(step, 0);
    });
    QC.set(key + '|run', job);
    return job;
  }

  // ---------------------------------------------------------------- shared bits for the views
  const S_Q = () => ({ uni: S.qUni, win: S.qWin, ret: S.qRet, cov: S.qCov, cap: S.qCap, erp: S.qErp ?? D.quant?.erp ?? 0.043, mom: !!S.qMom });
  const qPortName = k => (PORTS[k] || [k])[0];
  function pickedPortfolio() { // the optimiser portfolio the user selected, as {name, weights by key}
    const o = qOptimise(S_Q()); const k = o.w[S.qPick] ? S.qPick : 'maxsharpe';
    const w = {}; o.assets.forEach((a, i) => { if (o.w[k][i] > 1e-4) w[a.key] = o.w[k][i]; });
    return { key: k, name: qPortName(k), w };
  }
  function weeklyOf(wByKey) { // weekly portfolio returns for weights keyed by asset key (rescaled to 100%)
    const keys = Object.keys(wByKey).filter(k => wByKey[k] > 0); const tot = sum(keys.map(k => wByKey[k])) || 1;
    const fb = (D.weekly.benchmarks || {})[D.meta.default_benchmark] || [];
    return D.weekly.dates.map((_, t) => sum(keys.map(k => { const s = wkSeries(k); const v = s && ok(s[t]) ? s[t] : fb[t]; return wByKey[k] / tot * (ok(v) ? v : 0); })));
  }
  function loadingsByKey(wByKey) {
    const fb = loadingsOf((D.meta.benchmark_symbols || {})[D.meta.default_benchmark]) || {};
    const out = { 'Mkt-RF': 0, SMB: 0, HML: 0, RMW: 0, CMA: 0, MOM: 0 }; const tot = sum(Object.values(wByKey)) || 1;
    Object.entries(wByKey).forEach(([k, w]) => {
      const sym = k.startsWith('B:') ? (D.meta.benchmark_symbols || {})[k.slice(2)] : k.startsWith('C:') ? k.slice(2) : k;
      const L = loadingsOf(sym) || fb; Object.keys(out).forEach(f => { out[f] += w / tot * (L[f] || 0); });
    });
    return out;
  }
  function expReturnByKey(wByKey) { // expected annual return of any weight set, under the optimiser's return model
    const o = qOptimise({ ...S_Q(), uni: 'all' }); const tot = sum(Object.values(wByKey)) || 1;
    const idx = new Map(o.assets.map((a, i) => [a.key, i]));
    let s = 0; Object.entries(wByKey).forEach(([k, w]) => { const i = idx.get(k); s += w / tot * (i != null ? o.mu[i] : o.mu[0]); });
    return s;
  }
  function portfolioChoices() {
    const out = [['current', 'Current', { ...D.series.weights }]];
    if (S.lab && S.lab.w) out.push(['lab', 'Lab target', { ...S.lab.w }]);
    const p = pickedPortfolio(); out.push(['opt', `Optimiser: ${p.name}`, p.w]);
    out.push(['world', '100% ' + coreName(), { ['B:' + coreName()]: 1 }]);
    return out;
  }
  const verdict = (lvl, html) => `<div class="verdict ${lvl}"><span class="badge ${lvl}">${{ info: 'i', warn: '!', good: '✓' }[lvl]}</span><div>${html}</div></div>`;
  const qIntro = (title, body) => `<div class="q-intro"><div class="q-t">${title}</div><div class="q-b">${body}</div></div>`;

  // ================================================================== VIEW: risk model
  function qRiskView(el) {
    const t = T(); const g = D.quant?.garch; const inv = D.account.invested;
    const s = D.series; const r = s.holdings.filter(ok); const dts = s.dates.filter((_, i) => ok(s.holdings[i]));
    // EWMA (RiskMetrics, λ = 0.94)
    const lam = 0.94; const ew = []; let v = mean(r.slice(0, 30).map(x => x * x));
    r.forEach(x => { ew.push(Math.sqrt(v * TD)); v = lam * v + (1 - lam) * x * x; });
    const ewNow = Math.sqrt(v * TD);
    const rv21 = rolling(dts, r, null, 21, a => std(a) * Math.sqrt(TD));
    const sortedEw = [...ew.slice(60)].sort((a, b) => a - b); const pctRank = sortedEw.filter(x => x <= ewNow).length / sortedEw.length;
    const vol1y = std(r.slice(-252)) * Math.sqrt(TD);
    const mo = moments(r.slice(-756)); const skew = mo.skew, exk = mo.kurt - 3;
    const regime = pctRank > 0.9 ? ['warn', 'High-volatility regime'] : pctRank > 0.65 ? ['info', 'Above-normal volatility'] : pctRank < 0.25 ? ['good', 'Calm regime'] : ['info', 'Normal volatility'];

    // covariance estimators compared (weekly, 1Y)
    const assets = qAssets('own'); const wd = qWindow(assets, 52); const w = curWeights(assets);
    const est = [['Sample', qCov(wd.cols, wd.dates, 'sample')], ['Ledoit-Wolf shrinkage', qCov(wd.cols, wd.dates, 'lw')], ['Factor model (FF5 + MOM + EUR/USD)', qCov(wd.cols, wd.dates, 'fm')]];
    const estRows = est.map(([n, c]) => {
      const pv = Math.sqrt(quad(c.C, w)); let extra = '';
      if (c.info && 'delta' in c.info) extra = `shrinkage ${F.pct(c.info.delta, 0)} toward average correlation ${F.num(c.info.rbar)}`;
      if (c.info && c.info.sys) extra = `${c.info.obs} weeks; on average ${F.pct(mean(c.info.sys), 0)} of a fund’s variance is explained by the factors`;
      if (n === 'Sample') extra = `${wd.dates.length} weekly returns, no adjustment`;
      return `<tr><td class="l">${n}</td><td><b>${F.pct(pv)}</b></td><td class="l mut wrap-txt">${extra}</td></tr>`;
    }).join('');

    // GARCH term structure with Cornish-Fisher tails (moments scaled for aggregation)
    const hz = [[1, '1 day'], [5, '1 week'], [21, '1 month'], [63, '3 months'], [126, '6 months'], [252, '1 year']];
    const zc = -2.3263;
    const cf = (h) => { const S1 = skew / Math.sqrt(h), K1 = exk / h; return zc + (zc * zc - 1) * S1 / 6 + (zc ** 3 - 3 * zc) * K1 / 24 - (2 * zc ** 3 - 5 * zc) * S1 * S1 / 36; };
    const termRows = g ? hz.map(([h, l]) => {
      const sa = g.forecast_avg[h - 1]; const sh = sa * Math.sqrt(h / TD);
      return `<tr><td class="l">${l}</td><td>${F.pct(sa)}</td><td>${F.pct(-zc * sh, 1)}</td><td>${F.pct(-cf(h) * sh, 1)}</td><td>${F.money(-cf(h) * sh * inv)}</td></tr>`;
    }).join('') : '';

    // VaR backtest of the EWMA model: 1-day 99% and 95%, last 500 days
    const bt = (() => {
      const n = Math.min(500, r.length - 60); const st = r.length - n; const out = { d: [], r: [], v99: [], v95: [], x99: 0, x95: 0, n };
      for (let i = st; i < r.length; i++) {
        const sdd = ew[i] / Math.sqrt(TD); const v99 = -2.3263 * sdd, v95 = -1.6449 * sdd;
        out.d.push(dts[i]); out.r.push(r[i]); out.v99.push(v99); out.v95.push(v95);
        if (r[i] < v99) out.x99++; if (r[i] < v95) out.x95++;
      }
      const kup = (x, p) => { const T2 = n; const ph = x / T2; const l0 = (T2 - x) * Math.log(1 - p) + x * Math.log(p); const l1 = (x > 0 && x < T2) ? (T2 - x) * Math.log(1 - ph) + x * Math.log(ph) : (x === 0 ? T2 * Math.log(1) : 0); const LR = -2 * (l0 - l1); return 2 * (1 - normCdf(Math.sqrt(Math.max(LR, 0)))); };
      out.p99 = kup(out.x99, 0.01); out.p95 = kup(out.x95, 0.05);
      const last250 = out.r.slice(-250).filter((x, i) => x < out.v99.slice(-250)[i]).length; out.basel = last250; out.zone = last250 <= 4 ? 'green' : last250 <= 9 ? 'yellow' : 'red';
      return out;
    })();

    el.innerHTML = `
      ${qIntro('How much risk, right now', 'Volatility clusters: calm weeks follow calm weeks and storms follow storms. A GARCH(1,1) model and an exponentially weighted (EWMA) estimate track that, so these numbers react to the current market instead of averaging over three years. Based on today’s holdings.')}
      <div class="kpis">
        ${kpi('GARCH forecast, next day', g ? F.pct(g.next_day_vol) : '–', 'annualised volatility', '', 'sm')}
        ${kpi('EWMA volatility', F.pct(ewNow), `λ = 0.94 · ${F.pct(pctRank, 0)} percentile of 3 years`, '', 'sm')}
        ${kpi('Last 12 months', F.pct(vol1y), 'realised volatility', '', 'sm')}
        ${kpi('Long-run level', g ? F.pct(g.long_run_vol) : '–', g ? `GARCH mean reversion, half-life ${Math.round(g.half_life)} days` : '', '', 'sm')}
        ${kpi('Tail shape', `${F.num(skew, 2, true)} / ${F.num(exk, 1)}`, 'skew / excess kurtosis of daily returns', '', 'sm')}
      </div>
      <div class="gap"></div>
      ${verdict(regime[0], `<b>${regime[1]}.</b> Current EWMA volatility of ${F.pct(ewNow)} sits at the ${F.pct(pctRank, 0)} percentile of the last three years${g ? `; GARCH expects it to drift back towards ${F.pct(g.long_run_vol)}, losing half the gap in about ${Math.round(g.half_life)} trading days` : ''}. A 1-day loss of ${F.money(2.33 * ewNow / Math.sqrt(TD) * inv)} or more has roughly a 1% chance today, versus ${F.money(2.33 * vol1y / Math.sqrt(TD) * inv)} at average 12-month volatility.`)}
      <div class="gap"></div>
      <div class="grid g-main">
        ${card('Conditional volatility and forecast', chart('q-vol', 330), 'Annualised. GARCH(1,1) and EWMA estimates, realised 21-day volatility, and the GARCH forecast for the next 12 months')}
        ${card('Volatility term structure', `<div class="tbl-wrap"><table><thead><tr><th class="l">Horizon</th><th>Vol</th><th title="99% VaR, normal distribution">Normal</th><th title="99% VaR, Cornish-Fisher">Fat tails</th><th>€</th></tr></thead><tbody>${termRows}</tbody></table></div><p class="note">GARCH average volatility over each horizon. “Fat tails” uses the Cornish-Fisher expansion with the skew and kurtosis of daily returns, scaled down for longer horizons as returns aggregate. 99% VaR, before expected return, on ${F.money(inv)} invested.</p>`)}
      </div>
      <div class="gap"></div>
      <div class="grid g2">
        ${card('Does the VaR model work? Backtest', chart('q-bt', 280) + `<div class="tbl-wrap"><table><thead><tr><th class="l">EWMA 1-day VaR</th><th>Breaches</th><th>Expected</th><th>Kupiec p-value</th></tr></thead><tbody>
          <tr><td class="l">99%</td><td>${bt.x99}</td><td>${F.num(bt.n * 0.01, 1)}</td><td class="${bt.p99 < 0.05 ? 'neg' : ''}">${F.num(bt.p99, 2)}</td></tr>
          <tr><td class="l">95%</td><td>${bt.x95}</td><td>${F.num(bt.n * 0.05, 1)}</td><td class="${bt.p95 < 0.05 ? 'neg' : ''}">${F.num(bt.p95, 2)}</td></tr></tbody></table></div>
          <p class="note">Last ${bt.n} trading days. A p-value under 0.05 means the breach count is statistically inconsistent with the confidence level. Basel traffic light, last 250 days at 99%: <b>${bt.basel} breaches, ${bt.zone} zone</b> (green ≤ 4, yellow 5–9, red ≥ 10).</p>`, 'Daily returns against yesterday’s VaR; breaches highlighted')}
        ${card('Covariance estimators compared', `<div class="tbl-wrap"><table><thead><tr><th class="l">Estimator (52 weeks)</th><th>Portfolio vol</th><th class="l">Detail</th></tr></thead><tbody>${estRows}</tbody></table></div>
          <p class="note">With ${assets.length} funds and 52 weekly returns, a raw sample covariance has ${assets.length * (assets.length + 1) / 2} parameters estimated from little data, so optimisers built on it chase noise. Ledoit-Wolf shrinks it towards a constant-correlation matrix by the statistically optimal amount; the factor model imposes structure (6 Fama-French factors plus EUR/USD). The optimiser lets you pick any of the three.</p>
          ${g ? `<div class="kv" style="margin-top:12px"><div>GARCH ω, α, β</div><div>${g.omega.toExponential(2)}, ${F.num(g.alpha, 3)}, ${F.num(g.beta, 3)}</div><div>Persistence α + β</div><div>${F.num(g.persistence, 3)}</div><div>Observations</div><div>${g.obs} days</div></div>` : ''}`)}
      </div>`;

    if (g) {
      const last = g.dates[g.dates.length - 1]; const fut = []; const dd = new Date(last + 'T00:00:00Z');
      while (fut.length < 252) { dd.setUTCDate(dd.getUTCDate() + 1); const wd2 = dd.getUTCDay(); if (wd2 && wd2 < 6) fut.push(iso(dd)); }
      plot('q-vol', [
        { x: rv21.x, y: rv21.y, name: 'Realised 21-day', line: { color: t.mut, width: 1 }, hovertemplate: '%{y:.1%}<extra>Realised 21d</extra>' },
        { x: dts, y: ew, name: 'EWMA', line: { color: t.s[1], width: 1.5 }, hovertemplate: '%{y:.1%}<extra>EWMA</extra>' },
        { x: g.dates, y: g.cond_vol, name: 'GARCH', line: { color: t.s[0], width: 2 }, hovertemplate: '%{y:.1%}<extra>GARCH</extra>' },
        { x: [last, ...fut], y: [g.cond_vol[g.cond_vol.length - 1], ...g.forecast_path], name: 'Forecast', line: { color: t.gold, width: 2.5, dash: 'dot' }, hovertemplate: '%{y:.1%}<extra>Forecast</extra>' },
      ], layout({ hovermode: 'x unified', showlegend: true, yaxis: { tickformat: '.0%', rangemode: 'tozero' },
        shapes: [{ type: 'line', xref: 'paper', x0: 0, x1: 1, y0: g.long_run_vol, y1: g.long_run_vol, line: { color: t.axis, width: 1, dash: 'dash' } }],
        annotations: [{ xref: 'paper', x: 0, y: g.long_run_vol, text: 'long-run', showarrow: false, yanchor: 'bottom', xanchor: 'left', font: { size: 11, color: t.mut } }] }));
    }
    plot('q-bt', [
      { type: 'bar', x: bt.d, y: bt.r, marker: { color: bt.r.map((x, i) => (x < bt.v99[i] ? t.divNeg : x < bt.v95[i] ? t.s[1] : rgba(t.mut, 0.45))) }, hovertemplate: '%{x}: %{y:.2%}<extra></extra>', name: 'Return' },
      { x: bt.d, y: bt.v95, name: 'VaR 95%', line: { color: t.s[1], width: 1.2 }, hovertemplate: '%{y:.2%}<extra>VaR 95%</extra>' },
      { x: bt.d, y: bt.v99, name: 'VaR 99%', line: { color: t.divNeg, width: 1.5 }, hovertemplate: '%{y:.2%}<extra>VaR 99%</extra>' },
    ], layout({ hovermode: 'x unified', showlegend: true, bargap: 0, yaxis: { tickformat: '.0%' } }));
  }

  // ================================================================== VIEW: diversification anatomy
  function qDivView(el) {
    const t = T(); const assets = qAssets('own'); const nW = WIN_WEEKS[S.qWin] || 156; const wd = qWindow(assets, nW);
    const N = assets.length, Tn = wd.dates.length; const w = curWeights(assets);
    const S0 = sampleCov(wd.cols); const R = corrOf(S0); const eR = jacobiEigen(R);
    const mp = (1 + Math.sqrt(N / Tn)) ** 2; const signal = eR.values.filter(v => v > mp).length;
    const { C } = qCov(wd.cols, wd.dates, 'lw'); const eC = jacobiEigen(C); const en = enbOf(C, w, eC);
    const hhi = sum(w.map(x => x * x)); const sd = C.map((r, i) => Math.sqrt(r[i])); const pv = Math.sqrt(quad(C, w)); const dr = dot(w, sd) / pv;
    const pc1 = eR.values[0] / N;
    // principal component loadings (sign: make the largest-weight direction positive)
    const pcs = [0, 1, 2].map(k => { const v = eR.vectors[k]; const sg = sum(v) < 0 ? -1 : 1; return v.map(x => x * sg); });
    // rolling absorption ratio and average correlation (52-week window)
    const allW = qWindow(assets, D.weekly.dates.length); const k = Math.max(1, Math.round(N / 5)); const ar = { x: [], y: [], c: [] };
    for (let e = 52; e <= allW.dates.length; e += 1) {
      const cols = allW.cols.map(c => c.slice(e - 52, e)); const Rw = corrOf(sampleCov(cols)); const ev = jacobiEigen(Rw).values;
      ar.x.push(allW.dates[e - 1]); ar.y.push(sum(ev.slice(0, k)) / N);
      let s2 = 0, m = 0; for (let i = 0; i < N; i++) for (let j = i + 1; j < N; j++) { s2 += Rw[i][j]; m++; } ar.c.push(s2 / m);
    }
    // stress vs calm weeks
    const bw = (D.weekly.benchmarks || {})[benchName()] || []; const off = D.weekly.dates.length - Tn;
    const bb = wd.dates.map((_, i) => (ok(bw[off + i]) ? bw[off + i] : 0)); const pr = wd.dates.map((_, i) => sum(wd.cols.map((c, j) => w[j] * c[i])));
    const thr = quantile(bb, 0.2); const down = bb.map((x, i) => (x <= thr ? i : -1)).filter(i => i >= 0), up = bb.map((x, i) => (x > thr ? i : -1)).filter(i => i >= 0);
    const subCorr = idx => { const R2 = corrOf(sampleCov(wd.cols.map(c => idx.map(i => c[i])))); let s2 = 0, m = 0; for (let i = 0; i < N; i++) for (let j = i + 1; j < N; j++) { if (ok(R2[i][j])) { s2 += R2[i][j]; m++; } } return s2 / m; };
    const betaOn = idx => { const a = idx.map(i => pr[i]), b = idx.map(i => bb[i]); return cov(a, b) / cov(b, b); };
    const neg = bb.map((x, i) => (x < 0 ? i : -1)).filter(i => i >= 0), posI = bb.map((x, i) => (x >= 0 ? i : -1)).filter(i => i >= 0);
    const cDown = subCorr(down), cUp = subCorr(up), bDown = betaOn(neg), bUp = betaOn(posI);
    const sl = slice('holdings', S.qWin); const mp1 = monthly(sl.dates, sl.r), mb1 = monthly(sl.dates, sl.b);
    const ms = [...mp1.keys()].map(k2 => [mp1.get(k2), mb1.get(k2)]); const upm = ms.filter(x => x[1] > 0), dnm = ms.filter(x => x[1] < 0);
    const upCap = mean(upm.map(x => x[0])) / mean(upm.map(x => x[1])), dnCap = mean(dnm.map(x => x[0])) / mean(dnm.map(x => x[1]));
    const hr = hrpSolve(C); const ord = hr.order;

    el.innerHTML = `
      ${qIntro('How many bets you really hold', `Funds are not bets: two funds that move together are one bet with two labels. Principal component analysis splits your ${N} funds into uncorrelated components; Meucci’s <i>effective number of bets</i> counts how evenly your risk is spread across them.`)}
      <div class="controls"><span class="lbl">Window</span>${seg('qWin', [['1Y', '1Y'], ['2Y', '2Y'], ['3Y', '3Y']], S.qWin)}<span class="card-s">${Tn} weekly returns · benchmark ${esc(benchName())}</span></div>
      <div class="kpis">
        ${kpi('Funds', N, `effective ${F.num(1 / hhi, 1)} by weight (1 ÷ HHI)`, '', 'sm')}
        ${kpi('Effective number of bets', F.num(en.enb, 2), 'uncorrelated components carrying your risk', '', 'sm')}
        ${kpi('First component', F.pct(pc1, 0), 'of all fund variance moves as one', '', 'sm')}
        ${kpi('Real factors', signal, `eigenvalues above the random-matrix bound ${F.num(mp, 2)}`, '', 'sm')}
        ${kpi('Diversification ratio', F.num(dr, 2) + '×', 'average fund vol ÷ portfolio vol', '', 'sm')}
      </div>
      <div class="gap"></div>
      ${verdict(en.enb < 2 ? 'warn' : 'info', `Your ${N} funds behave like <b>${F.num(en.enb, 1)} independent bets</b>. ${F.pct(en.p[0], 0)} of portfolio risk comes from the first component, which loads on almost every fund: it is the global equity market. Only ${signal} of ${N} eigenvalues stand out from what pure noise would produce (Marchenko-Pastur), so beyond the first ${signal} component${signal === 1 ? '' : 's'} the correlation structure is mostly sampling error.`)}
      <div class="gap"></div>
      <div class="grid g2">
        ${card('Eigenvalue spectrum', chart('q-eig', 290), 'Correlation matrix. Bars above the dashed line carry real structure; below it they are indistinguishable from noise')}
        ${card(`Where the risk sits: ENB ${F.num(en.enb, 2)}`, chart('q-enb', 290), 'Share of portfolio variance per principal component (Ledoit-Wolf covariance)')}
      </div>
      <div class="gap"></div>
      <div class="grid g2">
        ${card('What the main components are', chart('q-pc', Math.max(320, N * 22 + 60)), 'Loadings of each fund on the first three components')}
        ${card('Clustered correlation', chart('q-clu', Math.max(320, N * 22 + 60)), 'Funds ordered by hierarchical clustering (as used by HRP); blocks on the diagonal are clusters')}
      </div>
      <div class="gap"></div>
      <div class="grid g2">
        ${card('Absorption ratio over time', chart('q-ar', 270), `Share of variance in the top ${k} component${k > 1 ? 's' : ''} (Kritzman et al.), rolling 52 weeks. Rising = funds move more as one, so diversification is fading`)}
        ${card('When markets fall', `<div class="tbl-wrap"><table><thead><tr><th class="l"></th><th>Worst 20% of weeks</th><th>Other weeks</th></tr></thead><tbody>
          <tr><td class="l">Average correlation between your funds</td><td class="${cDown > cUp + 0.05 ? 'neg' : ''}"><b>${F.num(cDown)}</b></td><td>${F.num(cUp)}</td></tr>
          <tr><td class="l">Beta to ${esc(benchName())} (down vs up weeks)</td><td class="${bDown > bUp + 0.05 ? 'neg' : ''}"><b>${F.num(bDown)}</b></td><td>${F.num(bUp)}</td></tr>
          <tr><td class="l">Monthly capture ratio (down vs up months)</td><td class="${dnCap > upCap ? 'neg' : 'pos'}"><b>${F.pct(dnCap, 0)}</b></td><td>${F.pct(upCap, 0)}</td></tr></tbody></table></div>
          ${chart('q-asym', 220)}
          <p class="note">Correlations usually rise in sell-offs, exactly when diversification is needed. Down capture above up capture means you lose more than the benchmark when it falls than you gain when it rises.</p>`)}
      </div>`;

    plot('q-eig', [{ type: 'bar', x: eR.values.map((_, i) => 'PC' + (i + 1)), y: eR.values, marker: { color: eR.values.map(v => (v > mp ? t.s[0] : rgba(t.mut, 0.5))), cornerradius: 4 }, hovertemplate: '%{x}: %{y:.2f}<extra></extra>' }],
      layout({ bargap: 0.3, yaxis: { type: 'log', title: { text: 'eigenvalue (log)' } }, shapes: [{ type: 'line', xref: 'paper', x0: 0, x1: 1, y0: mp, y1: mp, line: { color: t.gold, width: 2, dash: 'dash' } }],
        annotations: [{ xref: 'paper', x: 1, y: Math.log10(mp), text: 'noise bound', showarrow: false, xanchor: 'right', yanchor: 'bottom', font: { size: 11, color: t.ink2 } }] }));
    const top = en.p.map((p, i) => [i, p]).slice(0, Math.min(10, N));
    plot('q-enb', [{ type: 'bar', x: top.map(([i]) => 'PC' + (i + 1)), y: top.map(([, p]) => p), marker: { color: top.map(([i]) => (i === 0 ? t.s[0] : t.s[2])), cornerradius: 4 }, hovertemplate: '%{x}: %{y:.1%} of risk<extra></extra>' }],
      layout({ bargap: 0.3, yaxis: { tickformat: '.0%' } }));
    const byW = [...assets.keys()].sort((a, b) => w[a] - w[b]);
    plot('q-pc', [0, 1, 2].map(k2 => ({ type: 'bar', orientation: 'h', name: 'PC' + (k2 + 1), y: byW.map(i => assets[i].label), x: byW.map(i => pcs[k2][i]), marker: { color: [t.s[0], t.s[1], t.s[2]][k2], cornerradius: 3 }, hovertemplate: `%{y}: %{x:.2f}<extra>PC${k2 + 1}</extra>` })),
      layout({ barmode: 'group', bargap: 0.25, bargroupgap: 0.05, showlegend: true, yaxis: { showgrid: false }, xaxis: { zeroline: true, zerolinecolor: t.axis } }));
    const lbl = ord.map(i => assets[i].label.split(' ').slice(0, 3).join(' '));
    const z = ord.map(i => ord.map(j => R[i][j]));
    plot('q-clu', [{ type: 'heatmap', z, x: lbl, y: lbl, zmin: -1, zmax: 1, colorscale: divScale(t), xgap: 1.5, ygap: 1.5, hovertemplate: '%{y} vs %{x}: %{z:.2f}<extra></extra>', colorbar: { thickness: 10, outlinewidth: 0 } }],
      layout({ yaxis: { autorange: 'reversed', showgrid: false }, xaxis: { showgrid: false, tickangle: -40 } }));
    plot('q-ar', [
      { x: ar.x, y: ar.y, name: 'Absorption ratio', line: { color: t.s[0], width: 2 }, hovertemplate: '%{y:.0%}<extra>Absorption</extra>' },
      { x: ar.x, y: ar.c, name: 'Average correlation', line: { color: t.s[2], width: 1.6 }, hovertemplate: '%{y:.2f}<extra>Avg correlation</extra>' },
    ], layout({ hovermode: 'x unified', showlegend: true, yaxis: { tickformat: '.0%', range: [0, 1] } }));
    const xs = [Math.min(...bb), Math.max(...bb)];
    const fit = idx => { const b = betaOn(idx); const a = mean(idx.map(i => pr[i])) - b * mean(idx.map(i => bb[i])); return [a, b]; };
    const [a1, b1] = fit(neg), [a2, b2] = fit(posI);
    plot('q-asym', [
      { x: bb, y: pr, mode: 'markers', marker: { size: 6, color: rgba(t.s[0], 0.55), line: { color: t.card, width: 1 } }, hovertemplate: `${esc(benchName())} %{x:.1%} · you %{y:.1%}<extra></extra>`, name: 'Weeks' },
      { x: [xs[0], 0], y: [a1 + b1 * xs[0], a1], mode: 'lines', line: { color: t.divNeg, width: 2.5 }, name: `Down beta ${F.num(bDown)}`, hoverinfo: 'skip' },
      { x: [0, xs[1]], y: [a2, a2 + b2 * xs[1]], mode: 'lines', line: { color: t.pos, width: 2.5 }, name: `Up beta ${F.num(bUp)}`, hoverinfo: 'skip' },
    ], layout({ showlegend: true, xaxis: { tickformat: '.0%', zeroline: true, zerolinecolor: t.axis }, yaxis: { tickformat: '.0%', zeroline: true, zerolinecolor: t.axis } }));
    bindSegs(el, { qWin: v => { S.qWin = v; store.set('qWin', v); render(); } });
  }

  // ================================================================== VIEW: optimiser
  function qOptView(el) {
    const t = T(); const o = S_Q(); const res = qOptimise(o); const A = res.assets; const st = res.stats; const rf = D.meta.rf || 0;
    const pick = res.w[S.qPick] ? S.qPick : 'maxsharpe';
    const order = ['current', 'ew', 'minvar', 'maxsharpe', 'erc', 'hrp', 'maxdiv'];
    const nAssets = A.length;
    const uniOpts = [['own', `Your ${qAssets('own').length} funds`], ['idx', '+ index funds'], ['all', '+ factor, bond & gold']];
    const retOpts = [['ens', 'Ensemble'], ['factor', 'Factor premia'], ['val', 'Valuation'], ['capm', 'Equilibrium (CAPM)'], ['hist', 'Historical, shrunk']];
    const covOpts = [['lw', 'Ledoit-Wolf'], ['fm', 'Factor model'], ['sample', 'Sample']];
    const retNote = { factor: `Expected return = risk-free ${F.pct(rf, 1)} + market beta × ERP ${F.pct(o.erp, 1)} + half of each long-run Fama-French premium (${D.factors.premia ? `${D.factors.premia.start.slice(0, 4)}–${D.factors.premia.end.slice(0, 4)}` : ''}) × the fund’s loading. Halving is a standard haircut for premia that shrink after publication.`,
      capm: `Expected return = risk-free + beta to ${esc(coreName())} × ERP. This is the market’s own equilibrium view: under it, the best portfolio is the global index itself, so it shows how far your funds are from neutral.`,
      ens: 'Expected return = the average of three independent models: factor premia, valuation and CAPM equilibrium. Averaging models is the simplest robust choice: no single model’s error dominates, which usually holds up best out of sample.',
      val: `Expected return = the fund’s earnings yield (E/P of its stocks) + ${F.pct(D.quant?.inflation ?? 0.02, 0)} inflation − its costs; bond funds use their yield. Cheap markets get higher expected returns. Funds without valuation data fall back to factor premia.`,
      hist: 'Expected return = half the fund’s own 3-year average, half the average of all funds. Past returns are a weak guide; the shrinkage tames the worst of it.' }[o.ret];
    const rowsSel = order.map(k => {
      const s = st[k]; const sel = k === pick;
      return `<tr class="click ${sel ? 'sel' : ''}" data-pick="${k}"><td class="l"><span class="dot-k" style="background:${k === 'current' ? t.ink : k === pick ? t.gold : t.ink2}"></span><b>${qPortName(k)}</b></td><td>${F.pct(s.ret, 1)}</td><td>${F.pct(s.vol, 1)}</td><td><b>${F.num(s.sharpe)}</b></td><td>${F.num(s.enb, 1)}</td><td>${F.num(s.dr, 2)}</td><td>${s.n}</td><td>${F.pct(s.maxw, 0)}</td><td>${k === 'current' ? '–' : F.pct(s.turnover, 0)}</td><td class="neg">${s.worst ? F.pct(s.worst.r.total, 0) : '–'}</td><td id="oos-${k}" class="mut">…</td></tr>`;
    }).join('');
    // weights table: assets with weight in any portfolio, sorted by picked portfolio
    const used = A.map((a, i) => i).filter(i => order.some(k => res.w[k][i] > 0.004)).sort((i, j) => res.w[pick][j] - res.w[pick][i] || res.w.current[j] - res.w.current[i]);
    const wt = `<table class="wtbl"><thead><tr><th class="l">Fund</th>${order.map(k => `<th class="${k === pick ? 'hl' : ''}">${qPortName(k).replace('Hierarchical risk parity', 'HRP').replace('Equal weight (1/N)', '1/N').replace('Minimum variance', 'Min var').replace('Max diversification', 'Max div')}</th>`).join('')}</tr></thead><tbody>${used.map(i => `<tr><td class="l wrap-txt"><span class="dot-k" style="background:${groupColor(A[i].group, t)}"></span>${esc(A[i].label)}</td>${order.map(k => { const v = res.w[k][i]; return `<td class="${k === pick ? 'hl' : ''}">${v > 0.0005 ? `<span class="wcell"><i style="width:${Math.min(100, v / Math.max(o.cap, 0.2) * 100).toFixed(0)}%"></i>${F.pct(v, 1)}</span>` : '<span class="mut">·</span>'}</td>`; }).join('')}</tr>`).join('')}</tbody></table>`;
    const sp = st[pick], sc = st.current;
    const fkeys = ['Mkt-RF', 'SMB', 'HML', 'RMW', 'CMA', 'MOM']; const flab = k => (D.factors.labels[k] || k).split(' (')[0];

    el.innerHTML = `
      ${qIntro('Build a better portfolio, carefully', 'Seven ways to combine the same funds, from naïve to optimal. Every optimiser is long-only and fully invested. Risk comes from a shrunk covariance matrix, not raw history; expected returns come from a model, because optimising on past returns mostly fits noise. The out-of-sample column re-runs each method month by month on data it had at the time.')}
      <div class="controls"><span class="lbl">Funds</span>${seg('qUni', uniOpts, o.uni)}<span class="lbl">Max per fund</span>${seg('qCap', [[0.1, '10%'], [0.2, '20%'], [0.35, '35%'], [1, 'none']], o.cap)}</div>
      <div class="controls"><span class="lbl">Returns</span>${seg('qRet', retOpts, o.ret)}<span class="lbl">Risk</span>${seg('qCov', covOpts, o.cov)}<span class="lbl">Window</span>${seg('qWin', [['1Y', '1Y'], ['2Y', '2Y'], ['3Y', '3Y']], o.win)}
        <label class="erp">ERP <input type="range" id="q-erp" min="2" max="7" step="0.1" value="${(o.erp * 100).toFixed(1)}"><output id="q-erp-o">${F.pct(o.erp, 1)}</output></label></div>
      <p class="note" style="margin:-6px 0 14px">${retNote} ERP default ${F.pct(D.quant?.erp ?? 0.043, 1)}: Damodaran’s implied equity risk premium.</p>
      <div class="grid g-main">
        ${card('Efficient frontier', chart('q-front', 430), `Expected return vs volatility · ${nAssets} funds · ${res.weeks} weeks · click a portfolio to inspect it`)}
        <div class="stack">
          ${card(`${qPortName(pick)}`, `<p class="note" style="margin:0 0 10px">${(PORTS[pick] || [])[1] || ''}</p>
            <div class="kv"><div>Expected return</div><div>${F.pct(sp.ret, 1)} <span class="mut">vs ${F.pct(sc.ret, 1)} now</span></div><div>Volatility</div><div>${F.pct(sp.vol, 1)} <span class="mut">vs ${F.pct(sc.vol, 1)}</span></div><div>Sharpe (ex ante)</div><div>${F.num(sp.sharpe)} <span class="mut">vs ${F.num(sc.sharpe)}</span></div><div>Effective bets</div><div>${F.num(sp.enb, 1)} <span class="mut">vs ${F.num(sc.enb, 1)}</span></div><div>Worst crisis replay</div><div>${sp.worst ? `${F.pct(sp.worst.r.total, 0)} <span class="mut">${esc(sp.worst.ep.name)}</span>` : '–'}</div><div>One-way turnover</div><div>${F.pct(sp.turnover, 0)} of invested (${F.money(sp.turnover * D.account.invested)})</div></div>
            ${chart('q-fl', 190)}
            <div class="btn-row"><button class="btn primary" id="q-to-lab">Open in portfolio lab</button><button class="btn" id="q-to-mc">Project it</button><button class="btn" id="q-to-crisis">Replay crises</button></div>`, 'Selected portfolio vs current')}
        </div>
      </div>
      <div class="gap"></div>
      ${card('All portfolios', `<div class="tbl-wrap"><table class="qport"><thead><tr><th class="l">Portfolio</th><th>Exp. return</th><th>Volatility</th><th>Sharpe</th><th title="Effective number of bets">ENB</th><th title="Diversification ratio">Div. ratio</th><th>Funds</th><th>Largest</th><th>Turnover</th><th>Worst crisis</th><th title="Walk-forward Sharpe, re-optimised every 4 weeks">OOS Sharpe</th></tr></thead><tbody>${rowsSel}</tbody></table></div>
        <p class="note">Ex-ante numbers use the chosen return and risk models. Worst crisis = most negative factor-model replay of the 11 historical episodes. Risk parity, HRP and max diversification don’t optimise against a cap; weights above it are scaled back and redistributed.</p>`)}
      <div class="gap"></div>
      <div class="grid g-main">
        ${card('Weights', `<div class="tbl-wrap">${wt}</div>`, 'Colour dot = fund group')}
        ${card('Out-of-sample test', `${chart('q-oos', 300)}<div id="q-oos-t" class="tbl-wrap" data-k="${esc(JSON.stringify(o))}"><p class="mut">Running walk-forward test…</p></div>`, 'Re-optimised every 4 weeks on the previous 52 weeks, then held. Growth of 100')}
      </div>`;

    // frontier chart
    const fr = res.frontier; const ms = st.maxsharpe;
    const tr = [
      { x: fr.map(p => p.vol), y: fr.map(p => p.ret), mode: 'lines', name: 'Efficient frontier', line: { color: t.s[0], width: 3, shape: 'spline' }, hovertemplate: 'vol %{x:.1%}, return %{y:.1%}<extra>Frontier</extra>' },
      { x: [0, ms.vol * 1.35], y: [rf, rf + ms.sharpe * ms.vol * 1.35], mode: 'lines', name: 'Capital market line', line: { color: t.mut, width: 1, dash: 'dot' }, hoverinfo: 'skip' },
    ];
    QGROUPS.forEach(g => {
      const pts = res.assetPts.filter(a => a.group === g); if (!pts.length) return;
      tr.push({ x: pts.map(a => a.vol), y: pts.map(a => a.ret), mode: 'markers', name: g === 'Yours' ? 'Your funds' : g, text: pts.map(a => a.label), marker: { size: 9, color: groupColor(g, t), opacity: 0.85, line: { color: t.card, width: 1.5 } }, hovertemplate: '<b>%{text}</b><br>vol %{x:.1%}, exp. return %{y:.1%}<extra></extra>' });
    });
    const keys = order;
    tr.push({ x: keys.map(k => st[k].vol), y: keys.map(k => st[k].ret), mode: 'markers+text', name: 'Portfolios', text: keys.map(k => (k === pick || k === 'current' ? qPortName(k) : '')), hovertext: keys.map(k => qPortName(k)), textposition: keys.map(k => (k === 'current' ? 'bottom center' : 'top left')), textfont: { size: 11, color: t.ink2 }, customdata: keys,
      marker: { size: keys.map(k => (k === pick ? 17 : 12)), symbol: keys.map(k => (k === 'current' ? 'diamond' : 'circle')), color: keys.map(k => (k === pick ? t.gold : k === 'current' ? t.ink : t.card)), line: { color: keys.map(k => (k === pick ? t.card : t.ink)), width: 2 } },
      hovertemplate: '<b>%{hovertext}</b><br>vol %{x:.1%}, exp. return %{y:.1%}<extra>click to inspect</extra>' });
    plot('q-front', tr, layout({ showlegend: true, xaxis: { tickformat: '.0%', title: { text: 'volatility (annualised)' }, rangemode: 'tozero' }, yaxis: { tickformat: '.1%', title: { text: 'expected return' } } }));
    const fe = document.getElementById('q-front');
    if (fe && fe.on) fe.on('plotly_click', ev => { const p = ev.points && ev.points[0]; if (p && p.customdata && PORTS[p.customdata]) { S.qPick = p.customdata; store.set('qPick', S.qPick); render(); } });
    plot('q-fl', [
      { type: 'bar', x: fkeys.map(flab), y: fkeys.map(k => sc.loadings[k]), name: 'Current', marker: { color: rgba(t.mut, 0.6), cornerradius: 3 }, hovertemplate: '%{x}: %{y:.2f}<extra>Current</extra>' },
      { type: 'bar', x: fkeys.map(flab), y: fkeys.map(k => sp.loadings[k]), name: qPortName(pick), marker: { color: t.gold, cornerradius: 3 }, hovertemplate: '%{x}: %{y:.2f}<extra>' + esc(qPortName(pick)) + '</extra>' },
    ], layout({ barmode: 'group', bargap: 0.3, showlegend: true, margin: { l: 8, r: 8, t: 4, b: 4 }, yaxis: { zeroline: true, zerolinecolor: t.axis }, xaxis: { tickfont: { size: 10 } } }));

    // walk-forward test runs in the background after first paint
    const wfKey = JSON.stringify(o);
    qWalk(o, f => { const b = document.getElementById('q-oos-t'); if (b && b.dataset.k === wfKey) b.innerHTML = `<p class="mut">Running walk-forward test… ${Math.round(f * 100)}%</p><div class="prog"><i style="width:${(f * 100).toFixed(0)}%"></i></div>`; }).then(wf => {
      const box = document.getElementById('q-oos-t'); if (!box || box.dataset.k !== wfKey) return;
      if (!wf) { box.innerHTML = '<p class="mut">Not enough history for a walk-forward test.</p>'; return; }
      order.forEach(k => { const c = document.getElementById('oos-' + k); if (c) { c.textContent = F.num(wf.stats[k].sharpe); c.className = wf.stats[k].sharpe >= wf.stats.current.sharpe ? 'pos' : ''; } });
      const g2 = r => { let v = 100; return r.map(x => (v *= 1 + x)); };
      const lines = [...order, 'bench'];
      plot('q-oos', lines.map(k => ({ x: wf.dates, y: g2(wf.ret[k]), name: k === 'bench' ? benchName() : qPortName(k).replace('Hierarchical risk parity', 'HRP'),
        line: { color: k === pick ? t.gold : k === 'current' ? t.ink : k === 'bench' ? t.mut : t.s[order.indexOf(k) % 8], width: k === pick ? 3 : k === 'current' ? 2.2 : 1.3, dash: k === 'bench' ? 'dot' : 'solid' }, hovertemplate: '%{y:.1f}<extra>' + esc(k === 'bench' ? benchName() : qPortName(k)) + '</extra>' })),
      layout({ hovermode: 'x unified', showlegend: true }));
      box.innerHTML = `<table><thead><tr><th class="l">${F.num(wf.years, 1)} years out of sample</th><th>Return p.a.</th><th>Vol</th><th>Sharpe</th><th>Max DD</th><th>Turnover p.a.</th></tr></thead><tbody>${lines.map(k => { const s = wf.stats[k]; return `<tr class="${k === pick ? 'sel' : ''}"><td class="l">${k === 'bench' ? esc(benchName()) : qPortName(k)}</td><td class="${tone(s.ann)}">${F.pct(s.ann, 1)}</td><td>${F.pct(s.vol, 1)}</td><td><b>${F.num(s.sharpe)}</b></td><td class="neg">${F.pct(s.mdd, 0)}</td><td>${k === 'current' || k === 'bench' ? '–' : F.pct(s.turnover, 0)}</td></tr>`; }).join('')}</tbody></table><p class="note">Gross of costs. “Current” holds today’s weights throughout (not what you actually held). ${o.ret === 'factor' ? 'Factor loadings are estimated on the full 3 years, a mild look-ahead for the Max Sharpe line; risk-based methods use only past data.' : ''} Two years is short: treat differences under ~0.3 in Sharpe as noise.</p>`;
    });

    // wiring
    const erp = $('#q-erp', el), erpO = $('#q-erp-o', el);
    erp.addEventListener('input', () => { erpO.textContent = F.pct(+erp.value / 100, 1); });
    erp.addEventListener('change', () => { S.qErp = +erp.value / 100; store.set('qErp', S.qErp); render(); });
    $$('tr[data-pick]', el).forEach(tr2 => tr2.addEventListener('click', () => { S.qPick = tr2.dataset.pick; store.set('qPick', S.qPick); render(); }));
    $('#q-to-lab', el).addEventListener('click', () => {
      const w = {}; A.forEach((a, i) => { if (res.w[pick][i] > 1e-4) w[a.key] = res.w[pick][i]; });
      S.lab = { preset: 'custom', w }; S.labMore = A.some((a, i) => a.key.startsWith('C:') && res.w[pick][i] > 1e-4) || S.labMore;
      location.hash = 'ideas'; setTimeout(() => { const l = document.getElementById('lab'); if (l) l.scrollIntoView({ behavior: REDUCED ? 'auto' : 'smooth' }); }, 80);
      toast(`${qPortName(pick)} loaded into the portfolio lab`);
    });
    $('#q-to-mc', el).addEventListener('click', () => { S.mcPort = 'opt'; S.qView = 'mc'; store.set('qView', 'mc'); render(); window.scrollTo({ top: 0 }); });
    $('#q-to-crisis', el).addEventListener('click', () => { S.qView = 'crisis'; store.set('qView', 'crisis'); render(); window.scrollTo({ top: 0 }); });
    const save = (k, sk) => v => { S[k] = v; store.set(sk, v); render(); };
    bindSegs(el, { qUni: save('qUni', 'qUni'), qCap: save('qCap', 'qCap'), qRet: save('qRet', 'qRet'), qCov: save('qCov', 'qCov'), qWin: save('qWin', 'qWin') });
  }

  // ================================================================== VIEW: Monte Carlo projection
  // Savings, spending and the cash buffer, shared by Next trades, Projection and Ideas.
  // Averages over the last 12 complete months (the current month and the account's first month are left out).
  function cashPlan() {
    const sv = D.savings; const a = D.account; const months = S.bufMonths;
    let spend = NaN, card = NaN, bank = NaN, saving = NaN, n = 0;
    if (sv) {
      const cur = String(D.meta.generated || '').slice(0, 7);
      const idx = sv.months.map((m, i) => i).filter(i => i > 0 && sv.months[i] < cur).slice(-12); n = idx.length;
      if (n) { card = mean(idx.map(i => sv.spending[i] || 0)); bank = mean(idx.map(i => -(sv.to_bank[i] || 0))); spend = card + bank; saving = mean(idx.map(i => sv.net_saving[i] || 0)); }
    }
    if (!ok(saving)) { const m = (D.activity.monthly || []).slice(1).slice(-12); saving = m.length ? mean(m.map(x => x.net_flow || 0)) : 500; }
    const buffer = ok(spend) ? months * spend : 0; const spare = a.cash - buffer;
    const monthly = Math.max(0, Math.round(saving / 50) * 50);
    return { months, spend, card, bank, saving, monthly, buffer, spare, investable: Math.max(0, spare), monthsToFill: spare < 0 && saving > 0 ? -spare / saving : 0, n, growth: S.savGrowth };
  }
  function defaultMonthly() { return cashPlan().monthly; }
  function monteCarlo(p) {
    const key = 'mc|' + JSON.stringify(p);
    return memo(key, () => {
      const hist = p.r; const n = hist.length; const hm = mean(hist); const adj = p.mu / 52 - hm;
      const rfW = (D.meta.rf || 0) / 52; const Y = p.years; const paths = 2000; const rnd = rng32(20240611);
      const yearly = Array.from({ length: Y + 1 }, () => new Float64Array(paths)); let dd = 0, under = 0;
      // contributions (nominal): month m saves monthly + growth × m; paid in weekly
      const cwk = Array.from({ length: Y * 52 + 1 }, (_, wk) => Math.max(0, p.monthly + p.growth * Math.floor((wk - 1) * 12 / 52)) * 12 / 52);
      const defl = y => (p.real ? (1 + p.infl) ** y : 1);
      const deposits = [p.start + p.cash]; { let nom = p.start + p.cash, real = nom; for (let wk = 1; wk <= Y * 52; wk++) { nom += cwk[wk]; real += cwk[wk] / defl(wk / 52); if (wk % 52 === 0) deposits.push(p.real ? real : nom); } }
      const investCash = p.cashMode === 'invest' ? Math.max(0, p.cash - p.buffer) : 0; // only cash above the buffer is invested
      for (let k = 0; k < paths; k++) {
        let W = p.start + investCash, Cc = p.cash - investCash, I = 1, peak = 1, hit = false;
        let idx = Math.floor(rnd() * n); yearly[0][k] = W + Cc;
        for (let wk = 1; wk <= Y * 52; wk++) {
          idx = rnd() < 1 / 8 ? Math.floor(rnd() * n) : (idx + 1) % n; // stationary bootstrap, mean block 8 weeks
          const r = hist[idx] + adj; W = W * (1 + r) + cwk[wk]; Cc *= 1 + rfW; I *= 1 + r; if (I > peak) peak = I; if (I / peak < 0.75) hit = true;
          if (wk % 52 === 0) yearly[wk / 52][k] = (W + Cc) / defl(wk / 52);
        }
        if (hit) dd++; if ((W + Cc) / defl(Y) < deposits[Y]) under++;
      }
      const qs = [0.05, 0.1, 0.25, 0.5, 0.75, 0.9, 0.95];
      const band = yearly.map(a => { const s = Float64Array.from(a).sort(); return qs.map(q => pctile(s, q)); });
      const goal = yearly.map(a => { let c = 0; for (const v of a) if (v >= p.goal) c++; return c / paths; });
      const fin = Float64Array.from(yearly[Y]).sort();
      return { band, goal, deposits, fin, dd: dd / paths, under: under / paths, paths };
    });
  }
  function qMcView(el) {
    const t = T(); const a = D.account; const ch = portfolioChoices(); const sel = ch.find(c => c[0] === S.mcPort) || ch[0];
    const cp = cashPlan(); const monthly = S.mcMonthly ?? cp.monthly; const goal = S.mcGoal ?? (Math.round(a.total_value * 10 / 50000) * 50000 || 500000);
    const r = weeklyOf(sel[2]); const mu = expReturnByKey(sel[2]); const vol = std(r) * Math.sqrt(52);
    const p = { r, mu, years: S.mcYears, monthly, growth: S.savGrowth, start: a.invested, cash: a.cash, buffer: cp.buffer, cashMode: S.mcCash, real: S.mcReal, infl: 0.02, goal };
    const lastMonthly = monthly + S.savGrowth * (S.mcYears * 12 - 1);
    const mc = monteCarlo(p); const Y = S.mcYears; const b = mc.band[Y];
    const fmtM = x => F.money(x);
    const pGoal = mc.goal[Y]; const yearHit = mc.goal.findIndex(x => x >= 0.5);
    const now = new Date(D.meta.price_date + 'T00:00:00Z').getUTCFullYear();
    el.innerHTML = `
      ${qIntro('Where this could take you', `2,000 simulated futures. Each one strings together random 8-week blocks of the portfolio’s real weekly returns, so crashes, rebounds and fat tails come from history, re-centred on the expected return of the optimiser’s return model (${{ ens: 'ensemble of three models', factor: 'factor premia', val: 'valuation', capm: 'equilibrium', hist: 'historical, shrunk' }[S.qRet]}). You save ${F.money(monthly)} a month now, rising ${F.money(S.savGrowth)} each month (${F.money(lastMonthly)} a month by ${new Date().getFullYear() + S.mcYears}); a ${S.bufMonths}-month cash buffer (${F.money(cp.buffer)}) always stays in cash.`)}
      <div class="controls"><span class="lbl">Portfolio</span>${seg('mcPort', ch.map(c => [c[0], c[1]]), sel[0])}</div>
      <div class="controls"><span class="lbl">Horizon</span>${seg('mcYears', [[5, '5y'], [10, '10y'], [20, '20y'], [30, '30y']], Y)}
        <span class="lbl">Cash</span>${seg('mcCash', [['keep', 'Keep all cash'], ['invest', `Invest cash above buffer (${F.money(cp.investable)})`]], S.mcCash)}
        <span class="lbl">Show</span>${seg('mcReal', [[1, 'Today’s money'], [0, 'Nominal']], S.mcReal ? 1 : 0)}
        <label class="numin">Saving / month <input type="number" id="mc-m" min="0" step="50" value="${monthly}"></label>
        <label class="numin">rising € / month <input type="number" id="mc-gr" step="5" value="${S.savGrowth}" style="width:72px"></label>
        <label class="numin">Buffer (months) <input type="number" id="mc-buf" min="0" max="36" step="1" value="${S.bufMonths}" style="width:64px"></label>
        <label class="numin">Goal <input type="number" id="mc-g" min="0" step="5000" value="${goal}"></label></div>
      <div class="kpis">
        ${kpi(`Median in ${now + Y}`, fmtM(b[3]), `${F.num(b[3] / mc.deposits[Y], 1)}× the ${fmtM(mc.deposits[Y])} you put in${S.mcReal ? ' (today’s money)' : ''}`, '', 'sm')}
        ${kpi('Bad case (1 in 10)', fmtM(b[1]), `good case (1 in 10) ${fmtM(b[5])}`, '', 'sm')}
        ${kpi(`Chance of ${fmtM(goal)}`, F.pct(pGoal, 0), yearHit >= 0 ? `50/50 by ${now + yearHit}` : 'not a coin flip within the horizon', pGoal >= 0.5 ? 'pos' : '', 'sm')}
        ${kpi('Below money put in', F.pct(mc.under, 0), `${fmtM(p.start + p.cash)} now + ${fmtM(monthly)}/month, +${fmtM(S.savGrowth)} each month`, '', 'sm')}
        ${kpi('A 25% fall on the way', F.pct(mc.dd, 0), `assumed ${F.pct(mu, 1)} a year, ${F.pct(vol, 0)} volatility`, '', 'sm')}
      </div>
      <div class="gap"></div>
      <div class="grid g-main">
        ${card('Range of outcomes', chart('q-fan', 380), `Bands: 5–95%, 10–90%, 25–75% of paths${S.mcReal ? ', in today’s money (2% inflation)' : ''}`)}
        <div class="stack">
          ${card(`Chance of reaching ${fmtM(goal)}`, chart('q-goal', 170))}
          ${card(`Spread in ${now + Y}`, chart('q-hist', 170))}
        </div>
      </div>
      <p class="note">Expected return comes from the optimiser’s return model, not the portfolio’s own past: re-centring keeps the shape of history (volatility, crashes, autocorrelation within 8-week blocks) without assuming the last 3 years repeat. ${S.mcReal ? 'In today’s money, every contribution is deflated at 2% inflation from the month it is paid. ' : ''}Savings growth and the buffer are shared with Next trades. Taxes and fund costs are not deducted. ${S.mcCash === 'keep' ? `Cash of ${fmtM(a.cash)} earns ${F.pct(D.meta.rf, 1)}.` : ''}</p>`;
    const yrs = Array.from({ length: Y + 1 }, (_, y) => now + y); const bd = mc.band;
    const bandTr = (lo, hi, alpha, name) => [
      { x: yrs, y: bd.map(q => q[hi]), mode: 'lines', line: { width: 0 }, hoverinfo: 'skip', showlegend: false },
      { x: yrs, y: bd.map(q => q[lo]), mode: 'lines', line: { width: 0 }, fill: 'tonexty', fillcolor: rgba(t.brand, alpha), name, hoverinfo: 'skip' }];
    plot('q-fan', [
      ...bandTr(0, 6, 0.12, '5–95%'), ...bandTr(1, 5, 0.18, '10–90%'), ...bandTr(2, 4, 0.26, '25–75%'),
      { x: yrs, y: bd.map(q => q[3]), name: 'Median', line: { color: t.brand, width: 3 }, hovertemplate: '%{y:€,.0f}<extra>Median</extra>' },
      { x: yrs, y: mc.deposits, name: 'Money put in', line: { color: t.ink2, width: 1.5, dash: 'dot' }, hovertemplate: '%{y:€,.0f}<extra>Put in</extra>' },
      { x: yrs, y: bd.map(q => q[1]), name: '1 in 10 bad', line: { color: t.divNeg, width: 1.2, dash: 'dash' }, hovertemplate: '%{y:€,.0f}<extra>Bad case</extra>' },
    ], layout({ hovermode: 'x unified', showlegend: true, yaxis: { tickprefix: '€', tickformat: ',.0s' },
      shapes: [{ type: 'line', xref: 'paper', x0: 0, x1: 1, y0: goal, y1: goal, line: { color: t.gold, width: 2, dash: 'dash' } }],
      annotations: [{ xref: 'paper', x: 0.01, y: goal, text: 'goal', showarrow: false, yanchor: 'bottom', xanchor: 'left', font: { color: t.ink2, size: 11 } }] }));
    plot('q-goal', [{ x: yrs, y: mc.goal, mode: 'lines', line: { color: t.gold, width: 2.5 }, fill: 'tozeroy', fillcolor: rgba(t.gold, 0.15), hovertemplate: '%{x}: %{y:.0%}<extra></extra>' }],
      layout({ yaxis: { tickformat: '.0%', range: [0, 1] }, margin: { l: 8, r: 8, t: 4, b: 4 } }));
    const fin = Array.from(mc.fin); const cut = pctile(mc.fin, 0.98);
    plot('q-hist', [{ type: 'histogram', x: fin.filter(v => v <= cut), nbinsx: 40, marker: { color: rgba(t.s[0], 0.75), line: { color: t.card, width: 1 } }, hovertemplate: '%{x:€,.0f}: %{y} paths<extra></extra>' }],
      layout({ bargap: 0.02, xaxis: { tickprefix: '€', tickformat: ',.0s' }, margin: { l: 8, r: 8, t: 4, b: 4 },
        shapes: [{ type: 'line', x0: goal, x1: goal, yref: 'paper', y0: 0, y1: 1, line: { color: t.gold, width: 2, dash: 'dash' } }] }));
    const num = (id, k) => { const i = $(id, el); i.addEventListener('change', () => { const v = Math.max(0, +i.value || 0); S[k] = v; store.set(k, v); render(); }); };
    num('#mc-m', 'mcMonthly'); num('#mc-g', 'mcGoal');
    const gr = $('#mc-gr', el); gr.addEventListener('change', () => { S.savGrowth = +gr.value || 0; store.set('savGrowth', S.savGrowth); render(); });
    const bf = $('#mc-buf', el); bf.addEventListener('change', () => { S.bufMonths = clamp(Math.round(+bf.value || 0), 0, 36); store.set('bufMonths', S.bufMonths); render(); });
    bindSegs(el, { mcPort: v => { S.mcPort = v; render(); }, mcYears: v => { S.mcYears = v; store.set('mcYears', v); render(); }, mcCash: v => { S.mcCash = v; store.set('mcCash', v); render(); }, mcReal: v => { S.mcReal = !!v; store.set('mcReal', S.mcReal); render(); } });
  }

  // ================================================================== VIEW: skill or luck
  function psr(r, srStar) { // Bailey & López de Prado (2012) probabilistic Sharpe ratio, per-period Sharpe
    const mo = moments(r); const sr = mo.m / mo.sd; const n = r.length;
    const den = Math.sqrt(Math.max(1e-9, 1 - mo.skew * sr + (mo.kurt - 1) / 4 * sr * sr));
    const z = (sr - srStar) * Math.sqrt(n - 1) / den;
    const minTRL = sr > srStar ? 1 + (1 - mo.skew * sr + (mo.kurt - 1) / 4 * sr * sr) * (1.6449 / (sr - srStar)) ** 2 : Infinity;
    return { psr: normCdf(z), sr, minTRL, n };
  }
  function qSkillView(el) {
    const t = T(); const hasAcct = !!D.series.account; if (!hasAcct) S.qSkill = 'holdings';
    const sl = slice(S.qSkill, 'MAX'); const r = sl.r, b = sl.b; const n = r.length; const bn = benchName();
    const rf = D.meta.rf || 0; const rfd = (1 + rf) ** (1 / TD) - 1;
    const ex = r.map(x => x - rfd), exb = b.map(x => x - rfd); const act = r.map((x, i) => x - b[i]);
    const pb = psr(exb, 0); const p0 = psr(ex, 0); const pB = psr(ex, pb.sr); const pA = psr(act, 0);
    const srA = p0.sr * Math.sqrt(TD), srB = pb.sr * Math.sqrt(TD);
    // stationary bootstrap of daily active returns (mean block 10 days)
    const boot = memo(`boot|${S.qSkill}|${bn}|${n}`, () => {
      const rnd = rng32(7); const B = 2000; const out = new Float64Array(B);
      for (let k = 0; k < B; k++) { let idx = Math.floor(rnd() * n), s = 0; for (let i = 0; i < n; i++) { idx = rnd() < 0.1 ? Math.floor(rnd() * n) : (idx + 1) % n; s += act[idx]; } out[k] = s / n * TD; }
      return out.sort();
    });
    const actAnn = mean(act) * TD; const lo = pctile(boot, 0.05), hi = pctile(boot, 0.95); const pPos = boot.filter(x => x > 0).length / boot.length;
    // PSR over time
    const prog = { x: [], a: [], b: [] };
    for (let e = 126; e <= n; e += 5) { prog.x.push(sl.dates[e - 1]); prog.a.push(psr(ex.slice(0, e), 0).psr); prog.b.push(psr(ex.slice(0, e), psr(exb.slice(0, e), 0).sr).psr); }
    const mp = monthly(sl.dates, r), mb = monthly(sl.dates, b); const ms = [...mp.keys()].map(k => [mp.get(k), mb.get(k)]);
    const bat = ms.filter(x => x[0] > x[1]).length / ms.length;
    const upm = ms.filter(x => x[1] > 0), dnm = ms.filter(x => x[1] < 0);
    const upCap = mean(upm.map(x => x[0])) / mean(upm.map(x => x[1])), dnCap = mean(dnm.map(x => x[0])) / mean(dnm.map(x => x[1]));
    const ff = D.factors.models['FF5 + Momentum'];
    const years = n / TD; const trl = pB.minTRL / TD;
    const lvl = pB.psr > 0.95 ? 'good' : pB.psr < 0.5 ? 'warn' : 'info';
    const what = S.qSkill === 'account' ? 'your actual account (time-weighted, including cash)' : 'today’s holdings replayed over 3 years';
    el.innerHTML = `
      ${qIntro('Skill or luck?', 'A good stretch proves little: with volatile funds, even a big lead over the benchmark can be chance. These tests ask how confident you can be, allowing for fat tails and skew, and how long you would need to keep it up.')}
      <div class="controls">${hasAcct ? seg('qSkill', [['account', 'Actual account'], ['holdings', 'Current holdings']], S.qSkill) : ''}<span class="card-s">${F.date(sl.dates[0])} – ${F.date(sl.dates[n - 1])} · ${n} days · against ${esc(bn)}</span></div>
      <div class="kpis">
        ${kpi('Sharpe ratio', F.num(srA), `${esc(bn)} ${F.num(srB)}`, '', 'sm')}
        ${kpi('Sharpe above zero', F.pct(p0.psr, 0), 'probabilistic Sharpe ratio', p0.psr > 0.95 ? 'pos' : '', 'sm')}
        ${kpi(`Sharpe above ${esc(bn)}`, F.pct(pB.psr, 0), 'probability your true Sharpe is higher', pB.psr > 0.95 ? 'pos' : pB.psr < 0.5 ? 'neg' : '', 'sm')}
        ${kpi('Active return p.a.', F.pct(actAnn, 1, true), `90% interval ${F.pct(lo, 1, true)} to ${F.pct(hi, 1, true)}`, tone(actAnn), 'sm')}
        ${kpi('Track record needed', isFinite(trl) ? (trl > 50 ? '50+ years' : F.num(trl, 1) + ' years') : 'n/a', isFinite(trl) ? `to be 95% sure you beat ${esc(bn)}; you have ${F.num(years, 1)}` : 'you are behind the benchmark', '', 'sm')}
      </div>
      <div class="gap"></div>
      ${verdict(lvl, `For ${what}, there is a <b>${F.pct(pB.psr, 0)}</b> probability that the true Sharpe ratio beats ${esc(bn)}’s, and a ${F.pct(pPos, 0)} chance (bootstrap) that the average active return is positive. ${pB.psr > 0.95 ? 'That clears the usual 95% bar.' : `That is below the usual 95% bar${isFinite(trl) ? `; at this pace you’d need about ${trl > 50 ? 'more than 50' : F.num(trl, 0)} years of data to get there` : ''}.`} ${S.qSkill === 'account' && D.account.cash > 0.1 * D.account.total_value ? `Part of the gap is cash: ${F.pct(D.account.cash / D.account.total_value, 0)} of the account earns interest instead of equity returns. ` : ''}${ff ? `For the funds themselves, the Fama-French regression finds alpha of ${F.pct(ff.alpha_ann, 1, true)} a year with t-stat ${F.num(ff.alpha_t, 1)}${Math.abs(ff.alpha_t) < 2 ? ': not distinguishable from zero either' : ''}.` : ''}`)}
      <div class="gap"></div>
      <div class="grid g2">
        ${card('Bootstrap: annual active return', chart('q-boot', 280), '2,000 resamples of daily active returns in random 10-day blocks; the spread is what chance alone could produce')}
        ${card('Confidence building over time', chart('q-psr', 280), 'Probabilistic Sharpe ratio on an expanding window. Lines need to stay above 95% to mean something')}
      </div>
      <div class="gap"></div>
      ${card('Up and down markets', `<div class="tbl-wrap"><table><thead><tr><th class="l">Monthly</th><th>Value</th><th class="l">Meaning</th></tr></thead><tbody>
        <tr><td class="l">Up-market capture</td><td><b>${F.pct(upCap, 0)}</b></td><td class="l mut wrap-txt">How much of ${esc(bn)}’s gains you get in its up months (${upm.length})</td></tr>
        <tr><td class="l">Down-market capture</td><td class="${dnCap > 1 ? 'neg' : 'pos'}"><b>${F.pct(dnCap, 0)}</b></td><td class="l mut wrap-txt">How much of its losses you take in its down months (${dnm.length}); under 100% is good</td></tr>
        <tr><td class="l">Batting average</td><td><b>${F.pct(bat, 0)}</b></td><td class="l mut wrap-txt">Share of months you beat the benchmark</td></tr>
        <tr><td class="l">Sharpe of active returns</td><td>${F.num(pA.sr * Math.sqrt(TD))}</td><td class="l mut wrap-txt">Information ratio; ${F.pct(pA.psr, 0)} probability it is above zero</td></tr></tbody></table></div>
        <p class="note">Probabilistic Sharpe ratio and minimum track record length: Bailey & López de Prado (2012), using the skewness and kurtosis of daily excess returns. Bootstrap: stationary block bootstrap (Politis & Romano).</p>`)}`;
    const bArr = Array.from(boot);
    const bmin = bArr[0], bmax = bArr[bArr.length - 1]; const bsz = (bmax - bmin) / 50 || 0.001; const xb = { start: Math.floor(bmin / bsz) * bsz, end: bmax + bsz, size: bsz };
    plot('q-boot', [
      { type: 'histogram', x: bArr.filter(x => x <= 0), xbins: xb, name: 'Below zero', marker: { color: rgba(t.divNeg, 0.75), line: { color: t.card, width: 1 } }, hovertemplate: '%{x:.1%}: %{y}<extra></extra>' },
      { type: 'histogram', x: bArr.filter(x => x > 0), xbins: xb, name: 'Above zero', marker: { color: rgba(t.pos, 0.75), line: { color: t.card, width: 1 } }, hovertemplate: '%{x:.1%}: %{y}<extra></extra>' }],
      layout({ barmode: 'overlay', bargap: 0.02, margin: { l: 8, r: 12, t: 22, b: 8 }, xaxis: { tickformat: '.0%' }, shapes: [
        { type: 'line', x0: 0, x1: 0, yref: 'paper', y0: 0, y1: 1, line: { color: t.ink2, width: 1.5 } },
        { type: 'line', x0: actAnn, x1: actAnn, yref: 'paper', y0: 0, y1: 1, line: { color: t.gold, width: 2.5, dash: 'dot' } }],
      annotations: [{ x: actAnn, yref: 'paper', y: 1, text: 'observed', showarrow: false, yanchor: 'bottom', font: { size: 11, color: t.ink2 } }] }));
    plot('q-psr', [
      { x: prog.x, y: prog.a, name: 'Sharpe > 0', line: { color: t.s[0], width: 2 }, hovertemplate: '%{y:.0%}<extra>Sharpe > 0</extra>' },
      { x: prog.x, y: prog.b, name: `Sharpe > ${bn}`, line: { color: t.gold, width: 2.5 }, hovertemplate: '%{y:.0%}<extra>beats benchmark</extra>' },
    ], layout({ hovermode: 'x unified', showlegend: true, yaxis: { tickformat: '.0%', range: [0, 1] },
      shapes: [{ type: 'line', xref: 'paper', x0: 0, x1: 1, y0: 0.95, y1: 0.95, line: { color: t.axis, width: 1, dash: 'dash' } }] }));
    bindSegs(el, { qSkill: v => { S.qSkill = v; store.set('qSkill', v); render(); } });
  }

  // ================================================================== VIEW: crisis replay
  function qCrisisView(el) {
    const t = T(); const eps = D.factors.episodes || [];
    if (!eps.length) { el.innerHTML = card('Crisis replay', '<p class="mut">Factor history unavailable.</p>'); return; }
    const ch = portfolioChoices(); const L = ch.map(c => [c[0], c[1], loadingsByKey(c[2])]);
    const sel = eps.find(e => e.key === S.qEp) || eps.find(e => e.key === 'gfc') || eps[0];
    const inv = D.account.invested; const fkeys = ['Mkt-RF', 'SMB', 'HML', 'RMW', 'CMA', 'MOM']; const flab = k => (D.factors.labels[k] || k).split(' (')[0];
    const col = k => ({ current: t.ink, lab: t.s[2], opt: t.gold, world: t.s[1] }[k] || t.mut);
    const rows = eps.map(ep => {
      const rs = L.map(([k, , l]) => replay(ep, l));
      return `<tr class="click ${ep.key === sel.key ? 'sel' : ''}" data-ep="${ep.key}"><td class="l"><b>${esc(ep.name)}</b><div class="tk">${F.date(ep.start)} – ${F.date(ep.end)}</div></td><td class="${tone(rs[0].market)}">${F.pct(rs[0].market, 0, true)}</td>${rs.map((x, i) => `<td class="${tone(x.total)}">${i === 0 ? '<b>' : ''}${F.pct(x.total, 0, true)}${i === 0 ? '</b>' : ''}</td>`).join('')}<td class="${tone(rs[0].total)}">${F.money(rs[0].total * inv, 0, true)}</td></tr>`;
    }).join('');
    const rSel = L.map(([k, n, l]) => [k, n, replay(sel, l)]);
    // factor contribution split for the current portfolio in the selected episode (log-additive approximation)
    // factor contributions for the current portfolio: summed weekly contributions, scaled pro rata so they add up to the compounded total
    const cur = L[0][2]; const raw = fkeys.map(k => [k, cur[k] * sel.dates.reduce((s2, _, i) => s2 + (sel.f[k] ? sel.f[k][i] : 0), 0)]);
    const rfSum = sel.dates.reduce((s2, _, i) => s2 + (sel.f.RF[i] || 0), 0); const tot = replay(sel, cur).total;
    const scale = (sum(raw.map(c => c[1])) + rfSum) ? tot / (sum(raw.map(c => c[1])) + rfSum) : 1;
    const contrib = [...raw.map(([k, v]) => [k, v * scale]), ['Cash rate', rfSum * scale]];
    el.innerHTML = `
      ${qIntro('What past crises would do today', 'Each historical sell-off (or rally) is replayed through the factor loadings of a portfolio: market, size, value, profitability, investment and momentum. That answers a question your own 3 years of data can’t: how today’s mix would have fared in 2008 or 2000. Fund-specific moves and currency are left out.')}
      <div class="grid g-main">
        ${card('Historical episodes', `<div class="tbl-wrap"><table class="qport"><thead><tr><th class="l">Episode</th><th>Market</th>${L.map(([, n]) => `<th>${esc(n)}</th>`).join('')}<th>Current, in €</th></tr></thead><tbody>${rows}</tbody></table></div>
          <p class="note">Factor-model estimates in USD from weekly Kenneth French ${esc(D.meta.factor_region)} factors, compounded. Market = developed-market equities. Loadings are today’s, assumed constant. Bonds and gold are not well explained by equity factors, so their replays mean little.</p>`, 'Click an episode to see its path')}
        <div class="stack">
          ${card(esc(sel.name), `<p class="note" style="margin:0 0 8px">${esc(sel.desc)} ${F.date(sel.start)} – ${F.date(sel.end)}.</p>${chart('q-ep', 250)}`)}
          ${card('Why: factor contributions, current portfolio', chart('q-epf', 200), `Loading × factor return, scaled to add up to the ${F.pct(tot, 0, true)} total`)}
        </div>
      </div>`;
    plot('q-ep', [
      { x: sel.dates, y: rSel[0][2].mkt, name: 'Market', line: { color: t.mut, width: 1.5, dash: 'dot' }, hovertemplate: '%{y:.1%}<extra>Market</extra>' },
      ...rSel.map(([k, n, x]) => ({ x: sel.dates, y: x.path, name: n, line: { color: col(k), width: k === 'current' ? 2.6 : 1.8 }, hovertemplate: '%{y:.1%}<extra>' + esc(n) + '</extra>' })),
    ], layout({ hovermode: 'x unified', showlegend: true, yaxis: { tickformat: '.0%', zeroline: true, zerolinecolor: t.axis } }));
    plot('q-epf', [{ type: 'bar', x: contrib.map(c => (c[0] === 'Cash rate' ? c[0] : flab(c[0]))), y: contrib.map(c => c[1]), marker: { color: contrib.map(c => (c[1] >= 0 ? t.s[0] : t.divNeg)), cornerradius: 4 }, hovertemplate: '%{x}: %{y:.1%}<extra></extra>' }],
      layout({ bargap: 0.35, yaxis: { tickformat: '.0%', zeroline: true, zerolinecolor: t.axis }, margin: { l: 8, r: 8, t: 4, b: 4 } }));
    $$('tr[data-ep]', el).forEach(r => r.addEventListener('click', () => { S.qEp = r.dataset.ep; store.set('qEp', S.qEp); render(); }));
  }

  // ================================================================== VIEW: extreme value theory
  function invNorm(p) { // Acklam's rational approximation
    const a = [-3.969683028665376e+01, 2.209460984245205e+02, -2.759285104469687e+02, 1.383577518672690e+02, -3.066479806614716e+01, 2.506628277459239e+00];
    const b = [-5.447609879822406e+01, 1.615858368580409e+02, -1.556989798598866e+02, 6.680131188771972e+01, -1.328068155288572e+01];
    const c = [-7.784894002430293e-03, -3.223964580411365e-01, -2.400758277161838e+00, -2.549732539343734e+00, 4.374664141464968e+00, 2.938163982698783e+00];
    const d = [7.784695709041462e-03, 3.224671290700398e-01, 2.445134137142996e+00, 3.754408661907416e+00];
    const tail = q => (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
    if (p < 0.02425) return tail(Math.sqrt(-2 * Math.log(p)));
    if (p > 1 - 0.02425) return -tail(Math.sqrt(-2 * Math.log(1 - p)));
    const q = p - 0.5, r = q * q;
    return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  }
  function nelderMead(f, x0, step = 0.1, iters = 500) {
    const n = x0.length;
    let pts = [x0, ...x0.map((_, i) => x0.map((v, j) => (i === j ? v + step : v)))].map(p => ({ p, f: f(p) }));
    for (let it = 0; it < iters; it++) {
      pts.sort((a, b) => a.f - b.f);
      if (Math.abs(pts[n].f - pts[0].f) < 1e-11) break;
      const c = x0.map((_, j) => mean(pts.slice(0, n).map(q => q.p[j]))); const W = pts[n];
      const xr = c.map((v, j) => 2 * v - W.p[j]); const fr = f(xr);
      if (fr < pts[0].f) { const xe = c.map((v, j) => 3 * v - 2 * W.p[j]); const fe = f(xe); pts[n] = fe < fr ? { p: xe, f: fe } : { p: xr, f: fr }; }
      else if (fr < pts[n - 1].f) pts[n] = { p: xr, f: fr };
      else {
        const xc = c.map((v, j) => 0.5 * (v + W.p[j])); const fc = f(xc);
        if (fc < W.f) pts[n] = { p: xc, f: fc };
        else { const b0 = pts[0].p; pts = pts.map((q, i) => { if (!i) return q; const p = q.p.map((v, j) => b0[j] + 0.5 * (v - b0[j])); return { p, f: f(p) }; }); }
      }
    }
    pts.sort((a, b) => a.f - b.f); return pts[0].p;
  }
  function gpdFit(x) { // maximum likelihood fit of a Generalized Pareto distribution to exceedances x > 0
    const n = x.length; const m = mean(x), v = std(x) ** 2;
    const nll = ([xi, ls]) => {
      const s = Math.exp(ls); let L = n * ls;
      for (const e of x) { const z = 1 + xi * e / s; if (z <= 0) return 1e12; L += Math.abs(xi) < 1e-7 ? e / s : (1 + 1 / xi) * Math.log(z); }
      return L;
    };
    const xi0 = clamp(0.5 * (1 - m * m / v), -0.4, 0.9), s0 = Math.max(1e-6, 0.5 * m * (m * m / v + 1)); // method-of-moments start
    const p = nelderMead(nll, [xi0, Math.log(s0)], 0.15, 700);
    return { xi: p[0], sigma: Math.exp(p[1]), n };
  }
  function evtFit(losses, q) { // peaks over threshold (Balkema-de Haan-Pickands): tail above the q-quantile is GPD
    const N = losses.length; const sorted = Float64Array.from(losses).sort(); const u = pctile(sorted, q);
    const exc = losses.filter(l => l > u).map(l => l - u); const g = gpdFit(exc); const Nu = exc.length;
    const varP = p => { const r = N / Nu * (1 - p); return Math.abs(g.xi) < 1e-6 ? u - g.sigma * Math.log(r) : u + g.sigma / g.xi * (r ** -g.xi - 1); };
    const esP = p => (g.xi < 1 ? (varP(p) + g.sigma - g.xi * u) / (1 - g.xi) : Infinity);
    return { u, Nu, N, xi: g.xi, sigma: g.sigma, se: (1 + g.xi) / Math.sqrt(Nu), varP, esP };
  }
  function ewmaSigma(r, lam = 0.94) { // σ_t forecast made at t-1, and the forecast for tomorrow
    let v = mean(r.slice(0, 30).map(x => x * x)); const s = [];
    r.forEach(x => { s.push(Math.sqrt(v)); v = lam * v + (1 - lam) * x * x; });
    return { s, next: Math.sqrt(v) };
  }
  const EVT_LEVELS = [[0.99, '99% (1 in 100 days)'], [0.995, '99.5% (1 in 200 days)'], [0.999, '99.9% (1 in 4 years)'], [1 - 1 / 2520, '1 in 10 years']];
  function evtAnalysis(key, r, q, boot = true) {
    return memo(`evt|${key}|${q}|${r.length}|${boot}`, () => {
      const L = r.map(x => -x); const fit = evtFit(L, q);
      const m = mean(r), sd = std(r); const sorted = Float64Array.from(L).sort();
      const ew = ewmaSigma(r); const z = r.map((x, i) => -x / ew.s[i]).slice(30); const cfit = evtFit(z, q);
      const rnd = rng32(99); const B = boot ? 300 : 0; const bs = EVT_LEVELS.map(() => []);
      for (let k = 0; k < B; k++) {
        const smp = L.map(() => L[Math.floor(rnd() * L.length)]); const f = evtFit(smp, q);
        if (isFinite(f.xi) && f.xi < 1.5) EVT_LEVELS.forEach(([p], j) => bs[j].push(f.varP(p)));
      }
      const ci = bs.map(a => { if (!a.length) return [NaN, NaN]; const s = Float64Array.from(a).sort(); return [pctile(s, 0.05), pctile(s, 0.95)]; });
      const stab = []; for (let qq = 0.85; qq <= 0.981; qq += 0.01) { const f = evtFit(L, qq); stab.push({ q: qq, xi: f.xi, se: f.se, n: f.Nu }); }
      const hist = p => (1 - p) * L.length >= 1 ? pctile(sorted, p) : NaN;
      return { fit, cfit, m, sd, ew, ci, stab, hist, norm: p => -(m + invNorm(1 - p) * sd), sorted, N: L.length };
    });
  }
  function qEvtView(el) {
    const t = T(); const hasAcct = !!D.series.account; if (!hasAcct && S.evtSeries === 'account') S.evtSeries = 'holdings';
    const s = D.series; const pick = pickedPortfolio();
    const src = { holdings: ['Current holdings', s.holdings], account: ['Actual account', s.account], opt: [`Optimiser: ${pick.name}`, labSeries(pick.w)] }[S.evtSeries] || ['Current holdings', s.holdings];
    const r = src[1].filter(ok); const bn = benchName(); const rb = s.benchmarks[bn].filter(ok);
    const q = S.evtQ; const A = evtAnalysis(S.evtSeries + '|' + pick.key, r, q); const Bm = evtAnalysis('bench|' + bn, rb, q, false);
    const f = A.fit; const base = S.evtSeries === 'account' ? D.account.total_value : D.account.invested;
    const p10 = 1 - 1 / 2520; const v10 = f.varP(p10), n10 = A.norm(p10);
    const condVar = p => A.ew.next * A.cfit.varP(p);
    const alpha = f.xi > 0 ? 1 / f.xi : Infinity;
    const xiLo = f.xi - 1.96 * f.se, xiHi = f.xi + 1.96 * f.se;
    const lvl = xiLo > 0 ? 'warn' : 'info';
    const rows = EVT_LEVELS.map(([p, l], j) => `<tr><td class="l">${l}</td><td>${F.pct(A.norm(p), 2)}</td><td>${ok(A.hist(p)) ? F.pct(A.hist(p), 2) : '<span class="mut">beyond data</span>'}</td><td><b>${F.pct(f.varP(p), 2)}</b><div class="tk">${F.pct(A.ci[j][0], 1)} – ${F.pct(A.ci[j][1], 1)}</div></td><td>${F.pct(f.esP(p), 2)}</td><td>${F.pct(condVar(p), 2)}</td><td>${F.money(f.varP(p) * base)}</td><td class="mut">${F.pct(Bm.fit.varP(p), 2)}</td></tr>`).join('');
    el.innerHTML = `
      ${qIntro('Extreme tails', 'Normal-distribution risk models are calibrated on ordinary days and badly underestimate rare ones. Extreme value theory models only the tail: above a high threshold, losses follow a Generalized Pareto distribution whatever the underlying distribution (Pickands–Balkema–de Haan). Its shape parameter ξ measures how fat the tail is.')}
      <div class="controls">${seg('evtSeries', [['holdings', 'Current holdings'], ...(hasAcct ? [['account', 'Actual account']] : []), ['opt', `Optimiser: ${pick.name}`]], S.evtSeries)}
        <span class="lbl">Threshold</span>${seg('evtQ', [[0.9, '90%'], [0.95, '95%'], [0.975, '97.5%']], q)}<span class="card-s">${A.N} daily returns · ${f.Nu} exceedances above a ${F.pct(f.u, 2)} loss</span></div>
      <div class="kpis">
        ${kpi('Tail index ξ', F.num(f.xi, 2), `95% interval ${F.num(xiLo, 2)} to ${F.num(xiHi, 2)} · ${esc(bn)} ${F.num(Bm.fit.xi, 2)}`, '', 'sm')}
        ${kpi('1-in-10-year daily loss', F.pct(v10, 1), `${F.money(v10 * base)} · a normal model says ${F.pct(n10, 1)}`, 'neg', 'sm')}
        ${kpi('99.9% expected shortfall', F.pct(f.esP(0.999), 1), `average loss on the worst 1-in-1000 days`, '', 'sm')}
        ${kpi('Tomorrow, 99% (conditional)', F.pct(condVar(0.99), 2), `${F.money(condVar(0.99) * base)} · EVT on EWMA-filtered returns`, '', 'sm')}
        ${kpi('Tail heaviness', alpha === Infinity || alpha > 50 ? 'thin' : `α ≈ ${F.num(alpha, 1)}`, alpha < 4 ? 'power-law tail: very fat' : alpha < 10 ? 'power-law tail: fat' : 'close to normal', '', 'sm')}
      </div>
      <div class="gap"></div>
      ${verdict(lvl, `${xiLo > 0 ? `The tail is <b>significantly fatter than normal</b> (ξ = ${F.num(f.xi, 2)}, interval excludes 0).` : `The tail index ξ = ${F.num(f.xi, 2)} is not significantly different from 0 with ${f.Nu} exceedances, so the tail is consistent with an exponential decay, but the interval is wide.`} A once-in-ten-years day would cost about <b>${F.money(v10 * base)}</b> (${F.pct(v10, 1)}), ${v10 > n10 ? `${F.pct(v10 / n10 - 1, 0)} more than a normal model predicts` : 'close to the normal model'}. Given today’s volatility, the conditional model puts tomorrow’s 1-in-100 loss at ${F.money(condVar(0.99) * base)}.`)}
      <div class="gap"></div>
      ${card('Tail risk by confidence level', `<div class="tbl-wrap"><table><thead><tr><th class="l">1-day loss at</th><th>Normal</th><th>Historical</th><th>EVT (90% CI)</th><th>EVT shortfall</th><th>EVT tomorrow</th><th>EVT in €</th><th>${esc(bn)} EVT</th></tr></thead><tbody>${rows}</tbody></table></div>
        <p class="note">EVT: peaks-over-threshold, GPD fitted by maximum likelihood; confidence interval from 300 bootstrap refits. “Tomorrow” is the conditional version (McNeil & Frey 2000): the GPD is fitted to returns divided by their EWMA volatility, then scaled by today’s volatility forecast (${F.pct(A.ew.next * Math.sqrt(TD))} annualised). On ${F.money(base)}. The plain fit assumes independent days; volatility clustering makes the conditional column the better guide for the near term.</p>`)}
      <div class="gap"></div>
      <div class="grid g2">
        ${card('Return-level plot', chart('q-rl', 320), 'Daily loss expected once per period. Dots: your worst days. EVT follows them; the normal curve falls away')}
        ${card('Is the fit stable? ξ across thresholds', chart('q-xi', 320), 'A good threshold sits where ξ stops drifting. Band: 95% interval')}
      </div>`;
    const yrs = Array.from({ length: 60 }, (_, i) => 10 ** (Math.log10(1 / 52) + i * (Math.log10(50) - Math.log10(1 / 52)) / 59));
    const pOf = y => 1 - 1 / (TD * y);
    const emp = Array.from(A.sorted).reverse().slice(0, 60).map((l, i) => [(A.N + 1) / (i + 1) / TD, l]);
    plot('q-rl', [
      { x: yrs, y: yrs.map(y => A.norm(pOf(y))), name: 'Normal', line: { color: t.mut, width: 1.8, dash: 'dot' }, hovertemplate: 'once in %{x:.2f} y: %{y:.2%}<extra>Normal</extra>' },
      { x: yrs, y: yrs.map(y => f.varP(pOf(y))), name: 'EVT (GPD)', line: { color: t.divNeg, width: 3 }, hovertemplate: 'once in %{x:.2f} y: %{y:.2%}<extra>EVT</extra>' },
      { x: yrs, y: yrs.map(y => Bm.fit.varP(pOf(y))), name: `${bn} EVT`, line: { color: t.s[1], width: 1.6 }, hovertemplate: 'once in %{x:.2f} y: %{y:.2%}<extra>' + esc(bn) + '</extra>' },
      { x: emp.map(e => e[0]), y: emp.map(e => e[1]), mode: 'markers', name: 'Your worst days', marker: { size: 7, color: t.ink, line: { color: t.card, width: 1 } }, hovertemplate: '%{y:.2%} loss<extra>observed</extra>' },
    ], layout({ showlegend: true, hovermode: 'closest', xaxis: { type: 'log', title: { text: 'return period (years, log)' }, tickvals: [1 / 52, 1 / 12, 0.25, 1, 2, 5, 10, 25, 50], ticktext: ['1w', '1m', '3m', '1y', '2y', '5y', '10y', '25y', '50y'] }, yaxis: { tickformat: '.0%', title: { text: 'daily loss' } } }));
    const st = A.stab;
    plot('q-xi', [
      { x: st.map(x => x.q), y: st.map(x => x.xi + 1.96 * x.se), mode: 'lines', line: { width: 0 }, hoverinfo: 'skip', showlegend: false },
      { x: st.map(x => x.q), y: st.map(x => x.xi - 1.96 * x.se), mode: 'lines', line: { width: 0 }, fill: 'tonexty', fillcolor: rgba(t.brand, 0.15), hoverinfo: 'skip', showlegend: false },
      { x: st.map(x => x.q), y: st.map(x => x.xi), mode: 'lines+markers', line: { color: t.brand, width: 2.5 }, marker: { size: 5 }, customdata: st.map(x => x.n), hovertemplate: 'threshold %{x:.0%}: ξ %{y:.2f} (%{customdata} exceedances)<extra></extra>' },
    ], layout({ xaxis: { tickformat: '.0%', title: { text: 'threshold quantile' } }, yaxis: { zeroline: true, zerolinecolor: t.axis, title: { text: 'ξ' } },
      shapes: [{ type: 'line', x0: q, x1: q, yref: 'paper', y0: 0, y1: 1, line: { color: t.gold, width: 2, dash: 'dash' } }] }));
    bindSegs(el, { evtSeries: v => { S.evtSeries = v; store.set('evtSeries', v); render(); }, evtQ: v => { S.evtQ = v; store.set('evtQ', v); render(); } });
  }

  // ================================================================== fundamentals
  const FUNDS = () => (D.fundamentals || {}).funds || {};
  const STOCKS = () => (D.fundamentals || {}).stocks || {};
  const symOfKey = k => (k.startsWith('B:') ? (D.meta.benchmark_symbols || {})[k.slice(2)] : k.startsWith('C:') ? k.slice(2) : k);
  const bestPE = f => { // forward P/E unless it is missing or implausible next to trailing (bad analyst data)
    const fw = f.forwardPE > 0 ? f.forwardPE : null, tr = f.trailingPE > 0 ? f.trailingPE : null;
    return fw && (!tr || fw < tr * 2.5) ? fw : tr;
  };
  function fundMetrics(sym) { // normalised valuation for a fund or a stock: yields, so they can be averaged
    const f = FUNDS()[sym] || STOCKS()[sym]; if (!f) return null;
    if (f.kind === 'stock') {
      const pe = bestPE(f);
      if (!pe && !f.priceToBook) return { kind: 'stock', ter: 0 };
      return { kind: 'stock', ey: pe ? 1 / pe : null, ey_tr: f.trailingPE > 0 ? 1 / f.trailingPE : null, by: f.priceToBook > 0 ? 1 / f.priceToBook : null, sy: f.priceToSalesTrailing12Months > 0 ? 1 / f.priceToSalesTrailing12Months : null, dy: ok(f.dividendYield) ? f.dividendYield / 100 : null, ter: 0, roe: f.returnOnEquity, margin: f.operatingMargins, growth: f.revenueGrowth, de: f.debtToEquity };
    }
    return { kind: 'fund', ey: f.earn_yield, by: f.book_yield, sy: f.sales_yield, cfy: f.cf_yield, dy: f.div_yield, ter: f.ter, top: f.top || [], aum: f.aum };
  }
  function fundAgg(wByKey) {
    const tot = sum(Object.values(wByKey)) || 1; const acc = { ey: [0, 0], by: [0, 0], sy: [0, 0], dy: [0, 0], ter: [0, 0] };
    Object.entries(wByKey).forEach(([k, w]) => { const m = fundMetrics(symOfKey(k)); if (!m) return; Object.keys(acc).forEach(f => { if (ok(m[f])) { acc[f][0] += w / tot * m[f]; acc[f][1] += w / tot; } }); });
    const g = f => (acc[f][1] > 0 ? acc[f][0] / acc[f][1] : NaN);
    return { ey: g('ey'), by: g('by'), sy: g('sy'), dy: g('dy'), ter: g('ter'), pe: 1 / g('ey'), pb: 1 / g('by'), cover: acc.ey[1] };
  }
  function lookThrough(wByKey) {
    const exp = new Map(); const via = new Map();
    Object.entries(wByKey).forEach(([k, w]) => {
      const sym = symOfKey(k); const f = FUNDS()[sym]; if (!f) return;
      const add = (s, v, name) => { exp.set(s, (exp.get(s) || 0) + v); if (!via.has(s)) via.set(s, { name, from: [] }); via.get(s).from.push([qLabel(k), v]); };
      if (f.kind === 'stock') add(sym, w, f.longName || f.name || sym);
      (f.top || []).forEach(h => { if (h.w) add(h.sym, w * h.w, h.name); });
    });
    return [...exp.entries()].sort((a, b) => b[1] - a[1]).map(([s, e]) => ({ sym: s, exp: e, ...via.get(s) }));
  }
  const fx = (v, kind) => (ok(v) && v > 0 ? (kind === 'x' ? F.num(1 / v, 1) + '×' : F.pct(v, 1)) : '<span class="mut">–</span>');
  function qFundView(el) {
    const t = T(); const inv = D.account.invested; const ch = portfolioChoices();
    const aggs = ch.map(c => [c[0], c[1], fundAgg(c[2])]); const cur = aggs[0][2]; const world = fundAgg({ ['B:' + D.meta.default_benchmark]: 1 });
    const allIn = fundAgg({ ['B:' + coreName()]: 1 });
    const hs = D.holdings.filter(h => h.symbol);
    const lt = lookThrough(D.series.weights); const covered = sum(lt.map(x => x.exp));
    const tilt = cur.pe < world.pe * 0.9 ? 'cheaper than' : cur.pe > world.pe * 1.1 ? 'more expensive than' : 'priced in line with';
    const costEur = cur.ter * inv, coreCost = (allIn.ter || 0.002) * inv;
    // research table on look-through stocks
    const rowsS = lt.slice(0, 30).map(x => { const s = STOCKS()[x.sym] || (FUNDS()[x.sym]?.kind === 'stock' ? FUNDS()[x.sym] : null); return { ...x, s }; });
    const withS = rowsS.filter(x => x.s && bestPE(x.s));
    const zs = (arr, f) => { const v = arr.map(f).filter(ok); const m = mean(v), sd = std(v) || 1; return x => (ok(f(x)) ? clamp((f(x) - m) / sd, -2.5, 2.5) : 0); };
    const zV = zs(withS, x => 1 / bestPE(x.s)), zQ = zs(withS, x => (ok(x.s.returnOnEquity) ? Math.min(x.s.returnOnEquity, 1) : NaN)), zM = zs(withS, x => x.s.operatingMargins), zG = zs(withS, x => (ok(x.s.revenueGrowth) ? Math.min(x.s.revenueGrowth, 1) : NaN)), zL = zs(withS, x => (ok(x.s.debtToEquity) ? -Math.min(x.s.debtToEquity, 400) : NaN));
    rowsS.forEach(x => { if (!x.s || !bestPE(x.s)) return; x.value = zV(x); x.quality = (zQ(x) + zM(x) + zL(x)) / 3; x.growth = zG(x); x.score = (x.value + x.quality + x.growth) / 3; });
    const bar = v => (ok(v) ? `<span class="zbar ${v >= 0 ? 'p' : 'n'}"><i style="width:${Math.min(50, Math.abs(v) * 20).toFixed(0)}%;${v >= 0 ? 'left:50%' : `right:50%`}"></i></span>` : '<span class="mut">–</span>');
    const up = s => (ok(s.targetMeanPrice) && ok(s.currentPrice) && s.currentPrice > 0 ? s.targetMeanPrice / s.currentPrice - 1 : NaN);
    el.innerHTML = `
      ${qIntro('What you own underneath', 'Prices tell you about risk; fundamentals tell you what you pay for it. Valuation of each fund’s underlying stocks, what the funds cost, and the individual companies behind them, scored on value, quality and growth.')}
      <div class="kpis">
        ${kpi('Portfolio P/E', F.num(cur.pe, 1), `${esc(D.meta.default_benchmark)} ${F.num(world.pe, 1)} · weighted by earnings yield`, '', 'sm')}
        ${kpi('Price / book', F.num(cur.pb, 2), `${esc(D.meta.default_benchmark)} ${F.num(world.pb, 2)}`, '', 'sm')}
        ${kpi('Earnings yield', F.pct(cur.ey, 1), 'a rough real expected return for equities', '', 'sm')}
        ${kpi('Fund costs', F.pct(cur.ter, 2) + ' a year', `${F.money(costEur)} a year · an all-world tracker ${F.money(coreCost)}`, costEur > coreCost * 1.5 ? 'neg' : '', 'sm')}
        ${kpi('Largest look-through stock', lt[0] ? esc(String(lt[0].name || lt[0].sym).split(' ').slice(0, 2).join(' ')) : '–', lt[0] ? `${F.pct(lt[0].exp, 1)} of holdings, ${F.money(lt[0].exp * inv)}` : '', '', 'sm')}
      </div>
      <div class="gap"></div>
      ${verdict(cur.pe < world.pe ? 'good' : 'info', `Your funds hold companies ${tilt} the developed world: a P/E of <b>${F.num(cur.pe, 1)}</b> versus ${F.num(world.pe, 1)} for ${esc(D.meta.default_benchmark)}, so each euro buys ${F.pct(cur.ey / world.ey - 1, 0, true)} more current earnings. That is the classic value and emerging-markets tilt: cheaper, and cheaper for a reason (more cyclical, more country risk). Costs run ${F.money(costEur)} a year, ${F.money(costEur - coreCost)} more than one all-world tracker; over 20 years at 6% that difference compounds to about ${F.money((costEur - coreCost) * ((1.06 ** 20 - 1) / 0.06))}.`)}
      <div class="gap"></div>
      <div class="grid g-main">
        ${card('Your funds', `<div class="tbl-wrap"><table><thead><tr><th class="l">Fund</th><th>Weight</th><th>P/E</th><th>P/B</th><th>P/S</th><th>Earn. yield</th><th>Div. yield</th><th>Cost</th><th>€ / year</th><th class="l">Largest holding</th></tr></thead><tbody>${hs.map(h => { const m = fundMetrics(h.symbol) || {}; const t0 = (m.top || [])[0]; return `<tr class="click" data-sym="${esc(h.symbol)}"><td class="l nm">${esc(h.short)}</td><td>${F.pct(h.weight, 1)}</td><td>${fx(m.ey, 'x')}</td><td>${fx(m.by, 'x')}</td><td>${fx(m.sy, 'x')}</td><td>${fx(m.ey)}</td><td>${fx(m.dy)}</td><td>${ok(m.ter) ? F.pct(m.ter, 2) : '–'}</td><td>${ok(m.ter) ? F.money(m.ter * h.value) : '–'}</td><td class="l mut">${t0 ? `${esc(String(t0.name).slice(0, 26))} ${F.pct(t0.w, 0)}` : '–'}</td></tr>`; }).join('')}
          <tr class="tfoot"><td class="l">Portfolio</td><td>100%</td><td>${F.num(cur.pe, 1)}×</td><td>${F.num(cur.pb, 2)}×</td><td>${F.num(1 / cur.sy, 2)}×</td><td>${F.pct(cur.ey, 1)}</td><td>${fx(cur.dy)}</td><td>${F.pct(cur.ter, 2)}</td><td>${F.money(costEur)}</td><td></td></tr></tbody></table></div>
          <p class="note">Valuation of each fund’s underlying stocks from Yahoo Finance (Morningstar data), averaged as yields so expensive funds don’t dominate. Swap-based funds report no holdings.</p>`)}
        ${card('Value–growth map', chart('q-vg', 380), 'Price/book vs P/E of every fund in the optimiser universe; bubble = your weight')}
      </div>
      <div class="gap"></div>
      ${card('Portfolio valuation compared', `<div class="tbl-wrap"><table><thead><tr><th class="l">Portfolio</th><th>P/E</th><th>P/B</th><th>Earnings yield</th><th>Div. yield</th><th>Cost</th><th>Expected return (valuation)</th></tr></thead><tbody>${[...aggs, ['bench', '100% ' + D.meta.default_benchmark, world]].map(([k, n, a]) => `<tr><td class="l">${esc(n)}</td><td>${F.num(a.pe, 1)}×</td><td>${F.num(a.pb, 2)}×</td><td>${F.pct(a.ey, 1)}</td><td>${fx(a.dy)}</td><td>${F.pct(a.ter, 2)}</td><td><b>${F.pct(a.ey + (D.quant?.inflation ?? 0.02) - (a.ter || 0), 1)}</b></td></tr>`).join('')}</tbody></table></div>
        <p class="note">Expected return (valuation) = earnings yield + 2% inflation − fund costs: the long-run return if valuations stay put and earnings grow with inflation (a simplified Grinold–Kroner). It is the “Valuation” return model in the optimiser.</p>`)}
      <div class="gap"></div>
      ${card('Stocks behind your funds', `<div class="tbl-wrap"><table><thead><tr><th class="l">Company</th><th>Exposure</th><th>€</th><th class="l">Via</th><th title="Forward P/E; trailing when the forward estimate is missing or implausible">P/E</th><th>ROE</th><th>Op. margin</th><th>Sales growth</th><th>Debt/equity</th><th>Analyst upside</th><th>Value</th><th>Quality</th><th>Growth</th></tr></thead><tbody>${rowsS.map(x => { const s = x.s || {}; return `<tr><td class="l"><b>${esc(String(s.longName || x.name || x.sym).slice(0, 30))}</b><div class="tk">${esc(x.sym)}${s.sector ? ' · ' + esc(s.sector) : ''}</div></td><td>${F.pct(x.exp, 2)}</td><td>${F.money(x.exp * inv)}</td><td class="l mut wrap-txt" style="max-width:180px">${x.from.sort((a, b) => b[1] - a[1]).slice(0, 2).map(v => esc(v[0].split(' ').slice(0, 3).join(' '))).join(', ')}</td><td>${bestPE(s) ? F.num(bestPE(s), 1) : '–'}</td><td>${ok(s.returnOnEquity) ? F.pct(s.returnOnEquity, 0) : '–'}</td><td>${ok(s.operatingMargins) ? F.pct(s.operatingMargins, 0) : '–'}</td><td class="${tone(s.revenueGrowth)}">${ok(s.revenueGrowth) ? F.pct(s.revenueGrowth, 0, true) : '–'}</td><td>${ok(s.debtToEquity) ? F.num(s.debtToEquity / 100, 2) : '–'}</td><td class="${tone(up(s))}">${ok(up(s)) ? F.pct(up(s), 0, true) : '–'}</td><td>${bar(x.value)}</td><td>${bar(x.quality)}</td><td>${bar(x.growth)}</td></tr>`; }).join('')}</tbody></table></div>
        <p class="note">Built from each fund’s top-10 holdings, so it covers ${F.pct(covered, 0)} of your invested money; the rest is spread over thousands of smaller positions. Scores are z-scores within this list: value = forward earnings yield (trailing if the forecast is missing or more than 2.5× trailing); quality = return on equity, operating margin and low leverage; growth = revenue growth. Analyst upside = mean price target vs current price. Company data: Yahoo Finance, refreshed weekly.</p>`)}`;
    const uni = qAssets('all'); const W = D.series.weights;
    const pts = uni.map(a => ({ a, m: fundMetrics(a.sym) })).filter(x => x.m && ok(x.m.ey) && ok(x.m.by));
    plot('q-vg', QGROUPS.map(g => { const p = pts.filter(x => x.a.group === g); if (!p.length) return null; return { x: p.map(x => 1 / x.m.by), y: p.map(x => 1 / x.m.ey), text: p.map(x => x.a.label), mode: 'markers', name: g === 'Yours' ? 'Your funds' : g,
      marker: { size: p.map(x => (W[x.a.key] ? 10 + Math.sqrt(W[x.a.key]) * 70 : 9)), color: groupColor(g, t), opacity: g === 'Yours' ? 0.85 : 0.55, line: { color: t.card, width: 1.5 } }, hovertemplate: '<b>%{text}</b><br>P/B %{x:.2f}, P/E %{y:.1f}<extra></extra>' }; }).filter(Boolean)
      .concat([{ x: [1 / cur.by], y: [cur.pe], mode: 'markers+text', text: ['Your portfolio'], textposition: 'top center', name: 'Portfolio', marker: { size: 16, symbol: 'diamond', color: t.ink, line: { color: t.card, width: 2 } }, hovertemplate: 'Portfolio: P/B %{x:.2f}, P/E %{y:.1f}<extra></extra>' }]),
    layout({ showlegend: true, xaxis: { type: 'log', title: { text: 'price / book (log)' } }, yaxis: { title: { text: 'P/E' } } }));
    $$('tr[data-sym]', el).forEach(r => r.addEventListener('click', () => openHolding(r.dataset.sym)));
  }

  // ================================================================== NEXT TRADES: three-lens decision framework
  // Quant lens: does a trade raise the portfolio's Sharpe ratio? Exact first-order condition: adding fund i
  //   (funded pro rata) raises Sharpe iff its alpha against YOUR portfolio is positive:
  //   α_i = (μ_i − rf) − β_i,p (μ_p − rf),  dSharpe/dw_i = α_i / σ_p.  Required under ≥ 2 of 3 return models.
  // Factor lens: does it move the factor loadings towards the target portfolio's?
  // Fundamental lens: does it move valuation / quality / cost towards the target's?
  // Target: resampled max-Sharpe portfolio (Michaud 1998): averaged over 3 return models × bootstrap samples.
  // Evidence: rolling out-of-sample information coefficients of each characteristic (measured on trailing
  //   52 weeks) against the next 13 weeks' realised Sharpe contribution.
  const MODELS3 = ['factor', 'val', 'capm'];
  const MODEL_NAME = { factor: 'Factor premia', val: 'Valuation', capm: 'Equilibrium', ens: 'Ensemble' };
  const FKEYS = ['Mkt-RF', 'SMB', 'HML', 'RMW', 'CMA', 'MOM'];
  const VKEYS = ['ey', 'by', 'roe', 'margin', 'ter'];
  const VLABEL = { ey: 'Earnings yield (E/P)', by: 'Book yield (B/P)', roe: 'Return on equity (look-through)', margin: 'Operating margin (look-through)', ter: 'Fund cost (TER)' };
  function spearman(a, b) {
    const rank = v => { const o = v.map((x, i) => [x, i]).sort((p, q) => p[0] - q[0]); const r = new Array(v.length);
      for (let i = 0; i < o.length;) { let j = i; while (j + 1 < o.length && o[j + 1][0] === o[i][0]) j++; for (let k = i; k <= j; k++) r[o[k][1]] = (i + j) / 2; i = j + 1; } return r; };
    const ra = rank(a), rb = rank(b); const d = std(ra) * std(rb); return d ? cov(ra, rb) / d : NaN;
  }
  function lookQuality(sym) { // weighted fundamentals of a fund's top-10 holdings (or of the stock itself)
    const f = FUNDS()[sym] || STOCKS()[sym]; if (!f) return {};
    if (f.kind === 'stock') return { roe: ok(f.returnOnEquity) ? clamp(f.returnOnEquity, -0.5, 1) : NaN, margin: f.operatingMargins, cover: 1 };
    const acc = { roe: [0, 0], margin: [0, 0] };
    (f.top || []).forEach(h => {
      const s = STOCKS()[h.sym] || (FUNDS()[h.sym]?.kind === 'stock' ? FUNDS()[h.sym] : null); if (!s || !h.w) return;
      if (ok(s.returnOnEquity)) { acc.roe[0] += h.w * clamp(s.returnOnEquity, -0.5, 1); acc.roe[1] += h.w; }
      if (ok(s.operatingMargins)) { acc.margin[0] += h.w * clamp(s.operatingMargins, -0.5, 0.8); acc.margin[1] += h.w; }
    });
    // need ≥ 10% of the fund covered, otherwise the top holdings say little about the fund
    const g = k => (acc[k][1] >= 0.1 ? acc[k][0] / acc[k][1] : NaN);
    return { roe: g('roe'), margin: g('margin'), cover: acc.roe[1] };
  }
  function maxSharpeW(C, mu, cap, w0) { // tangency portfolio only (light version of optimiseAll)
    const n = mu.length; const capE = Math.max(cap, 1 / n + 1e-9); const L = lamMax(C); const rf = D.meta.rf || 0;
    const ev = w => { const v = Math.sqrt(quad(C, w)); return (dot(mu, w) - rf) / v; };
    let best = null, bw = null, bl = 0, prev = w0 || null;
    for (let k = 0; k <= 10; k++) { const lg = Math.log(300) - k * (Math.log(300) - Math.log(0.3)) / 10; const w = mvSolve(C, mu, Math.exp(lg), capE, prev, L); prev = w; const s = ev(w); if (best === null || s > best) { best = s; bw = w; bl = lg; } }
    let a = bl - 0.6, b = bl + 0.6; const gr = (Math.sqrt(5) - 1) / 2;
    for (let it = 0; it < 8; it++) {
      const c1 = b - gr * (b - a), c2 = a + gr * (b - a);
      const w1 = mvSolve(C, mu, Math.exp(c1), capE, bw, L), w2 = mvSolve(C, mu, Math.exp(c2), capE, bw, L); const s1 = ev(w1), s2 = ev(w2);
      if (s1 > s2) { b = c2; if (s1 > best) { best = s1; bw = w1; } } else { a = c1; if (s2 > best) { best = s2; bw = w2; } }
    }
    return bw;
  }
  function resampledTarget(assets, cols, erp, cap) { // Michaud-style resampling over models and block-bootstrapped history
    const T = cols[0].length; const rnd = rng32(42); const ref = ((D.weekly.benchmarks || {})[coreName()] || []).slice(-T).map(v => (ok(v) ? v : 0));
    const acc = new Array(assets.length).fill(0); let m = 0;
    for (let b = 0; b < 6; b++) {
      let idx = [...Array(T).keys()];
      if (b > 0) { idx = []; while (idx.length < T) { const s0 = Math.floor(rnd() * T); for (let k = 0; k < 8 && idx.length < T; k++) idx.push((s0 + k) % T); } }
      const bc = cols.map(c => idx.map(i => c[i])); const br = idx.map(i => ref[i]);
      const C = ledoitWolf(bc).C.map(r => r.map(v => v * 52));
      MODELS3.forEach(md => { const w = maxSharpeW(C, qMu(assets, bc, md, erp, br), cap); w.forEach((x, i) => { acc[i] += x; }); m++; });
    }
    return acc.map(x => x / m);
  }

  function tpAnalysis(o) {
    return memo('tp|' + JSON.stringify(o), () => {
      const rf = D.meta.rf || 0; const assets = qAssets(o.uni); const n = assets.length;
      const wd = qWindow(assets, 156); const cols = wd.cols; const T = cols[0].length;
      const C = ledoitWolf(cols).C.map(r => r.map(v => v * 52));
      const mus = Object.fromEntries(MODELS3.map(m => [m, qMu(assets, cols, m, o.erp)]));
      const muE = assets.map((_, i) => mean(MODELS3.map(m => mus[m][i])));
      const w0 = curWeights(assets); const wT = memo(`rt|${o.uni}|${o.erp}|${o.cap}`, () => resampledTarget(assets, cols, o.erp, o.cap)); const eig = jacobiEigen(C);
      const fb = loadingsOf((D.meta.benchmark_symbols || {})[D.meta.default_benchmark]) || {};
      const pr = cols[0].map((_, t) => sum(cols.map((c, i) => w0[i] * c[t]))); const vp = cov(pr, pr);
      // asset characteristics (what a candidate looks like)
      const X = assets.map((a, i) => {
        const L = loadingsOf(a.sym) || fb; const m = fundMetrics(a.sym) || {}; const q = lookQuality(a.sym); const c = cols[i];
        return { ...Object.fromEntries(FKEYS.map(k => [k, L[k] ?? NaN])), ey: m.ey, by: m.by, roe: q.roe, margin: q.margin, ter: m.ter,
          vol: Math.sqrt(C[i][i]), corr: cov(c, pr) / Math.sqrt(cov(c, c) * vp), beta: cov(c, pr) / vp,
          mom: c.slice(T - 52, T - 4).reduce((p, x) => p * (1 + x), 1) - 1, r12: c.slice(T - 52).reduce((p, x) => p * (1 + x), 1) - 1 };
      });
      const sd = {}; [...FKEYS, ...VKEYS, 'vol', 'corr', 'mom'].forEach(k => { const v = X.map(x => x[k]).filter(ok); sd[k] = std(v) || 1; });
      // portfolio-level profile for any weights (weighted average over funds with data; yields averaged as yields)
      const prof = w => {
        const out = {}; const sp = Math.sqrt(quad(C, w));
        [...FKEYS, ...VKEYS].forEach(k => { let s = 0, ws = 0; w.forEach((x, i) => { if (x > 0 && ok(X[i][k])) { s += x * X[i][k]; ws += x; } }); out[k] = ws > 0.3 ? s / ws : NaN; out[k + '_cov'] = ws; });
        out.ret = dot(muE, w); out.vol = sp; out.sharpe = (out.ret - rf) / sp; out.enb = enbOf(C, w, eig).enb; out.maxw = Math.max(...w);
        MODELS3.forEach(m => { out['sharpe_' + m] = (dot(mus[m], w) - rf) / sp; });
        const reps = (D.factors.episodes || []).map(ep => replay(ep, Object.fromEntries(FKEYS.map(k => [k, out[k] || 0]))).total); out.worst = reps.length ? Math.min(...reps) : NaN;
        return out;
      };
      const P0 = prof(w0), PT = prof(wT);
      const dist = (P, keys) => Math.sqrt(sum(keys.filter(k => ok(P[k]) && ok(PT[k])).map(k => ((P[k] - PT[k]) / sd[k]) ** 2)));
      // candidate scores
      const sigP = Math.sqrt(quad(C, w0)); const Cw = matVec(C, w0);
      const muP = Object.fromEntries([...MODELS3, 'ens'].map(m => [m, dot(m === 'ens' ? muE : mus[m], w0)]));
      const lensFit = (i, keys) => { // std-units the portfolio moves toward the target per 10% added (pro-rata funded)
        const ks = keys.filter(k => ok(X[i][k]) && ok(P0[k]) && ok(PT[k])); if (ks.length < 2) return NaN;
        const g = ks.map(k => (PT[k] - P0[k]) / sd[k]); const gn = Math.sqrt(sum(g.map(x => x * x))) || 1;
        return sum(ks.map((k, j) => g[j] * 0.1 * (X[i][k] - P0[k]) / sd[k])) / gn;
      };
      const FITF = o.mom ? FKEYS : FKEYS.filter(k => k !== 'MOM'); // momentum-neutral factor lens unless momentum is switched on
      const cand = assets.map((a, i) => {
        const beta = Cw[i] / (sigP * sigP);
        const alpha = Object.fromEntries([...MODELS3, 'ens'].map(m => [m, (m === 'ens' ? muE : mus[m])[i] - rf - beta * (muP[m] - rf)]));
        const w1 = w0.map((x, j) => 0.9 * x + (j === i ? 0.1 : 0)); const dSR = ((dot(muE, w1) - rf) / Math.sqrt(quad(C, w1))) - P0.sharpe;
        const votes = MODELS3.filter(m => alpha[m] > 0).length;
        const fitF = lensFit(i, FITF), fitV = lensFit(i, VKEYS);
        const lens = { q: alpha.ens > 0 && votes >= 2, f: fitF > 0, v: ok(fitV) ? fitV > 0 : null };
        return { i, a, alpha, votes, dSR, fitF, fitV, lens, held: w0[i] > 0, x: X[i] };
      });
      const z = (arr, f) => { const v = arr.map(f).filter(ok); const m = mean(v), s = std(v) || 1; return x => (ok(f(x)) ? (f(x) - m) / s : 0); };
      const zq = z(cand, c => c.dSR), zf = z(cand, c => c.fitF), zv = z(cand, c => c.fitV);
      cand.forEach(c => { c.score = 0.5 * zq(c) + 0.25 * zf(c) + 0.25 * zv(c); c.pass = [c.lens.q, c.lens.f, c.lens.v].filter(x => x === true).length; c.avail = [c.lens.q, c.lens.f, c.lens.v].filter(x => x !== null).length; });
      // momentum check: do the scores simply follow last year's returns?
      const momRho = spearman(cand.map(c => c.score), cand.map(c => X[c.i].r12));
      return { key: JSON.stringify(o), assets, cols, C, mus, muE, w0, wT, X, sd, prof, P0, PT, dist, cand, eig, rf, FITF, momRho };
    });
  }

  // rolling out-of-sample evidence: which characteristics predicted the next 13 weeks' Sharpe contribution?
  function tpEvidence(uni, erp) {
    return memo('tpev|' + uni + '|' + erp, () => {
      const assets = qAssets(uni); const n = assets.length; const all = qWindow(assets, D.weekly.dates.length).cols; const T = all[0].length;
      const w0 = curWeights(assets); const rfw = (D.meta.rf || 0) / 52; const look = 52, H = 13, step = 4;
      const fw = D.factors.weekly; const fpos = fw ? new Map(fw.dates.map((d, i) => [d, i])) : new Map();
      const fnames = ['Mkt-RF', 'SMB', 'HML', 'RMW', 'CMA', 'MOM', 'FX'].filter(k => fw && fw.cols[k]);
      const ref = ((D.weekly.benchmarks || {})[coreName()] || []).map(v => (ok(v) ? v : 0));
      const chars = ['alpha', 'corr', 'vol', 'mom', ...FKEYS]; const ics = Object.fromEntries(chars.map(c => [c, []])); const spread = [];
      for (let t0 = look; t0 + H <= T; t0 += step) {
        const win = all.map(c => c.slice(t0 - look, t0)); const pr = win[0].map((_, t) => sum(win.map((c, i) => w0[i] * c[t]))); const vp = cov(pr, pr);
        const rr = ref.slice(t0 - look, t0); const vr = cov(rr, rr);
        const rows = []; for (let t = t0 - look; t < t0; t++) { const fi = fpos.get(D.weekly.dates[t]); if (fi != null && fnames.every(k => ok(fw.cols[k][fi]))) rows.push([t - (t0 - look), fi]); }
        const Xf = rows.map(([, fi]) => [1, ...fnames.map(k => fw.cols[k][fi])]); const K = fnames.length + 1;
        const XtX = rows.length >= 30 ? Array.from({ length: K }, (_, a) => Array.from({ length: K }, (__, b) => sum(Xf.map(x => x[a] * x[b])))) : null;
        const muH = win.map(c => mean(c) * 52); const mH = mean(muH);
        const muI = win.map((c, i) => 0.5 * ((D.meta.rf || 0) + (vr > 0 ? cov(c, rr) / vr : 1) * erp) + 0.5 * (0.5 * muH[i] + 0.5 * mH)); // in-window ensemble (equilibrium + shrunk history)
        const muPw = dot(w0, muI);
        const feat = win.map((c, i) => {
          const beta = cov(c, pr) / vp; const f = { beta, alpha: muI[i] - (D.meta.rf || 0) - beta * (muPw - (D.meta.rf || 0)), corr: cov(c, pr) / Math.sqrt(cov(c, c) * vp), vol: std(c), mom: c.slice(0, look - 4).reduce((p, x) => p * (1 + x), 1) - 1 };
          if (XtX) { const y = rows.map(([t]) => c[t]); const b = solve(XtX, Array.from({ length: K }, (_, a) => sum(Xf.map((x, r) => x[a] * y[r])))); FKEYS.forEach(k => { const j = fnames.indexOf(k); f[k] = j >= 0 ? b[j + 1] : NaN; }); }
          return f;
        });
        const fut = all.map(c => c.slice(t0, t0 + H)); const prf = fut[0].map((_, t) => sum(fut.map((c, i) => w0[i] * c[t])));
        const exP = sum(prf.map(x => x - rfw)); const out = fut.map((c, i) => sum(c.map(x => x - rfw)) - feat[i].beta * exP); // realised alpha vs your portfolio
        chars.forEach(ch => { const idx = feat.map((f, i) => i).filter(i => ok(feat[i][ch]) && ok(out[i])); if (idx.length >= 8) { const ic = spearman(idx.map(i => feat[i][ch]), idx.map(i => out[i])); if (ok(ic)) ics[ch].push(ic); } });
        const ord = feat.map((f, i) => i).sort((a, b) => feat[b].alpha - feat[a].alpha); const k5 = Math.min(5, Math.floor(n / 3));
        spread.push((mean(ord.slice(0, k5).map(i => out[i])) - mean(ord.slice(-k5).map(i => out[i]))) * 52 / H);
      }
      const stat = a => { const m = mean(a), s = std(a); const neff = a.length * step / H; return { ic: m, t: s > 0 ? m / s * Math.sqrt(Math.max(neff, 1)) : NaN, hit: a.filter(x => x > 0).length / a.length, n: a.length }; };
      return { stats: Object.fromEntries(chars.map(c => [c, ics[c].length ? stat(ics[c]) : null])), spread: spread.length ? stat(spread) : null, spreadMean: mean(spread), dates: spread.length, H, look, n };
    });
  }

  // trade plan: buy-only (optionally trimming weak holdings) maximising post-trade Sharpe under the ensemble
  const policyOf = key => (D.rebalance || []).find(r => r.symbol === key || 'C:' + r.symbol === key) || null; // your [rebalance] targets in config.toml
  function tpPlan(A, budget, mode, maxN, policy) {
    return memo(`tpplan|${budget}|${mode}|${maxN}|${policy}|${A.key}`, () => {
      const { C, muE, w0, cand, rf } = A; const V = D.account.invested;
      const wv = w0.map(x => x * V); const sells = [], kept = [], topups = [];
      const worldEY = (fundMetrics((D.meta.benchmark_symbols || {})[D.meta.default_benchmark]) || {}).ey;
      // trims need ALL three lenses against a holding, and are blocked by your rebalancing band and by the loser guard
      if (mode === 'trim') cand.forEach(c => {
        if (!c.held || !(MODELS3.every(m => c.alpha[m] < 0) && c.fitF < 0 && c.lens.v === false)) return;
        const pol = policy && policyOf(c.a.key);
        if (pol && w0[c.i] <= pol.high) { kept.push({ c, why: `Inside your ${F.pctT(pol.low)}–${F.pctT(pol.high)} rebalancing band (config.toml). Your policy outranks the model.` }); return; }
        if (c.x.r12 < -0.2 && !(ok(c.x.ey) && ok(worldEY) && c.x.ey < worldEY)) { kept.push({ c, why: `Fell ${F.pct(-c.x.r12, 0)} in 12 months and is no more expensive than the world market (P/E ${F.num(1 / c.x.ey, 1)} vs ${F.num(1 / worldEY, 1)}). Selling after a fall without a valuation reason is momentum, not research.` }); return; }
        const amt = 0.25 * wv[c.i]; if (amt >= 50) { sells.push({ i: c.i, amount: amt, c }); wv[c.i] -= amt; }
      });
      const deploy = budget + sum(sells.map(s => s.amount)); let B = deploy; const tot0 = sum(wv) + B;
      // your rebalancing targets come first: topping a fund back up to target after it fell is contrarian by construction
      if (policy) (D.rebalance || []).forEach(r => {
        // funds you don't hold yet sit in the universe as candidates ('C:' keys); sleeve budgets cap the buy (config.toml)
        const i = A.assets.findIndex(a2 => a2.key === r.symbol || a2.key === 'C:' + r.symbol); if (i < 0 || B <= 0) return;
        // band rule: a fund inside its band is left alone (no top-up, no trim); below the band it goes back to target.
        // Sleeve members keep building toward target within their budget.
        if (!(wv[i] < r.low * tot0 || r.group)) return;
        const need = r.target * tot0 - wv[i]; const cap = ok(r.max_buy) ? r.max_buy : Infinity;
        if (need >= 25 && cap >= 25) { const amt = Math.min(need, B, cap); topups.push({ i, amount: amt, c: cand[i], pol: r, capped: cap < need }); wv[i] += amt; B -= amt; }
      });
      if (B <= 1) return { buys: [], sells, kept, topups, w1: wv.map(x => x / sum(wv)), B: deploy, budget, worstGain: 0 };
      const tot = sum(wv) + B; const a = wv.map(x => x / tot); const cc = B / tot;
      const fundCap = i => { const as = A.assets[i]; return as.group === 'Stock' ? 0.05 : isBroad(as) ? 0.35 : 0.15; };
      let elig = cand.filter(c => c.lens.q && (c.lens.f || c.lens.v === true) && !sells.some(s => s.i === c.i)).map(c => c.i);
      // robust objective: the WORST improvement in Sharpe across the three return models (max-min selection)
      const sd0 = Math.sqrt(quad(C, w0)); const base = Object.fromEntries(MODELS3.map(m => [m, (dot(A.mus[m], w0) - rf) / sd0]));
      const robustOf = w => { const v = Math.sqrt(quad(C, w)); return Math.min(...MODELS3.map(m => (dot(A.mus[m], w) - rf) / v - base[m])); };
      const solveOn = S2 => {
        if (!S2.length) return null;
        const Cs = S2.map(i => S2.map(j => C[i][j])); const Ca = matVec(C, a); const Ls = lamMax(Cs);
        // per-fund post-trade caps: w_i = a_i + cc·x_i ≤ cap_i  ⇒  x_i ≤ (cap_i − a_i)/cc
        let caps = S2.map(i => Math.max(0, (fundCap(i) - a[i]) / cc)); const cs = sum(caps); if (cs < 1) caps = caps.map(c => c / (cs || 1)); // budget too large for the caps: scale up
        // candidate allocations: mean-variance solutions under each model (and the ensemble) along a γ grid;
        // keep the one with the best worst-case improvement, then refine its γ
        let best = null;
        const evalG = (mu, lg, md) => { const g = Math.exp(lg); const mu2 = S2.map(i => cc * (mu[i] - g * Ca[i])); const x = mvSolve(Cs, mu2, g * cc * cc, caps, best ? best.x : null, Ls);
          const w = a.slice(); S2.forEach((i, k) => { w[i] += cc * x[k]; }); const r = { x, w, s: robustOf(w), lg, md }; if (!best || r.s > best.s) best = r; return r; };
        const lo0 = Math.log(0.05), hi0 = Math.log(3000), G = 16; const mus = { ens: muE, ...A.mus };
        Object.keys(mus).forEach(md => { for (let k = 0; k <= G; k++) evalG(mus[md], lo0 + k * (hi0 - lo0) / G, md); });
        // also the simple equal split across the funds (often the robust choice for small tickets)
        { const x = projCapSimplex(S2.map(() => 1 / S2.length), caps); const w = a.slice(); S2.forEach((i, k) => { w[i] += cc * x[k]; }); const r = { x, w, s: robustOf(w), lg: 0, md: 'eq' }; if (r.s > best.s) best = r; }
        if (best.md !== 'eq') { const mu = mus[best.md]; let lo = best.lg - (hi0 - lo0) / G, hi = best.lg + (hi0 - lo0) / G;
          for (let it = 0; it < 12; it++) { const m1 = lo + (hi - lo) / 3, m2 = hi - (hi - lo) / 3; const r1 = evalG(mu, m1, best.md), r2 = evalG(mu, m2, best.md); if (r1.s < r2.s) lo = m1; else hi = m2; } }
        return best;
      };
      let sol = solveOn(elig);
      if (sol) {
        let keep = elig.map((i, k) => [i, sol.x[k]]).sort((p, q) => q[1] - p[1]).slice(0, maxN).filter(p => p[1] * B >= Math.max(50, 0.05 * B)).map(p => p[0]);
        if (!keep.length) keep = [elig[sol.x.indexOf(Math.max(...sol.x))]];
        sol = solveOn(keep); elig = keep;
        // drop dust after re-solve
        const keep2 = elig.filter((i, k) => sol.x[k] * B >= Math.max(50, 0.05 * B)); if (keep2.length && keep2.length < elig.length) { sol = solveOn(keep2); elig = keep2; }
      }
      const buys = sol ? elig.map((i, k) => ({ i, amount: sol.x[k] * B, c: cand[i] })).filter(b => b.amount >= 1).sort((p, q) => q.amount - p.amount) : [];
      const w1 = sol ? sol.w : a.map(x => x / (1 - cc));
      return { buys, sells, kept, topups, w1, B: deploy, budget, worstGain: sol ? sol.s : 0 };
    });
  }

  function qPlanView(el) {
    const t = T(); const erp = S.qErp ?? D.quant?.erp ?? 0.043; const inv = D.account.invested;
    const cp = cashPlan(); const monthly = cp.monthly; const budget = S.tpBudget ?? (cp.investable >= 50 ? Math.round(cp.investable) : monthly || 1000);
    const A = tpAnalysis({ uni: S.tpUni, cap: 0.35, erp, mom: !!S.qMom }); const plan = tpPlan(A, budget, S.tpMode, S.tpMax, !!S.tpPolicy);
    const P0 = A.P0, PT = A.PT, P1 = A.prof(plan.w1);
    const closed = k => { const d0 = A.dist(P0, k), d1 = A.dist(P1, k); return d0 > 0 ? 1 - d1 / d0 : 0; };
    const allKeys = [...FKEYS, ...VKEYS];
    const ev = tpEvidence(S.tpUni, erp); const P = (D.factors.premia || {}).factors || {};
    const flab = k => (D.factors.labels[k] || k).split(' (')[0];
    const lensChip = (v, l, title) => `<span class="lens ${v === true ? 'ok' : v === false ? 'no' : 'na'}" title="${esc(title)}: ${v === true ? 'passes' : v === false ? 'fails' : 'no data'}">${l}</span>`;
    const chips = c => lensChip(c.lens.q, 'Q', 'Quant lens') + lensChip(c.lens.f, 'F', 'Factor lens') + lensChip(c.lens.v, 'V', 'Fundamental lens');
    const why = c => {
      const parts = [];
      parts.push(c.lens.q ? `raises Sharpe (alpha vs your portfolio ${F.pct(c.alpha.ens, 1, true)}, positive under ${c.votes}/3 models)` : `doesn’t raise Sharpe at today’s weights (alpha ${F.pct(c.alpha.ens, 1, true)}, positive under ${c.votes}/3 models)`);
      const fk = FKEYS.map(k => [k, (PT[k] - P0[k]) * (c.x[k] - P0[k])]).filter(x => ok(x[1])).sort((p, q) => q[1] - p[1]);
      if (c.lens.f && fk.length) parts.push(`moves ${flab(fk[0][0]).toLowerCase()} toward target`); else if (fk.length) parts.push(`pulls ${flab(fk[fk.length - 1][0]).toLowerCase()} away from target`);
      if (c.lens.v === true) parts.push(ok(c.x.ey) && c.x.ey > P0.ey ? `cheaper than your book (P/E ${F.num(1 / c.x.ey, 1)})` : 'better quality or costs than your book');
      else if (c.lens.v === false) parts.push(ok(c.x.ey) && c.x.ey < P0.ey ? `more expensive than your book (P/E ${F.num(1 / c.x.ey, 1)})` : 'weaker quality or higher cost');
      return parts.join('; ');
    };
    const flag = c => {
      const k = `${c.lens.q ? 1 : 0}${c.lens.f ? 1 : 0}${c.lens.v === true ? 1 : c.lens.v === false ? 0 : 'n'}`;
      return { '111': ['good', 'High conviction: all three lenses agree'], '11n': ['good', 'High conviction on available data (no fundamentals)'], '110': ['warn', 'Quant and factors agree, fundamentals don’t: phase in, size small'], '101': ['info', 'Raises Sharpe and is cheap, but tilts factors the wrong way: check which loading'],
        '011': ['info', 'Right profile, but too correlated with your book to raise Sharpe now: a replacement, not an addition'], '100': ['warn', 'Pure diversifier: Sharpe up, profile off-target'], '10n': ['info', 'Diversifier without fundamental data (bonds, gold)'],
        '010': ['info', 'Factor fit only'], '001': ['info', 'Fundamentals only'], '01n': ['info', 'Factor fit only'] }[k] || ['crit', 'No lens supports it'];
    };
    // --- headline numbers
    const dSh = P1.sharpe - P0.sharpe; const robust = MODELS3.filter(m => P1['sharpe_' + m] > P0['sharpe_' + m]).length;
    const buyTxt = plan.buys.map(b => `<b>${F.money(b.amount)}</b> ${esc(b.c.a.label)}`).join(' and ');
    // --- gap table
    const gapRow = (lens, label, k, fmt, lookFor) => {
      const scale = A.sd[k] || { sharpe: 0.1, vol: 0.02, enb: 1, worst: 0.08 }[k] || 1;
      const v0 = P0[k], vT = PT[k], v1 = P1[k]; const g = ok(vT) && ok(v0) ? (vT - v0) / scale : NaN;
      const st = !ok(g) ? ['na', 'n/a'] : Math.abs(g) < 0.25 ? ['ok', 'on target'] : Math.abs(g) < 0.75 ? ['mid', 'small gap'] : ['big', 'gap'];
      const better = ok(v1) && ok(vT) && ok(v0) && Math.abs(v1 - vT) < Math.abs(v0 - vT);
      return `<tr><td class="l"><span class="lens-k ${lens}">${lens.toUpperCase()}</span>${label}</td><td>${fmt(v0)}</td><td><b>${fmt(vT)}</b></td><td class="${better ? 'pos' : ''}">${fmt(v1)}${better ? ' ↗' : ''}</td><td><span class="gap ${st[0]}">${st[1]}</span></td><td class="l mut wrap-txt">${lookFor(v0, vT)}</td></tr>`;
    };
    const dirTxt = (v0, vT, up, down) => (!ok(v0) || !ok(vT) ? '–' : vT > v0 ? up : down);
    const pe = v => (ok(v) && v > 0 ? F.num(1 / v, 1) + '×' : '–');
    const gapRows = [
      gapRow('q', 'Expected Sharpe ratio (ensemble)', 'sharpe', v => F.num(v), () => 'funds with positive alpha against your portfolio'),
      gapRow('q', 'Volatility', 'vol', v => F.pct(v, 1), (a, b) => dirTxt(a, b, 'more risk is affordable', 'lower-volatility or less correlated funds')),
      gapRow('q', 'Effective number of bets', 'enb', v => F.num(v, 1), (a, b) => dirTxt(a, b, 'funds weakly correlated with your book (bonds, gold, low-vol, other regions)', 'fewer, more focused positions')),
      gapRow('q', 'Worst crisis replay', 'worst', v => F.pct(v, 0), (a, b) => dirTxt(a, b, 'lower market beta, defensive factor tilts', 'more equity beta')),
      ...FKEYS.map(k => (k === 'MOM' && !S.qMom) ? `<tr><td class="l"><span class="lens-k f">F</span>Momentum loading</td><td>${F.num(P0.MOM, 2, true)}</td><td class="mut">–</td><td>${F.num(P1.MOM, 2, true)}</td><td><span class="gap na">not targeted</span></td><td class="l mut wrap-txt">Momentum-neutral by design: past winners are not chased and past losers not dumped</td></tr>` : gapRow('f', flab(k) + ' loading', k, v => F.num(v, 2, true), (a, b) => dirTxt(a, b, `funds with ${flab(k).toLowerCase()} loading above ${F.num(b, 2, true)}`, `funds with ${flab(k).toLowerCase()} loading below ${F.num(b, 2, true)}`))),
      gapRow('v', 'P/E (from earnings yield)', 'ey', pe, (a, b) => dirTxt(a, b, `cheaper funds: P/E under ${pe(b)}`, `you can afford pricier quality: P/E up to ${pe(b)}`)),
      gapRow('v', 'Price / book', 'by', pe, (a, b) => dirTxt(a, b, `P/B under ${pe(b)}`, `higher P/B is fine (quality)`)),
      gapRow('v', VLABEL.roe, 'roe', v => F.pct(v, 0), (a, b) => dirTxt(a, b, `holdings with ROE above ${F.pct(b, 0)}`, 'ROE is not the constraint')),
      gapRow('v', VLABEL.margin, 'margin', v => F.pct(v, 0), (a, b) => dirTxt(a, b, `operating margins above ${F.pct(b, 0)}`, 'margins are not the constraint')),
      gapRow('v', VLABEL.ter, 'ter', v => F.pct(v, 2), (a, b) => dirTxt(a, b, 'cost is not the constraint', `funds costing under ${F.pct(b, 2)}`)),
    ].join('');
    // --- what to look for: theory × your data × target
    const evRow = (lens, label, key, theory, dirWant, threshold, evKey) => {
      const e = evKey && ev.stats[evKey]; const dataDir = e && ok(e.ic) ? Math.sign(e.ic) : 0; const sig = e && Math.abs(e.t) >= 2;
      const agree = [theory.dir, dataDir && (sig ? dataDir : 0), dirWant].filter(x => x !== 0);
      const strong = agree.length >= 2 && agree.every(x => x === agree[0]); const conflict = agree.some(x => x !== agree[0]);
      const verdictTxt = conflict ? ['mid', 'Mixed: size small'] : strong ? ['ok', 'Strong'] : ['na', 'Weak evidence'];
      const arrow = d => (d > 0 ? '↑ higher' : d < 0 ? '↓ lower' : '≈ hold');
      const look = conflict ? 0 : (dirWant || (strong ? agree[0] : 0) || (agree.length ? agree[0] : 0));
      return `<tr><td class="l"><span class="lens-k ${lens}">${lens.toUpperCase()}</span>${label}</td><td class="l"><b>${arrow(look)}</b> ${threshold ? `<span class="mut">${threshold}</span>` : ''}</td><td class="l mut wrap-txt">${theory.txt}</td><td>${e ? `<span class="${sig ? (e.ic > 0 ? 'pos' : 'neg') : 'mut'}">${F.num(e.ic, 2, true)}</span> <span class="tk">t ${F.num(e.t, 1)}</span>` : '<span class="mut">no history</span>'}</td><td>${dirWant ? arrow(dirWant) : '<span class="mut">on target</span>'}</td><td><span class="gap ${verdictTxt[0]}">${verdictTxt[1]}</span></td></tr>`;
    };
    const prem = k => P[k] || {};
    const excludedRow = (lens, label, evKey) => { const e = ev.stats[evKey]; return `<tr><td class="l"><span class="lens-k ${lens}">${lens.toUpperCase()}</span>${label}</td><td class="l"><b>— not used</b> <span class="mut">momentum-neutral</span></td><td class="l mut wrap-txt">The momentum premium is real (${F.pct(prem('MOM').ann, 1, true)} a year, t ${F.num(prem('MOM').t, 1)}), but screening on it means buying recent winners and selling recent losers. Excluded by your choice; switch it on above.</td><td>${e ? `<span class="mut">${F.num(e.ic, 2, true)}</span> <span class="tk">t ${F.num(e.t, 1)}</span>` : '–'}</td><td class="mut">–</td><td><span class="gap na">Excluded</span></td></tr>`; };
    const th = (k, sign = 1) => ({ dir: (prem(k).ann || 0) > 0 && Math.abs(prem(k).t || 0) > 2 ? sign : 0, txt: `${flab(k)} premium ${F.pct(prem(k).ann, 1, true)} a year since ${(D.factors.premia || {}).start?.slice(0, 4) || ''}, t ${F.num(prem(k).t, 1)}` });
    const gd = k => (ok(PT[k]) && ok(P0[k]) && Math.abs(PT[k] - P0[k]) >= 0.25 * (A.sd[k] || 1) ? Math.sign(PT[k] - P0[k]) : 0); // deadband: < 0.25 sd = on target
    const lookRows = [
      evRow('q', 'Ex-ante alpha vs your portfolio', 'alpha', { dir: 1, txt: 'Exact condition for a trade to raise your Sharpe ratio' }, 1, '> 0 under ≥ 2 of 3 models', 'alpha'),
      evRow('q', 'Correlation with your portfolio', 'corr', { dir: -1, txt: 'For the same alpha, lower correlation adds more diversification (Markowitz)' }, -1, `< ${F.num(quantile(A.cand.map(c => c.x.corr).filter(ok), 0.4), 2)} (bottom 40%)`, 'corr'),
      evRow('q', 'Volatility', 'vol', { dir: -1, txt: 'Low-volatility anomaly and betting against beta (Frazzini & Pedersen 2014)' }, -1, `< ${F.pct(P0.vol, 0)} (your portfolio’s)`, 'vol'),
      S.qMom ? evRow('q', '12–1 month momentum', 'mom', th('MOM'), 1, '> 0', 'mom') : excludedRow('q', '12–1 month momentum', 'mom'),
      ...FKEYS.filter(k => k !== 'Mkt-RF').map(k => (k === 'MOM' && !S.qMom) ? excludedRow('f', 'Momentum loading', 'MOM') : evRow('f', flab(k) + ' loading', k, th(k), gd(k), ok(PT[k]) ? `target ${F.num(PT[k], 2, true)}` : '', k)),
      evRow('f', 'Market beta', 'Mkt-RF', { dir: -1, txt: 'Betting against beta: low-beta assets earn more per unit of risk than the CAPM predicts (Frazzini & Pedersen 2014)' }, gd('Mkt-RF'), ok(PT['Mkt-RF']) ? `target ${F.num(PT['Mkt-RF'], 2)}` : '', 'Mkt-RF'),
      evRow('v', 'Earnings yield (cheapness)', 'ey', { dir: (prem('HML').t || 0) > 2 ? 1 : 0, txt: `Value premium (HML t ${F.num(prem('HML').t, 1)}); Fama & French (1992)` }, gd('ey'), ok(PT.ey) ? `P/E < ${F.num(1 / PT.ey, 0)}` : '', null),
      evRow('v', 'Profitability (ROE, margins)', 'roe', { dir: (prem('RMW').t || 0) > 2 ? 1 : 0, txt: `Profitability premium (RMW t ${F.num(prem('RMW').t, 1)}); Novy-Marx (2013)` }, gd('roe'), ok(PT.roe) ? `ROE > ${F.pct(PT.roe, 0)}` : '', null),
      evRow('v', 'Fund cost', 'ter', { dir: -1, txt: 'Every 0.1% of cost is 0.1% less return, with certainty (Sharpe 1991)' }, -1, `< ${F.pct(Math.min(PT.ter || 0.003, 0.003), 2)}`, null),
    ].join('');
    // --- scorecard
    const ranked = [...A.cand].sort((p, q) => q.score - p.score);
    const scoreRows = ranked.map(c => { const fl = flag(c); const inPlan = plan.buys.some(b => b.i === c.i);
      return `<tr class="${inPlan ? 'sel' : ''}"><td class="l"><span class="dot-k" style="background:${groupColor(c.a.group, t)}"></span><b>${esc(c.a.label)}</b>${c.held ? ` <span class="tk">${F.pct(A.w0[c.i], 1)} held</span>` : ''}${policyOf(c.a.key) ? ` <span class="tk">target ${F.pctT(policyOf(c.a.key).target)}</span>` : ''}</td><td>${chips(c)}</td><td class="${tone(c.alpha.ens)}">${F.pct(c.alpha.ens, 1, true)}</td><td>${c.votes}/3</td><td class="${tone(c.dSR)}">${F.num(c.dSR, 3, true)}</td><td>${F.num(c.x.corr, 2)}</td><td class="${tone(c.x.r12)}">${F.pct(c.x.r12, 0, true)}</td><td class="${tone(c.fitF)}">${F.num(c.fitF, 2, true)}</td><td class="${tone(c.fitV)}">${ok(c.fitV) ? F.num(c.fitV, 2, true) : '–'}</td><td><b>${F.num(c.score, 2, true)}</b></td><td class="l wrap-txt"><span class="badge-s ${fl[0]}">${fl[1]}</span></td></tr>`; }).join('');
    const sp = ev.spread;

    el.innerHTML = `
      ${qIntro('Next trades', 'One decision, three lenses. <b>Quant</b>: does the trade raise your Sharpe ratio, robustly across return models? <b>Factor</b>: does it move your factor loadings toward those of the best achievable portfolio? <b>Fundamental</b>: does it move valuation, quality and cost the same way? A buy must pass the quant lens and at least one other. Where the lenses disagree, the scorecard tells you why.')}
      <div class="controls"><label class="numin">Amount to invest <input type="number" id="tp-b" min="0" step="100" value="${Math.round(budget)}"></label>
        <button class="btn ghost" data-bud="${monthly}">Monthly saving ${F.money(monthly)}</button><button class="btn ghost" data-bud="${Math.round(cp.investable)}" ${cp.investable < 50 ? 'disabled title="Your cash is below the buffer"' : ''}>Cash above buffer ${F.money(cp.investable)}</button>
        <label class="numin">Buffer (months) <input type="number" id="tp-buf" min="0" max="36" step="1" value="${S.bufMonths}" style="width:64px"></label>
        <span class="lbl">Mode</span>${seg('tpMode', [['buy', 'Buy only'], ['trim', 'Buy & trim']], S.tpMode)}<span class="lbl">Funds to buy</span>${seg('tpMax', [[1, '1'], [2, '2'], [3, '3'], [5, '5']], S.tpMax)}</div>
      <div class="controls"><span class="lbl">Momentum</span>${seg('qMom', [[0, 'Neutral'], [1, 'Include']], S.qMom ? 1 : 0)}<span class="lbl">Your rebalancing targets</span>${seg('tpPolicy', [[1, 'Respect'], [0, 'Ignore']], S.tpPolicy ? 1 : 0)}</div>
      <div class="controls"><span class="lbl">Universe</span>${seg('tpUni', [['own', 'Your funds'], ['idx', '+ index funds'], ['all', '+ factor, bond & gold']], S.tpUni)}<span class="card-s">Ensemble returns (factor premia, valuation, equilibrium) · Ledoit-Wolf risk · 3 years weekly</span>
        <button class="btn ag-ask-btn" id="tp-ask" title="The agent tests this plan and alternatives with fundamentals, quant and the web"><span class="ag-ai">AI</span>Ask the agent to review this plan</button></div>
      <div class="kpis">
        ${kpi('Sharpe (ex ante)', `${F.num(P0.sharpe, Math.abs(dSh) < 0.01 ? 3 : 2)} → ${F.num(P1.sharpe, Math.abs(dSh) < 0.01 ? 3 : 2)}`, `${F.num(dSh, 3, true)} · improves under ${robust}/3 models`, dSh > 0 ? 'pos' : '', 'sm')}
        ${kpi('Expected return', `${F.pct(P0.ret, 1)} → ${F.pct(P1.ret, 1)}`, `volatility ${F.pct(P0.vol, 1)} → ${F.pct(P1.vol, 1)}`, '', 'sm')}
        ${kpi('Effective bets', `${F.num(P0.enb, 1)} → ${F.num(P1.enb, 1)}`, `target ${F.num(PT.enb, 1)}`, '', 'sm')}
        ${kpi('Factor gap closed', F.pct(closed(A.FITF), 0), 'distance to the target loadings', closed(A.FITF) > 0 ? 'pos' : '', 'sm')}
        ${kpi('Fundamental gap closed', F.pct(closed(VKEYS), 0), `P/E ${pe(P0.ey)} → ${pe(P1.ey)} · target ${pe(PT.ey)}`, closed(VKEYS) > 0 ? 'pos' : '', 'sm')}
      </div>
      <div class="gap"></div>
      ${verdict(cp.spare < 0 ? 'warn' : budget > cp.investable + 1 ? 'warn' : 'good', cp.n ? (cp.spare < 0
        ? `<b>Cash buffer first.</b> Your ${S.bufMonths}-month buffer is ${F.money(cp.buffer)}: ${S.bufMonths} × ${F.money(cp.spend)} average monthly spending (card ${F.money(cp.card)} + transfers to your bank ${F.money(cp.bank)}, last ${cp.n} complete months). You hold ${F.money(D.account.cash)}, so you are <b>${F.money(-cp.spare)} short</b>. At your average saving of ${F.money(cp.saving)} a month the buffer is full in about ${F.num(cp.monthsToFill, 1)} month${cp.monthsToFill > 1.05 ? 's' : ''}; until then keep new savings in cash. The plan below shows what to buy with the next ${F.money(budget)} once you invest.`
        : `<b>Cash buffer is covered.</b> ${F.money(cp.buffer)} (${S.bufMonths} × ${F.money(cp.spend)} average monthly spending) stays in cash; ${F.money(cp.investable)} above it is free to invest.${budget > cp.investable + 1 ? ` The amount you entered is ${F.money(budget - cp.investable)} more than that and would eat into the buffer, unless it comes from new savings.` : ''}`)
        : 'No spending history, so no cash buffer is applied.')}
      <div class="gap"></div>
      ${(() => {
        const acts = [...plan.topups.map(x => `${x.capped ? 'buy' : 'top up'} <b>${F.money(x.amount)}</b> of ${esc(x.c.a.label)} ${x.capped ? 'toward' : 'to'} your ${F.pctT(x.pol.target)} target`), ...plan.sells.map(x => `trim <b>${F.money(x.amount)}</b> of ${esc(x.c.a.label)}`), ...plan.buys.map(x => `buy <b>${F.money(x.amount)}</b> ${esc(x.c.a.label)}`)];
        if (!acts.length) return verdict('warn', 'Nothing passes the quant lens plus one other lens in this universe. Widen the universe, or keep the money in cash until the next deposit: cash leaves the Sharpe ratio unchanged.');
        const txt = acts.join(', then ').replace(/^./, ch => ch.toUpperCase()) + '. ';
        const rob = robust === 3 ? `That lifts the expected Sharpe ratio from ${F.num(P0.sharpe, 3)} to ${F.num(P1.sharpe, 3)} and improves it under <b>each</b> return model separately, not just on average.` : plan.topups.length ? `Expected Sharpe goes from ${F.num(P0.sharpe, 3)} to ${F.num(P1.sharpe, 3)}, including your rebalancing top-up.` : `Expected Sharpe goes from ${F.num(P0.sharpe, 3)} to ${F.num(P1.sharpe, 3)}; it improves under ${robust} of the 3 return models, so it is the least model-dependent choice rather than a sure gain.`;
        const kept = plan.kept.length ? ` <b>Not trimmed:</b> ${plan.kept.map(k => `${esc(k.c.a.label)}: ${k.why}`).join(' ')}` : '';
        let policyNote = '';
        if (plan.topups.length) { // show what following your own targets costs or gains versus the model-only plan
          const alt = tpPlan(A, budget, S.tpMode, S.tpMax, false); const Pa = A.prof(alt.w1); const robA = MODELS3.filter(m => Pa['sharpe_' + m] > P0['sharpe_' + m]).length;
          const altTxt = alt.buys.map(x => `${F.money(x.amount)} ${esc(x.c.a.label)}`).join(' and ') || 'nothing';
          policyNote = Pa.sharpe > P1.sharpe + 0.0005
            ? ` <b>Your target vs the model:</b> without the top-up the model would buy ${altTxt} (Sharpe ${F.num(Pa.sharpe, 3)}, better under ${robA}/3 models). Following your target costs ${F.num(Pa.sharpe - P1.sharpe, 3)} of expected Sharpe; that’s the price of a contrarian rebalancing rule, and your call. Switch “Your rebalancing targets” to Ignore to see the model-only plan.`
            : ' Following your rebalancing target costs no expected Sharpe here.';
        }
        const small = Math.abs(dSh) < 0.01 ? ` At ${F.money(plan.B)} against ${F.money(inv)} invested, any single trade moves the portfolio only a little; the gaps below close over several deposits.` : '';
        return verdict(robust === 3 ? 'good' : 'info', txt + rob + small + ` It closes ${F.pct(closed(A.FITF), 0)} of the factor gap and ${F.pct(closed(VKEYS), 0)} of the fundamental gap to the target.` + policyNote + kept);
      })()}
      <div class="gap"></div>
      <div class="grid g-main">
        ${card('Trade plan', `<div class="tbl-wrap"><table><thead><tr><th class="l">Action</th><th class="l">Fund</th><th>Amount</th><th>≈ Shares</th><th>Lenses</th><th class="l">Why</th></tr></thead><tbody>
          ${plan.topups.map(x => { const h = holdingBySym(x.c.a.key); const px = h && h.quantity ? h.value / h.quantity : NaN; return `<tr><td class="l"><span class="pill buy">Top up</span></td><td class="l"><b>${esc(x.c.a.label)}</b><div class="tk">${esc(x.c.a.sym)} · ${F.pct(A.w0[x.i], 1)} now, target ${F.pctT(x.pol.target)}</div></td><td><b>${F.money(x.amount)}</b></td><td>${ok(px) ? F.num(x.amount / px, 2) : '–'}</td><td>${chips(x.c)}</td><td class="l mut wrap-txt">${x.capped ? `Toward your own ${F.pctT(x.pol.target)} target, limited by your sleeve budget (${F.money(x.pol.max_buy)} this month)` : `Back to your own ${F.pctT(x.pol.target)} rebalancing target`} (config.toml). Done before any model trade: your policy outranks the model${x.c.lens.q ? '' : ', which on its own would not buy it'}. Buying back to target after a fall is contrarian by design.</td></tr>`; }).join('')}
          ${plan.kept.map(k => `<tr><td class="l"><span class="pill">Hold</span></td><td class="l"><b>${esc(k.c.a.label)}</b><div class="tk">12 months ${F.pct(k.c.x.r12, 0, true)}</div></td><td class="mut">–</td><td class="mut">–</td><td>${chips(k.c)}</td><td class="l mut wrap-txt">The model would trim it, but: ${k.why}</td></tr>`).join('')}
          ${plan.sells.map(s => { const h = holdingBySym(s.c.a.key); const px = h && h.quantity ? h.value / h.quantity : NaN; return `<tr><td class="l"><span class="pill sell">Trim</span></td><td class="l"><b>${esc(s.c.a.label)}</b></td><td>${F.money(s.amount)}</td><td>${ok(px) ? F.num(s.amount / px, 2) : '–'}</td><td>${chips(s.c)}</td><td class="l mut wrap-txt">All three lenses against it: negative alpha under all 3 models, pulls factors off target and is fundamentally weaker than your book; ${F.pct(s.c.x.r12, 0, true)} over 12 months. 25% trim.</td></tr>`; }).join('')}
          ${plan.buys.map(b => { const h = holdingBySym(b.c.a.key); const px = h && h.quantity ? h.value / h.quantity : NaN; return `<tr><td class="l"><span class="pill buy">Buy</span></td><td class="l"><b>${esc(b.c.a.label)}</b><div class="tk">${esc(b.c.a.sym)}${b.c.held ? ' · already held' : ' · new position'}</div></td><td><b>${F.money(b.amount)}</b></td><td>${ok(px) ? F.num(b.amount / px, 2) : '–'}</td><td>${chips(b.c)}</td><td class="l mut wrap-txt">${why(b.c)}</td></tr>`; }).join('') || '<tr><td colspan="6" class="mut l">No trade passes the rules.</td></tr>'}
          </tbody></table></div><p class="note">Sizes maximise the post-trade Sharpe ratio under the ensemble return model, limited to ${S.tpMax} fund${S.tpMax > 1 ? 's' : ''}; tickets under ${F.money(Math.max(50, 0.05 * budget))} are dropped. Your rebalancing targets come first (funds below their band back to target, sleeves within their budget); trims need all three lenses against a holding, never touch a fund inside its rebalancing band, and never sell after a fall of more than 20% unless the fund is still more expensive than the world market. Shares use the latest price for funds you hold. Check trading costs and the exact listing in Trading 212 before ordering.</p>`, `${F.money(plan.B)} to deploy`)}
        <div class="stack">
          ${card('Robustness check', `<div class="tbl-wrap"><table><thead><tr><th class="l">Return model</th><th>Sharpe now</th><th>After</th><th></th></tr></thead><tbody>${[...MODELS3, 'ens'].map(m => { const k = m === 'ens' ? 'sharpe' : 'sharpe_' + m; const d2 = P1[k] - P0[k]; return `<tr><td class="l">${MODEL_NAME[m]}</td><td>${F.num(P0[k])}</td><td><b>${F.num(P1[k])}</b></td><td class="${tone(d2)}">${F.num(d2, 3, true)}</td></tr>`; }).join('')}</tbody></table></div><p class="note">A trade worth making improves Sharpe under every model, not only the average.</p>`)}
          ${(() => {
            const r12p = sum(A.w0.map((w, i) => w * A.X[i].r12)); const acts = [...plan.topups, ...plan.buys]; const tot = sum(acts.map(x => x.amount));
            const r12b = tot ? sum(acts.map(x => x.amount * x.c.x.r12)) / tot : NaN; const rho = A.momRho;
            const lab = rho <= -0.2 ? ['good', 'Contrarian-leaning'] : rho < 0.2 ? ['good', 'Momentum-neutral'] : ['warn', 'Momentum-leaning'];
            return card('Momentum check', `<div class="kv"><div>Scores vs last 12 months’ returns</div><div><b>${F.num(rho, 2, true)}</b> <span class="gap ${lab[0] === 'good' ? 'ok' : 'mid'}">${lab[1]}</span></div><div>What the plan buys returned (12m)</div><div>${F.pct(r12b, 0, true)}</div><div>Your portfolio returned (12m)</div><div>${F.pct(r12p, 0, true)}</div></div><p class="note">Rank correlation between each fund’s score and its last-12-month return. Near 0 or negative means the framework is not chasing winners. Momentum is ${S.qMom ? '<b>included</b>' : 'excluded'} from expected returns and the factor target; price history is used only for risk (volatility and correlation persist, past returns don’t).</p>`);
          })()}
          ${card('Factor loadings: now, after, target', chart('tp-f', 210))}
        </div>
      </div>
      <h2 class="sec">Where you stand: three lenses <span class="card-s" style="font-weight:400">your portfolio vs the resampled max-Sharpe target</span></h2>
      ${card('', `<div class="tbl-wrap"><table class="gaptbl"><thead><tr><th class="l">Lens · measure</th><th>Now</th><th>Target</th><th>After plan</th><th>Status</th><th class="l">To close the gap, look for</th></tr></thead><tbody>${gapRows}</tbody></table></div>
        <p class="note">Target = max-Sharpe portfolio averaged over the three return models and 6 block-bootstrap resamples of 3 years of weekly returns (Michaud resampling), long-only, max 35% per fund. Resampling smooths away estimation noise, which is what makes a target worth steering toward out of sample. Gap status in cross-sectional standard deviations: under 0.25 on target, 0.25–0.75 small, above 0.75 a real gap.</p>`)}
      <h2 class="sec">What to look for <span class="card-s" style="font-weight:400">the profile that raises Sharpe, backed by theory, your data and the target</span></h2>
      ${card('', `<div class="tbl-wrap"><table class="lookfor"><thead><tr><th class="l">Characteristic</th><th class="l">Look for</th><th class="l">Theory</th><th title="Average rank correlation between the characteristic (trailing 52 weeks) and the next 13 weeks’ realised alpha vs your portfolio">Your data (IC)</th><th>Target says</th><th>Evidence</th></tr></thead><tbody>${lookRows}</tbody></table></div>
          <p class="note"><b>Your data</b>: every 4 weeks, each characteristic is measured on the previous 52 weeks only, then ranked against the realised alpha versus your portfolio over the next 13 weeks (Spearman information coefficient), across ${ev.n} funds and ${ev.dates} dates. t-stats are corrected for the overlapping windows; |t| ≥ 2 counts as evidence. Fundamentals have no history in the data, so their direction rests on decades of published factor research.</p>`)}
      <div class="gap"></div>
      <div class="grid g-main">
        ${card('Out-of-sample evidence', chart('tp-ic', 300) + (sp ? `<div class="kv" style="margin-top:10px"><div>Quant screen: top 5 vs bottom 5</div><div class="${tone(ev.spreadMean)}"><b>${F.pct(ev.spreadMean, 1, true)}</b> a year, t ${F.num(sp.t, 1)}</div><div>Hit rate of the quant screen</div><div>${F.pct(ev.stats.alpha?.hit, 0)} of dates</div></div>` : ''), 'Information coefficient by characteristic, with 95% bands')}
        ${card('How to read the evidence', `<ul class="insights">
          <li><span class="badge good">✓</span><span><b>Strong</b>: theory, your own data (when significant) and the target portfolio point the same way. Screen for it.</span></li>
          <li><span class="badge warn">!</span><span><b>Mixed</b>: the sources disagree, usually because the target already has enough of it or your short history says otherwise. Don’t chase it; size small.</span></li>
          <li><span class="badge info">i</span><span><b>Weak evidence</b>: only one source has a view. Use it as a tie-breaker.</span></li>
          <li><span class="badge info">i</span><span>${ev.dates} rebalance dates over ~2 years is little data: an IC of 0.05–0.10 is typical for a real but small edge, and needs years to prove. Weight theory more than your data where they clash.</span></li></ul>`)}
      </div>
      <h2 class="sec">Candidate scorecard <span class="card-s" style="font-weight:400">every fund, ranked; highlighted rows are in the plan</span></h2>
      ${card('', `<div class="tbl-wrap"><table class="qport"><thead><tr><th class="l">Fund</th><th>Lenses</th><th title="Alpha vs your portfolio, ensemble model">Alpha</th><th title="Return models with positive alpha">Models</th><th title="Change in Sharpe if 10% of the portfolio moved into it">ΔSharpe @10%</th><th title="Correlation with your portfolio, weekly">Corr.</th><th title="Return over the last 12 months: shown for transparency, not used in the score">12m</th><th title="Factor lens fit">Factor fit</th><th title="Fundamental lens fit">Fund. fit</th><th>Score</th><th class="l">Reading</th></tr></thead><tbody>${scoreRows}</tbody></table></div>
        <p class="note">Score = 50% Sharpe contribution + 25% factor fit + 25% fundamental fit (each standardised across funds). The 12-month return is shown for transparency only; it is not an input. Fit = how far a 10% position moves your portfolio toward the target, in standard deviations along the gap direction. Lens chips: Q quant, F factor, V fundamental; green passes, red fails, grey no data. Look-through ROE and margins need at least 10% of a fund covered by its top-10 holdings.</p>`)}`;

    // charts
    plot('tp-f', [
      { type: 'bar', x: FKEYS.map(flab), y: FKEYS.map(k => P0[k]), name: 'Now', marker: { color: rgba(t.mut, 0.6), cornerradius: 3 }, hovertemplate: '%{x}: %{y:.2f}<extra>Now</extra>' },
      { type: 'bar', x: FKEYS.map(flab), y: FKEYS.map(k => P1[k]), name: 'After plan', marker: { color: t.s[0], cornerradius: 3 }, hovertemplate: '%{x}: %{y:.2f}<extra>After</extra>' },
      { type: 'scatter', mode: 'markers', x: FKEYS.map(flab), y: FKEYS.map(k => PT[k]), name: 'Target', marker: { symbol: 'line-ew-open', size: 26, color: t.gold, line: { width: 3, color: t.gold } }, hovertemplate: '%{x}: %{y:.2f}<extra>Target</extra>' },
    ], layout({ barmode: 'group', bargap: 0.3, showlegend: true, margin: { l: 8, r: 8, t: 4, b: 4 }, yaxis: { zeroline: true, zerolinecolor: t.axis }, xaxis: { tickfont: { size: 10 } } }));
    const evk = ['alpha', 'corr', 'vol', 'mom', ...FKEYS].filter(k => ev.stats[k]);
    const evl = { alpha: 'Ex-ante alpha', corr: 'Correlation', vol: 'Volatility', mom: 'Momentum 12–1' };
    plot('tp-ic', [{ type: 'bar', orientation: 'h', y: evk.map(k => evl[k] || flab(k) + ' loading'), x: evk.map(k => ev.stats[k].ic),
      error_x: { type: 'data', array: evk.map(k => (ok(ev.stats[k].t) && ev.stats[k].t !== 0 ? 1.96 * Math.abs(ev.stats[k].ic / ev.stats[k].t) : 0)), color: t.mut, thickness: 1.2, width: 4 },
      marker: { color: evk.map(k => (Math.abs(ev.stats[k].t) >= 2 ? (ev.stats[k].ic > 0 ? t.pos : t.divNeg) : rgba(t.mut, 0.6))), cornerradius: 3 },
      customdata: evk.map(k => [ev.stats[k].t, ev.stats[k].hit]), hovertemplate: '%{y}: IC %{x:.2f}, t %{customdata[0]:.1f}, positive on %{customdata[1]:.0%} of dates<extra></extra>' }],
    layout({ yaxis: { autorange: 'reversed', showgrid: false }, xaxis: { zeroline: true, zerolinecolor: t.axis, title: { text: 'information coefficient' } } }));
    // wiring
    const b = $('#tp-b', el); b.addEventListener('change', () => { S.tpBudget = Math.max(0, +b.value || 0); store.set('tpBudget', S.tpBudget); render(); });
    $$('[data-bud]', el).forEach(x => x.addEventListener('click', () => { S.tpBudget = +x.dataset.bud; store.set('tpBudget', S.tpBudget); render(); }));
    $('#tp-ask', el).addEventListener('click', () => agAsk('Review the trade plan currently shown in my Next-trades framework (it is in the framework snapshot). Are these the right trades this month? Check the buffer, test the proposed funds and the strongest alternatives with analyze_security, look at fundamentals and recent news, and tell me what you would change and why. Log each final idea.'));
    const bf = $('#tp-buf', el); bf.addEventListener('change', () => { S.bufMonths = clamp(Math.round(+bf.value || 0), 0, 36); store.set('bufMonths', S.bufMonths); S.tpBudget = null; store.set('tpBudget', null); render(); });
    bindSegs(el, { qMom: v => { S.qMom = !!v; store.set('qMom', S.qMom); render(); }, tpPolicy: v => { S.tpPolicy = !!v; store.set('tpPolicy', S.tpPolicy); render(); }, tpMode: v => { S.tpMode = v; store.set('tpMode', v); render(); }, tpMax: v => { S.tpMax = v; store.set('tpMax', v); render(); }, tpUni: v => { S.tpUni = v; store.set('tpUni', v); render(); } });
  }

  // ================================================================== tab
  const QVIEWS = [['plan', 'Next trades', qPlanView],['risk', 'Risk model', qRiskView], ['evt', 'Extreme tails', qEvtView], ['div', 'Diversification', qDivView], ['fund', 'Fundamentals', qFundView], ['opt', 'Optimiser', qOptView], ['mc', 'Projection', qMcView], ['skill', 'Skill or luck', qSkillView], ['crisis', 'Crisis replay', qCrisisView]];
  const quantNav = () => `<div class="qnav" role="tablist" aria-label="Quant sections">${QVIEWS.map(([k, l]) => `<button role="tab" aria-selected="${k === S.qView}" class="${k === S.qView ? 'on' : ''}" data-qv="${k}">${l}</button>`).join('')}</div>`;
  const bindQuantNav = el => $$('[data-qv]', el).forEach(b => b.addEventListener('click', () => { S.qView = b.dataset.qv; store.set('qView', S.qView); render(); }));
  function renderQuant(el) {
    if (!D.weekly || !D.weekly.dates || D.weekly.dates.length < 30) { el.innerHTML = card('Quant lab', '<p class="mut">Needs at least 30 weeks of price history.</p>'); return; }
    const v = QVIEWS.find(x => x[0] === S.qView) || QVIEWS[0];
    el.innerHTML = quantNav() + '<div id="qbody"></div>'; bindQuantNav(el);
    const nav = $('.qnav', el), on = $('.qnav .on', el); // keep the active section visible on narrow screens
    if (nav && on && nav.scrollWidth > nav.clientWidth) nav.scrollLeft = on.offsetLeft - (nav.clientWidth - on.offsetWidth) / 2;
    v[2]($('#qbody', el));
  }

