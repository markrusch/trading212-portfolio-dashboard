  // ================================================================== OVERVIEW and the parts drawn without Plotly
  // Inlined into app.js (inside its closure) by payload.asset. The hero chart and the holdings map are plain SVG/HTML,
  // so the first screen needs no chart library.

  // ---------------------------------------------------------------- tooltip that follows the pointer or the focus
  function tipShow(html, x, y) {
    const el = $('#tip'); el.innerHTML = html; el.hidden = false;
    const r = el.getBoundingClientRect(); const pad = 10;
    el.style.transform = `translate(${Math.round(Math.max(pad, Math.min(innerWidth - r.width - pad, x + 14)))}px, ${Math.round(y + 18 + r.height > innerHeight - pad ? y - r.height - 12 : y + 18)}px)`;
  }
  const tipHide = () => { const el = $('#tip'); if (el) el.hidden = true; };

  // ---------------------------------------------------------------- names
  const fullName = h => String(h.name || h.short || h.ticker).replace(/\s*\((Acc|Dist)\)\s*$/i, '');
  const brief = h => fullName(h).replace(/^(iShares|SPDR|HSBC|Xtrackers|Amundi|Invesco|L&G|Vanguard|VanEck|UBS|WisdomTree|Lyxor|Franklin)\s+(II\s+)?(Core\s+)?(?=\S)/i, '');

  // ---------------------------------------------------------------- what to do next: this month's plan, else the band rules
  function todo() {
    const pm = planModel();
    if (pm) return { month: pm.now.month, items: pm.now.items.filter(x => x.status === 'todo' || x.status === 'overdue' || x.status === 'part'), done: pm.now.items.filter(x => x.status === 'done').length, plan: true };
    const items = (D.rebalance || []).filter(r => r.status !== 'in band' && Math.abs(r.trade_value) >= 1)
      .map(r => ({ action: r.trade_value < 0 ? 'sell' : 'buy', name: r.name, ticker: r.ticker, amount: Math.abs(r.trade_value), note: `${F.pct(r.weight)} now, target ${F.pctT(r.target)}`, status: 'todo' }));
    return { month: iso(new Date()).slice(0, 7), items, done: 0, plan: false };
  }
  const ACT = { buy: '<span class="act buy">Buy</span>', sell: '<span class="act sell">Sell</span>', cash: '<span class="act">Keep</span>' };
  function nextCard() {
    const td = todo(); const shown = td.items.slice(0, 5);
    const rows = shown.map(x => {
      const h = D.holdings.find(q => q.ticker === x.ticker);
      return `<li${h ? ` data-sym="${esc(h.symbol)}" class="go" tabindex="0" role="button"` : ''}>${ACT[x.action] || ''}<div class="nx-n"><b>${esc(h ? fullName(h) : String(x.name).replace(/\s*\((Acc|Dist)\).*$/i, ''))}</b><span>${esc(x.note || '')}</span></div><div class="nx-a num">${x.amount ? F.money(x.amount) : 'rest'}${x.status === 'overdue' ? '<small class="neg">overdue</small>' : x.status === 'part' ? '<small>part done</small>' : ok(x.price) && x.amount && x.action !== 'cash' ? `<small>≈ ${F.num(x.amount / x.price, x.price > 50 ? 2 : 1)} sh.</small>` : ''}</div></li>`;
    }).join('');
    const more = td.items.length - shown.length;
    return card(td.items.length ? `Do next <span class="n-badge">${td.items.length}</span>` : 'Do next',
      `${rows ? `<ul class="nx">${rows}</ul>` : `<div class="all-done"><b>Nothing to do.</b> ${td.done ? `All ${td.done} trades for ${esc(F.monthLong(td.month))} are done.` : 'Every target is inside its band.'}</div>`}
       <a class="more" href="#trades">${more > 0 ? `${more} more · open` : 'Open'} the trade plan</a>`, esc(F.monthLong(td.month)), 'nx-card');
  }

  // ---------------------------------------------------------------- overview page
  function renderOverview(el) {
    const a = D.account; const t = T(); const hist = D.account_history; const inc = a.income_12m || {};
    const cell = (l, v, s, c = '') => `<div class="hk"><span>${l}</span><b class="${c}">${v}</b><small>${s}</small></div>`;
    const strip = [
      cell('Latest session', F.money(a.day_pl, 0, true), F.pct(a.day_ret, 2, true) + ' on holdings', toneM(a.day_pl)),
      cell('Total return', ok(a.twr) ? F.pct(a.twr, 1, true) : F.money(a.total_value - (a.net_deposits || 0), 0, true), ok(a.xirr) ? `${F.pct(a.xirr, 1)} a year on your money` : 'Value minus money in', tone(a.twr ?? 1)),
      cell('Unrealised', F.money(a.unrealized_pl, 0, true), `${F.pct(a.cost ? a.unrealized_pl / a.cost : NaN, 1, true)} on cost, realised ${F.money(a.realized_pl, 0, true)}`, toneM(a.unrealized_pl)),
      cell('Cash', F.money(a.cash), `${F.pct(a.cash / a.total_value, 0)} of the account`),
      cell('Income, 12 months', F.money((inc.interest || 0) + (inc.dividends || 0)), `Interest ${F.money(inc.interest)}, dividends ${F.money(inc.dividends)}`),
    ].join('');
    const sl = slice('holdings', '1Y'); const m1 = metrics(sl.r, sl.b, 0.95, 1); const rm = riskModel('3Y');
    const risk = m1 ? [
      kpi('Volatility', F.pct(m1.vol), `${esc(benchName())} ${F.pct(m1.volB)}`, '', 'sm'),
      kpi('1-day VaR 95%', F.money(m1.varH * a.invested), F.pct(m1.varH, 2) + ' of invested', '', 'sm'),
      kpi('Beta', F.num(m1.beta), `vs ${esc(benchName())}`, '', 'sm'),
      kpi('Max drawdown', F.pct(m1.mdd), `Now ${F.pct(m1.curDD)} from peak`, '', 'sm'),
      kpi('Sharpe', F.num(m1.sharpe), `Sortino ${F.num(m1.sortino)}`, '', 'sm'),
      kpi('Diversification', rm ? F.num(rm.divRatio) + '×' : '–', `Effective positions ${F.num(effectiveN(), 1)}`, '', 'sm'),
    ].join('') : '';
    const topC = D.country.filter(c => c.country !== 'Other').slice(0, 6).map(c => [c.country, c.weight]);
    const canRet = !!D.series.account && !!hist; if (!hist) S.heroMode = 'value'; else if (S.heroMode === 'return' && !canRet) S.heroMode = 'value';
    const pnl = S.ovView === 'pnl'; const lg = (c, l, line) => `<span><i style="background:${c}${line ? ';height:3px' : ''}"></i>${l}</span>`;

    el.innerHTML = `
      <section class="hero" aria-label="Account value over time">
        <div class="hero-top">
          <div class="hero-read">
            <div class="hero-lbl" id="hero-lbl">Account value</div>
            <div class="hero-num" id="hero-num">${F.money(a.total_value)}</div>
            <div class="hero-meta"><span class="chip" id="hero-c1"></span><span class="chip" id="hero-c2"></span><span class="hero-date" id="hero-date"></span></div>
          </div>
          <div class="hero-side">
            <div class="hero-ctl">${hist ? seg('heroMode', [['value', 'Value'], ['gain', 'Gain'], ...(canRet ? [['return', 'Return']] : [])], S.heroMode) : ''}${seg('ovRange', [['1M', '1M'], ['3M', '3M'], ['6M', '6M'], ['YTD', 'YTD'], ['1Y', '1Y'], ['MAX', 'All']], S.ovRange)}</div>
            <div class="hero-legend" id="hero-legend"></div>
          </div>
        </div>
        <div class="hero-chart" id="hero-wrap" tabindex="0" role="slider" aria-label="Account history. Arrow keys move through time" aria-valuemin="0" aria-valuenow="0"></div>
        <div class="hero-kpis">${strip}</div>
      </section>
      <div class="grid g-do">
        ${nextCard()}
        ${card('Worth knowing', `<ul class="insights">${insights().map(i => `<li><span class="badge ${i[0]}">${{ info: 'i', warn: '!', good: '✓', crit: '!' }[i[0]]}</span><span>${i[1]}</span></li>`).join('')}</ul>`)}
      </div>
      <div class="gap"></div>
      <div class="grid g-main">
        ${card('Holdings map', `<div class="tmap" id="ov-map"></div><div class="tscale" id="ov-scale"></div>`, seg('mapBy', MAP_BY.map(m => [m[0], m[1]]), S.mapBy), 'map-card')}
        ${card('<span id="mv-title">Biggest moves</span>', '<div class="movers" id="ov-movers"></div>')}
      </div>
      <div class="gap"></div>
      <div class="grid ${brokerList().length > 1 ? 'g-main' : ''}">
        ${card(pnl ? 'Profit and loss' : 'What the account is made of', `<div class="legend">${pnl
          ? lg(t.ink, 'Total gain', 1) + lg(t.s[1], 'Trading P/L', 1) + lg(t.s[2], 'Interest & dividends', 1) + lg(t.mut, 'Other (fees, FX)', 1)
          : lg(t.s[0], 'Holdings') + lg(t.s[2], 'Cash') + lg(t.ink2, 'Money in', 1) + lg(t.s[1], 'Trading P/L', 1)}<span><span style="color:${t.s[6]}">▲▼</span> CFD account in / out</span></div>${chart('ov-value', 300)}`,
          hist ? seg('ovView', [['value', 'Value'], ['pnl', 'Profit & loss']], S.ovView) : 'Daily snapshots')}
        ${brokerList().length > 1 ? brokersCompact() : ''}
      </div>
      <h2 class="sec">Risk at a glance <span class="card-s">current holdings, last 12 months</span></h2>
      <div class="kpis">${risk}</div>
      <div class="gap"></div>
      <div class="grid g2">
        ${card('Top countries', miniBars(topC), 'Looking through your funds')}
        ${card('Top sectors', miniBars(Object.entries(D.sector).slice(0, 6)), 'Looking through your funds')}
      </div>`;

    heroChart(); drawMap(); valueChart(hist, t);
    bindSegs(el, {
      heroMode: v => { S.heroMode = v; store.set('heroMode', v); heroChart(); },
      ovRange: v => { S.ovRange = v; store.set('ovRange', v); heroChart(); valueChart(hist, t); },
      mapBy: v => { S.mapBy = v; store.set('mapBy', v); drawMap(); },
      ovView: v => { S.ovView = v; store.set('ovView', v); render(); },
    });
    $$('[data-broker]', el).forEach(r => r.addEventListener('click', () => { S.hBroker = r.dataset.broker; S.hSearch = ''; location.hash = 'holdings'; }));
    // one listener per list: open a holding, and light up its tile while you point at it
    const hit = e => e.target.closest('[data-sym]');
    el.onclick = e => { const x = hit(e); if (x) openHolding(x.dataset.sym); };
    el.onkeydown = e => { const x = hit(e); if (x && x.tagName !== 'BUTTON' && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openHolding(x.dataset.sym); } };
    el.onpointerover = e => { const x = hit(e); const s = x && x.dataset.sym; $$('.tile', el).forEach(q => q.classList.toggle('lit', !!s && q.dataset.sym === s && !x.classList.contains('tile'))); };
  }

  function brokersCompact() {
    const L = brokerList(); const t = T(); const total = sum(L.map(b => b.value || 0)) || 1; const st = { ok: '', saved: 'positions of an earlier day', missing: 'sign-in needed', setup: 'not connected yet' };
    return card('Your money by broker', `<div class="bk-bar" aria-hidden="true">${L.map((b, i) => (b.value > 0 ? `<i style="flex:${b.value / total};background:${t.s[i]}"></i>` : '')).join('')}</div>
      ${L.map((b, i) => `<button class="bk" data-broker="${esc(b.name)}"><i style="background:${t.s[i]}"></i><span><b>${esc(b.name)}</b><small>${ok(b.value) ? `${D.holdings.filter(h => atBroker(h, b.name)).length} positions, ${F.money(b.cash)} cash` : ''}${st[b.status] ? `<em>${ok(b.value) ? ', ' : ''}${st[b.status]}</em>` : ''}</small></span><span class="bk-v num"><b>${ok(b.value) ? F.money(b.value) : '–'}</b><small>${ok(b.value) ? F.pct(b.value / total) : ''}</small></span></button>`).join('')}
      ${D.meta.new_money ? `<p class="note">New savings go to <b>${esc(D.meta.new_money)}</b>.</p>` : ''}`);
  }
  function valueChart(hist, t) {
    if (!hist) { plot('ov-value', [{ x: D.snapshots.map(s => s.date), y: D.snapshots.map(s => s.total_value), mode: 'lines+markers', line: { color: t.s[0], width: 2 }, marker: { size: 8 } }], layout({ yaxis: { tickprefix: '€', tickformat: ',.0f' } })); return; }
    const st = rangeStart(hist.dates[hist.dates.length - 1], S.ovRange); const i0 = Math.max(0, hist.dates.findIndex(d => d > st));
    const x = hist.dates.slice(i0); const sl = k => (hist[k] || []).slice(i0);
    // CFD account transfers as markers, placed on the line they move (net deposits / total gain)
    const cfd = (D.savings?.cfd || []).filter(c => c.date > st);
    const at = (k, d) => { const i = hist.dates.indexOf(d); return i >= 0 ? hist[k][i] : null; };
    const cfdTrace = (k, dir, off = 0) => {
      const p = cfd.filter(c => (dir > 0 ? c.amount > 0 : c.amount < 0));
      return p.length ? [{ x: p.map(c => c.date), y: p.map(c => { const v = at(k, c.date); return v === null ? null : v - off; }), mode: 'markers', name: dir > 0 ? 'From CFD account' : 'To CFD account',
        marker: { symbol: dir > 0 ? 'triangle-up' : 'triangle-down', size: 11, color: t.s[6], line: { color: t.card, width: 1.5 } },
        customdata: p.map(c => F.money(Math.abs(c.amount))), hovertemplate: `${dir > 0 ? 'From' : 'To'} CFD account %{customdata}<extra></extra>` }] : [];
    };
    const ln = (y, name, color, width, dash) => ({ x, y, name, mode: 'lines', line: { color, width, ...(dash ? { dash } : {}) }, hovertemplate: `%{y:,.0f}<extra>${name}</extra>` });
    if (S.ovView === 'pnl') {
      // the account history starts with a small unexplained balance (pre-API activity); start everything at zero
      const off = hist.total_gain[0] - hist.trading_pnl[0] - hist.income[0];
      const tg = sl('total_gain').map(v => v - off); const tp = sl('trading_pnl'), ic = sl('income');
      plot('ov-value', [ln(tg, 'Total gain', t.ink, 2.5), ln(tp, 'Trading P/L', t.s[1], 2), ln(ic, 'Interest & dividends', t.s[2], 2), ln(x.map((_, i) => tg[i] - tp[i] - ic[i]), 'Other (fees, FX)', t.mut, 1.2, 'dot'),
        ...cfdTrace('total_gain', 1, off), ...cfdTrace('total_gain', -1, off)], layout({ hovermode: 'x unified', yaxis: { tickprefix: '€', tickformat: ',.0f', zeroline: true, zerolinecolor: t.axis } }));
    } else {
      const area = (k, name, c, op) => ({ x, y: sl(k), name, stackgroup: 'v', line: { width: 0, color: c }, fillcolor: rgba(c, op), hovertemplate: `%{y:,.0f}<extra>${name}</extra>` });
      plot('ov-value', [area('invested', 'Holdings', t.s[0], 0.75), area('cash', 'Cash', t.s[2], 0.55), ln(sl('net_deposits'), 'Money in', t.ink2, 1.5, 'dot'), ln(sl('trading_pnl'), 'Trading P/L', t.s[1], 2),
        ...cfdTrace('net_deposits', 1), ...cfdTrace('net_deposits', -1)], layout({ hovermode: 'x unified', yaxis: { tickprefix: '€', tickformat: ',.0f' } }));
    }
  }

  // ---------------------------------------------------------------- hero: scrub through time, drag to measure a period
  const hero = { px: null, intro: false, num: null, ro: null };
  function heroData() {
    const hist = D.account_history; const mode = S.heroMode; const a = D.account;
    if (mode === 'return') {
      const s = slice('account', S.ovRange); if (s.r.length > 1) {
        const cum = r => { let w = 1; return r.map(x => (w *= 1 + x) - 1); };
        return { mode, dates: s.dates, y: cum(s.r), ref: cum(s.b), end: null };
      }
    }
    if (!hist) { const s = D.snapshots; return { mode: 'value', dates: s.map(x => x.date), y: s.map(x => x.total_value), ref: s.map(x => x.net_deposits), end: a.total_value }; }
    const st = rangeStart(hist.dates[hist.dates.length - 1], S.ovRange); const i0 = Math.max(0, hist.dates.findIndex(d => d > st));
    const dates = hist.dates.slice(i0), val = hist.value.slice(i0), dep = hist.net_deposits.slice(i0);
    return mode === 'gain' ? { mode, dates, y: val.map((v, i) => v - dep[i]), dep, ref: null, end: null } : { mode: 'value', dates, y: val, ref: dep, end: a.total_value };
  }
  const RANGE_TXT = { '1M': 'in the last month', '3M': 'in the last 3 months', '6M': 'in the last 6 months', YTD: 'this year', '1Y': 'in the last 12 months', MAX: 'since the start' };
  function countTo(el, to, fmt) { // the headline counts to its new value after a refresh
    const from = hero.num; hero.num = to; clearTimeout(el._cu); if (REDUCED || !ok(from) || from === to || Math.abs(to / from - 1) > 0.5) { el.textContent = fmt(to); return; }
    const t0 = performance.now(); el._run = t0;
    const step = now => { if (el._run !== t0) return; const p = Math.min(1, (now - t0) / 600), e = 1 - (1 - p) ** 3; el.textContent = fmt(from + (to - from) * e); if (p < 1) requestAnimationFrame(step); };
    requestAnimationFrame(step);
  }
  function heroChart() {
    const wrap = $('#hero-wrap'); if (!wrap) return;
    const h = heroData(); const n = h.dates.length; if (!n) return;
    const isPct = h.mode === 'return'; const fmt = v => (isPct ? F.pct(v, 1, true) : F.money(v, 0, h.mode === 'gain'));
    const num = $('#hero-num'), c1 = $('#hero-c1'), c2 = $('#hero-c2'), dt = $('#hero-date');
    $('#hero-lbl').textContent = { value: 'Account value', gain: 'Gain on the money you put in', return: 'Time-weighted return' }[h.mode];
    $('#hero-legend').innerHTML = { value: '<span class="k1">Value</span><span class="k2">Money you put in</span>', gain: '<span class="k1">Value minus money in</span>', return: `<span class="k1">Your account</span><span class="k2">${esc(benchName())}</span>` }[h.mode];
    const chip = (el, v, txt, eps) => { el.className = 'chip ' + (Math.abs(v) < eps ? '' : tone(v)); el.textContent = txt; el.hidden = !txt; };
    const gainAt = i => (h.mode === 'gain' ? h.y[i] : h.ref ? h.y[i] - h.ref[i] : 0);
    const read = (i, live) => { // what the panel says for one day
      num._run = 0; const last = i === n - 1; const v = last && !live && ok(h.end) ? h.end : h.y[i];
      if (last && !live && h.mode === 'value') countTo(num, v, fmt); else num.textContent = fmt(v);
      if (isPct) { const d = h.y[i] - h.ref[i]; chip(c1, d, `${F.num(d * 100, 1, true)} points vs ${benchName()}`, 5e-4); chip(c2, 0, '', 1); }
      else {
        const g = gainAt(i), d = g - gainAt(0);
        if (h.mode === 'value') chip(c1, g, `${F.money(g, 0, true)} vs money in`, 0.5); else chip(c1, g, `${F.pct(h.dep[i] ? g / h.dep[i] : NaN, 1, true)} of money in`, 0.5);
        chip(c2, d, i === 0 ? 'Start of this period' : `${F.money(d, 0, true)} gained ${last && !live ? RANGE_TXT[S.ovRange] || '' : 'since ' + F.date(h.dates[0])}`, 0.5);
      }
      dt.textContent = last && !live ? `Prices to ${F.date(D.meta.price_date)}` : F.date(h.dates[i]);
      wrap.setAttribute('aria-valuenow', i); wrap.setAttribute('aria-valuetext', `${F.date(h.dates[i])}: ${num.textContent}`);
    };
    const measure = (i, j) => { // what changed between two days
      if (i > j) [i, j] = [j, i]; num._run = 0;
      const days = Math.round((Date.parse(h.dates[j]) - Date.parse(h.dates[i])) / 864e5);
      if (isPct) { const r = (1 + h.y[j]) / (1 + h.y[i]) - 1, b = (1 + h.ref[j]) / (1 + h.ref[i]) - 1; num.textContent = F.pct(r, 1, true); chip(c1, r - b, `${F.num((r - b) * 100, 1, true)} points vs ${benchName()}`, 5e-4); chip(c2, 0, '', 1); }
      else { const g = gainAt(j) - gainAt(i); num.textContent = F.money(h.y[j] - h.y[i], 0, true); chip(c1, g, `${F.money(g, 0, true)} gained`, 0.5); if (h.mode === 'value') chip(c2, 0, `${F.money(h.ref[j] - h.ref[i], 0, true)} put in`, 1); else chip(c2, 0, '', 1); }
      dt.textContent = `${F.date(h.dates[i])} to ${F.date(h.dates[j])}, ${days} days`;
    };

    const ms = h.dates.map(d => Date.parse(d + 'T00:00:00Z')); let G = null;
    const draw = animate => {
      const w = wrap.clientWidth, H = wrap.clientHeight; if (!w || !H) return;
      const all = h.ref ? [...h.y, ...h.ref] : h.y; let lo = Math.min(...all.filter(ok)), hi = Math.max(...all.filter(ok));
      if (h.mode !== 'value') { lo = Math.min(lo, 0); hi = Math.max(hi, 0); } const pad = (hi - lo) * 0.09 || Math.abs(hi) * 0.05 || 1; lo -= pad; hi += pad;
      const top = 10, bot = H - 26, right = w - 14; const X = i => (ms[i] - ms[0]) / (ms[n - 1] - ms[0] || 1) * right, Y = v => bot - (v - lo) / (hi - lo) * (bot - top);
      const px = { a: h.y.map((v, i) => [X(i), Y(v)]), b: h.ref ? h.ref.map((v, i) => [X(i), Y(v)]) : null };
      const line = p => 'M' + p.map(q => q[0].toFixed(1) + ' ' + q[1].toFixed(1)).join('L'); const base = h.mode === 'value' ? bot : Y(0);
      const area = p => `${line(p)}L${p[p.length - 1][0].toFixed(1)} ${base.toFixed(1)}L${p[0][0].toFixed(1)} ${base.toFixed(1)}Z`;
      // gridlines at round numbers, month labels as many as fit
      const raw = (hi - lo) / 4, mag = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map(k => k * mag).find(k => k >= raw); let grid = '';
      for (let v = Math.ceil(lo / step) * step; v < hi; v += step) { const y = Y(v); if (y > top + 6 && y < bot - 6) grid += `<line x1="0" x2="${w}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" class="${Math.abs(v) < step / 1e6 && h.mode !== 'value' ? 'zero' : ''}"/><text x="14" y="${(y - 5).toFixed(1)}" class="yl">${isPct ? F.pct(v, step < 0.01 ? 1 : 0) : F.money(v)}</text>`; }
      const span = (ms[n - 1] - ms[0]) / 864e5; let xl = ''; let lastX = -99;
      h.dates.forEach((d, i) => { const first = span < 70 ? new Date(ms[i]).getUTCDay() === 1 : i > 0 && d.slice(0, 7) !== h.dates[i - 1].slice(0, 7); const x = X(i); if (!first || x - lastX < 84 || x < 40 || x > w - 50) return; lastX = x; xl += `<text x="${x.toFixed(1)}" y="${H - 8}" text-anchor="middle">${span < 70 ? F.date(d).slice(0, -5) : F.month(d.slice(0, 7))}</text>`; });
      wrap.innerHTML = `<svg class="hero-svg ${animate === 'intro' ? 'intro' : ''}" width="${w}" height="${H}" viewBox="0 0 ${w} ${H}" aria-hidden="true"><defs><linearGradient id="hg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--signal)" stop-opacity=".3"/><stop offset="1" stop-color="var(--signal)" stop-opacity="0"/></linearGradient></defs>
        <g class="grid-l">${grid}${xl}</g><rect class="band" y="0" height="${bot}" width="0" x="0"/><g class="plot-l"><path class="ar" fill="url(#hg)" d="${area(px.a)}"/>${px.b ? `<path class="rf" d="${line(px.b)}"/>` : ''}<path class="ln" d="${line(px.a)}"/></g>
        <line class="cur" y1="0" y2="${bot}" x1="0" x2="0"/><circle class="end" r="5" cx="${px.a[n - 1][0]}" cy="${px.a[n - 1][1]}"/><circle class="dot" r="6"/></svg>`;
      const svg = wrap.firstChild; G = { px, X, right, svg, band: svg.querySelector('.band'), cur: svg.querySelector('.cur'), dot: svg.querySelector('.dot') };
      // the old line bends into the new one
      if (animate === 'morph' && hero.px && !REDUCED) {
        const N = 140; const res = (p, W) => Array.from({ length: N }, (_, k) => { const x = k / (N - 1) * W; let lo2 = 0, hi2 = p.length - 1; while (hi2 - lo2 > 1) { const m = (lo2 + hi2) >> 1; if (p[m][0] <= x) lo2 = m; else hi2 = m; } const [x0, y0] = p[lo2], [x1, y1] = p[hi2]; return [x, x1 > x0 ? y0 + (y1 - y0) * Math.min(1, Math.max(0, (x - x0) / (x1 - x0))) : y0]; });
        const el = { ln: svg.querySelector('.ln'), rf: svg.querySelector('.rf'), ar: svg.querySelector('.ar') }; const A0 = res(hero.px.a, right), A1 = res(px.a, right); const B0 = px.b && res(hero.px.b || hero.px.a, right), B1 = px.b && res(px.b, right);
        const t0 = performance.now(); const mix = (p, q, e) => p.map((v, k) => [v[0], v[1] + (q[k][1] - v[1]) * e]);
        const tick = now => { if (!svg.isConnected) return; const p = Math.min(1, Math.max(0, (now - t0) / 420)), e = 1 - (1 - p) ** 3;
          if (p >= 1) { el.ln.setAttribute('d', line(px.a)); el.ar.setAttribute('d', area(px.a)); if (el.rf) el.rf.setAttribute('d', line(px.b)); return; }
          const m = mix(A0, A1, e); el.ln.setAttribute('d', line(m)); el.ar.setAttribute('d', area(m)); if (el.rf) el.rf.setAttribute('d', line(mix(B0, B1, e))); requestAnimationFrame(tick); };
        tick(t0);
      }
      hero.px = px;
    };
    wrap.setAttribute('aria-valuemax', n - 1);
    draw(hero.px ? (hero.live === wrap ? 'morph' : '') : REDUCED ? '' : 'intro'); hero.live = wrap; read(n - 1, false);

    let anchor = null, pinned = false, at = n - 1;
    const mark = i => { const [x, y] = G.px.a[i]; G.cur.setAttribute('x1', x); G.cur.setAttribute('x2', x); G.dot.setAttribute('cx', x); G.dot.setAttribute('cy', y); G.svg.classList.add('on'); };
    const clear = () => { anchor = null; pinned = false; at = n - 1; if (G) { G.svg.classList.remove('on', 'meas'); } read(n - 1, false); };
    const idx = e => { const x = (e.clientX - wrap.getBoundingClientRect().left) / G.right * (ms[n - 1] - ms[0]) + ms[0]; let a2 = 0, b2 = n - 1; while (b2 - a2 > 1) { const m = (a2 + b2) >> 1; if (ms[m] < x) a2 = m; else b2 = m; } return x - ms[a2] <= ms[b2] - x ? a2 : b2; };
    const span = (i, j) => { const x0 = G.px.a[Math.min(i, j)][0], x1 = G.px.a[Math.max(i, j)][0]; G.band.setAttribute('x', x0); G.band.setAttribute('width', x1 - x0); G.svg.classList.add('meas'); mark(j); measure(i, j); };
    wrap.onpointerdown = e => { if (!G) return; const i = idx(e); if (pinned) clear(); if (e.pointerType === 'touch') { mark(i); read(i, true); return; } e.preventDefault(); wrap.focus({ preventScroll: true }); anchor = i; wrap.setPointerCapture(e.pointerId); };
    wrap.onpointermove = e => { if (!G || pinned) return; const i = idx(e); at = i; if (anchor !== null && Math.abs(i - anchor) > 1) span(anchor, i); else { G.svg.classList.remove('meas'); mark(i); read(i, true); } };
    wrap.onpointerup = e => { if (anchor !== null && Math.abs(idx(e) - anchor) > 1) pinned = true; anchor = null; };
    wrap.onpointerleave = () => { if (!pinned && anchor === null) clear(); };
    wrap.onpointercancel = clear; wrap.onblur = () => { if (pinned) clear(); };
    wrap.onkeydown = e => { const k = { ArrowLeft: -1, ArrowRight: 1, PageUp: -21, PageDown: 21 }[e.key]; const to = e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : k ? Math.max(0, Math.min(n - 1, at + k * (e.shiftKey ? 5 : 1))) : null; if (to === null) return; e.preventDefault(); pinned = false; G.svg.classList.remove('meas'); at = to; mark(to); read(to, to !== n - 1); };
    if (hero.ro) hero.ro.disconnect(); let w0 = wrap.clientWidth;
    hero.ro = new ResizeObserver(() => { if (wrap.clientWidth && wrap.clientWidth !== w0) { w0 = wrap.clientWidth; draw(''); } }); hero.ro.observe(wrap);
  }

  // ---------------------------------------------------------------- holdings map: size is value, colour is the move you pick
  const MAP_BY = [['day_ret', 'Session', 'latest session'], ['ret_1m', '1M', 'last month'], ['ret_ytd', 'YTD', 'this year'], ['ret_1y', '1Y', 'last 12 months'], ['pnl_pct', 'Your P/L', 'since you bought']];
  function squarify(items, W, H) { // Bruls, Huizing & van Wijk: rows with tiles as square as possible
    const tot = sum(items.map(i => i.v)); const out = []; let x = 0, y = 0, w = W, h = H; let row = [], rest = items.map(i => ({ ...i, a: i.v / tot * W * H }));
    const worst = (r, s) => { const S2 = sum(r.map(q => q.a)); return Math.max(...r.map(q => Math.max(s * s * q.a / (S2 * S2), S2 * S2 / (s * s * q.a)))); };
    const lay = () => { const S2 = sum(row.map(q => q.a)); if (w >= h) { const cw = S2 / h; let yy = y; row.forEach(q => { const hh = q.a / cw; out.push({ ...q, x, y: yy, w: cw, h: hh }); yy += hh; }); x += cw; w -= cw; } else { const ch = S2 / w; let xx = x; row.forEach(q => { const ww = q.a / ch; out.push({ ...q, x: xx, y, w: ww, h: ch }); xx += ww; }); y += ch; h -= ch; } row = []; };
    while (rest.length) { const s = Math.min(w, h); if (!row.length || worst([...row, rest[0]], s) <= worst(row, s)) row.push(rest.shift()); else lay(); }
    if (row.length) lay(); return out;
  }
  let mapRO = null;
  function drawMap() {
    const box = $('#ov-map'); if (!box) return; const by = MAP_BY.find(m => m[0] === S.mapBy) || MAP_BY[0]; const k = by[0];
    const hs = [...D.holdings].filter(h => h.value > 0).sort((a, b) => b.value - a.value); if (!hs.length) { box.innerHTML = '<p class="mut">No holdings yet.</p>'; return; }
    const abs = hs.map(h => Math.abs(h[k])).filter(ok); const cap = Math.max(k === 'day_ret' ? 0.01 : 0.05, abs.length ? quantile(abs, 0.85) : 0);
    const paint = (el, h) => { const v = h[k]; const p = ok(v) ? Math.min(1, Math.abs(v) / cap) : 0; const pc = Math.abs(v) < 5e-5 ? 0 : 10 + p * 80;
      el.style.setProperty('--p', pc.toFixed(0) + '%'); el.style.setProperty('--c', v < 0 ? 'var(--div-neg)' : 'var(--div-pos)'); el.classList.toggle('deep', pc > (darkNow() ? 40 : 62)); el.querySelector('span').textContent = F.pct(v, k === 'day_ret' ? 2 : 1, true); };
    if (box.dataset.gen !== String(dataVer) || !box.children.length) {
      box.dataset.gen = dataVer; box.innerHTML = hs.map(h => `<button class="tile" data-sym="${esc(h.symbol || h.ticker)}" aria-label="${esc(fullName(h))}"><b>${esc(brief(h))}</b><span></span></button>`).join('');
      const place = () => { const W = box.clientWidth, H = box.clientHeight; if (!W) return; const L = squarify(hs.map((h, i) => ({ i, v: h.value })), W, H);
        L.forEach(q => { const el = box.children[q.i]; Object.assign(el.style, { left: q.x.toFixed(1) + 'px', top: q.y.toFixed(1) + 'px', width: (q.w - 3).toFixed(1) + 'px', height: (q.h - 3).toFixed(1) + 'px' }); const mini = q.w < 78 || q.h < 46; el.classList.toggle('mini', mini); el.firstChild.textContent = mini ? brief(hs[q.i]).replace(/^(MSCI|Core)\s+/, '') : brief(hs[q.i]); el.classList.toggle('big', q.w > 170 && q.h > 110); }); };
      place(); if (mapRO) mapRO.disconnect(); mapRO = new ResizeObserver(place); mapRO.observe(box);
      box.onpointermove = e => { const el = e.target.closest('.tile'); if (!el) { tipHide(); return; } const h = holdingBySym(el.dataset.sym) || D.holdings.find(x => x.ticker === el.dataset.sym); if (!h || e.pointerType === 'touch') return;
        tipShow(`<b>${esc(fullName(h))}</b><div class="kv"><div>Value</div><div class="num">${F.money(h.value)}, ${F.pct(h.weight)}</div>${MAP_BY.map(m => `<div>${m[1]}</div><div class="num ${tone(h[m[0]])}">${F.pct(h[m[0]], m[0] === 'day_ret' ? 2 : 1, true)}</div>`).join('')}</div>`, e.clientX, e.clientY); };
      box.onpointerleave = tipHide;
    }
    hs.forEach((h, i) => paint(box.children[i], h));
    $('#ov-scale').innerHTML = `<span>${F.pct(-cap, 1)}</span><i></i><span>${F.pct(cap, 1, true)}</span><em>Size is value, colour is the ${by[2] === 'since you bought' ? 'result since you bought' : 'move over the ' + by[2].replace('this year', 'year so far')}</em>`;
    // the list next to it follows the same choice
    const mv = hs.filter(h => ok(h[k]) && Math.abs(h[k]) >= 5e-5).sort((a, b) => b[k] - a[k]); const pick = mv.length > 8 ? [...mv.slice(0, 4), ...mv.slice(-4)] : mv; const mx = Math.max(1e-9, ...pick.map(h => Math.abs(h[k])));
    const eur = { day_ret: 'day_pl', pnl_pct: 'pnl' }[k];
    $('#mv-title').textContent = `Biggest moves, ${by[2]}`;
    $('#ov-movers').innerHTML = pick.map(h => `<div class="mover" data-sym="${esc(h.symbol || h.ticker)}" tabindex="0" role="button"><div class="mv-n"><b>${esc(brief(h))}</b><span>${eur ? F.money(h[eur], 0, true) : F.pct(h.weight) + ' of holdings'}</span></div><div class="mv-b"><i class="${h[k] < 0 ? 'n' : 'p'}" style="width:${(Math.abs(h[k]) / mx * 50).toFixed(1)}%"></i></div><div class="num ${tone(h[k])}">${F.pct(h[k], k === 'day_ret' ? 2 : 1, true)}</div></div>`).join('') || '<p class="mut">No moves in this period.</p>';
  }

  // ---------------------------------------------------------------- quant maths in a background thread
  // A worker loads this same script with a stand-in for the page, runs the section's own code and sends back the cached
  // results (plain numbers). The page then draws from the cache. If a worker is not available, it computes here as before.
  const WARM_KEYS = /^(rt|tpev|opt|mc|boot|evt)\|/;
  const qw = { w: null, ready: new Set(), wait: new Map(), text: null, dead: false };
  const quantKey = v => v + '|' + benchName() + '|' + JSON.stringify(Object.entries(S).filter(([k]) => /^(q|mc|tp|evt|buf|sav|lab)/.test(k) && k !== 'qView'));
  function quantBoot(text) { // new data: throw away old results and warm up again when the page is quiet
    qw.ready.clear(); qw.wait.forEach(f => f()); qw.wait.clear(); qw.text = text;
    if (qw.dead || typeof Worker === 'undefined') return;
    try {
      if (qw.w) qw.w.terminate();
      qw.w = new Worker(LIVE ? SCRIPT_URL : URL.createObjectURL(new Blob([SCRIPT_TEXT], { type: 'text/javascript' })));
      qw.w.onmessage = e => { const m = e.data; if (m.k) { if (!QC.has(m.k)) QC.set(m.k, m.v); return; } qw.ready.add(m.done); const f = qw.wait.get(m.done); qw.wait.delete(m.done); if (f) f(); };
      qw.w.onerror = () => { qw.dead = true; qw.w = null; qw.wait.forEach(f => f()); qw.wait.clear(); };
      qw.w.postMessage({ text });
      const views = [S.qView, ...QVIEWS.map(v => v[0]).filter(v => v !== S.qView)];
      views.forEach(v => quantAsk(v)); // queued in the worker; costs the page nothing
    } catch (e) { qw.dead = true; qw.w = null; }
  }
  function quantAsk(v) { const key = quantKey(v); if (!qw.ready.has(key) && !(qw.asked = qw.asked || new Set()).has(key + dataVer)) { qw.asked.add(key + dataVer); qw.w.postMessage({ view: v, key, S: { ...S, qView: v } }); } return key; }
  function quantPending(v) { // a promise while the section is still being computed, or null when it can be drawn now
    if (!qw.w || qw.dead) return null; const key = quantKey(v); if (qw.ready.has(key)) return null;
    quantAsk(v); return new Promise(res => { const prev = qw.wait.get(key); qw.wait.set(key, () => { if (prev) prev(); res(); }); setTimeout(() => { qw.ready.add(key); res(); }, 5000); });
  }
  function workerMain() {
    const sent = new Set();
    self.onmessage = e => {
      const m = e.data; if (m.text) { D = JSON.parse(m.text); CCY = D.meta.base || 'EUR'; QC.clear(); sent.clear(); return; }
      Object.assign(S, m.S);
      try { QVIEWS.find(x => x[0] === m.view)[2](document); } catch (err) { /* the page computes it itself and shows any error */ }
      for (const [k, v] of QC) if (WARM_KEYS.test(k) && !sent.has(k)) { sent.add(k); try { self.postMessage({ k, v }); } catch (err) { /* not transferable */ } }
      self.postMessage({ done: m.key });
    };
  }
