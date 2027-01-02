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
    const w = wealth(); const canNet = w.linked && !!BK.history && !!hist; if (S.heroMode === 'net' && !canNet) S.heroMode = 'value';
    const strip = [
      ...(w.linked ? [cell('Bank accounts', F.money(w.bank), `${plural(w.banks.length, 'account')}, ${ofAll(w.bank, w)} of total`), cell('Investments', F.money(w.inv), `${plural(w.brokers.length, 'account')}, ${ofAll(w.inv, w)} of total`), cell('All cash', F.money(w.cash), `${F.money(w.bcash)} of it at your brokers`)] : []),
      cell('Latest session', F.money(a.day_pl, 0, true), F.pct(a.day_ret, 2, true) + ' on holdings', toneM(a.day_pl)),
      cell('Total return', ok(a.twr) ? F.pct(a.twr, 1, true) : F.money(a.total_value - (a.net_deposits || 0), 0, true), ok(a.xirr) ? `${F.pct(a.xirr, 1)} a year on your money` : 'Value minus money in', tone(a.twr ?? 1)),
      cell('Unrealised', F.money(a.unrealized_pl, 0, true), `${F.pct(a.cost ? a.unrealized_pl / a.cost : NaN, 1, true)} on cost, realised ${F.money(a.realized_pl, 0, true)}`, toneM(a.unrealized_pl)),
      ...(w.linked ? [] : [cell('Cash', F.money(a.cash), `${F.pct(a.cash / a.total_value, 0)} of the account`),
      cell('Income, 12 months', F.money((inc.interest || 0) + (inc.dividends || 0)), `Interest ${F.money(inc.interest)}, dividends ${F.money(inc.dividends)}`)]),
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
            <div class="hero-num" id="hero-num">${F.money(S.heroMode === 'net' ? w.net : a.total_value)}</div>
            <div class="hero-meta"><span class="chip" id="hero-c1"></span><span class="chip" id="hero-c2"></span><span class="hero-date" id="hero-date"></span></div>
          </div>
          <div class="hero-side">
            <div class="hero-ctl">${hist ? seg('heroMode', [...(canNet ? [['net', 'All money']] : []), ['value', canNet ? 'Investments' : 'Value'], ['gain', 'Gain'], ...(canRet ? [['return', 'Return']] : [])], S.heroMode) : ''}${seg('ovRange', [['1M', '1M'], ['3M', '3M'], ['6M', '6M'], ['YTD', 'YTD'], ['1Y', '1Y'], ['MAX', 'All']], S.ovRange)}</div>
            <div class="hero-legend" id="hero-legend"></div>
          </div>
        </div>
        <div class="hero-chart" id="hero-wrap" tabindex="0" role="slider" aria-label="Account history. Arrow keys move through time" aria-valuemin="0" aria-valuenow="0"></div>
        <div class="hero-kpis ${w.linked ? 'six' : ''}">${strip}</div>
      </section>
      <div class="grid g-do">
        ${w.linked ? `<div class="stack">${accountsCard(false)}${flowCard(6)}</div><div class="stack">` : ''}${nextCard()}
        ${card('Worth knowing', `<ul class="insights">${insights().map(i => `<li><span class="badge ${i[0]}">${{ info: 'i', warn: '!', good: '✓', crit: '!' }[i[0]]}</span><span>${i[1]}</span></li>`).join('')}</ul>`)}${w.linked ? '</div>' : ''}
      </div>
      <div class="gap"></div>
      <div class="grid g-main">
        ${card('Holdings map', `<div class="tmap" id="ov-map"></div><div class="tscale" id="ov-scale"></div>`, seg('mapBy', MAP_BY.map(m => [m[0], m[1]]), S.mapBy), 'map-card')}
        ${card('<span id="mv-title">Biggest moves</span>', '<div class="movers" id="ov-movers"></div>')}
      </div>
      <div class="gap"></div>
      <div class="grid ${!w.linked && brokerList().length > 1 ? 'g-main' : ''}">
        ${card(pnl ? 'Profit and loss' : 'What your investment accounts are made of', `<div class="legend">${pnl
          ? lg(t.ink, 'Total gain', 1) + lg(t.s[1], 'Trading P/L', 1) + lg(t.s[2], 'Interest & dividends', 1) + lg(t.mut, 'Other (fees, FX)', 1)
          : lg(t.s[0], 'Holdings') + lg(t.s[2], 'Cash') + lg(t.ink2, 'Money in', 1) + lg(t.s[1], 'Trading P/L', 1)}<span><span style="color:${t.s[6]}">▲▼</span> CFD account in / out</span></div>${chart('ov-value', 300)}`,
          hist ? seg('ovView', [['value', 'Value'], ['pnl', 'Profit & loss']], S.ovView) : 'Daily snapshots')}
        ${!w.linked && brokerList().length > 1 ? brokersCompact() : ''}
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
      heroMode: v => { S.heroMode = v; store.set('heroView', v); heroChart(); },
      ovRange: v => { S.ovRange = v; store.set('ovRange', v); heroChart(); valueChart(hist, t); },
      mapBy: v => { S.mapBy = v; store.set('mapBy', v); drawMap(); },
      ovView: v => { S.ovView = v; store.set('ovView', v); render(); },
    });
    bindAccounts(el);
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
    if (mode === 'net' && BK && BK.history) { // the banks' days next to the brokers' trading days
      const b = BK.history; const t0 = Date.parse(b.from + 'T00:00:00Z'); const k0 = Math.max(0, dates.findIndex(d => d >= b.from)); const past = dates.length && dates[dates.length - 1] >= b.from;
      const ds = past ? dates.slice(k0) : dates.slice(-1), v = past ? val.slice(k0) : val.slice(-1), p = past ? dep.slice(k0) : dep.slice(-1); const n1 = ds.length - 1;
      const bankAt = d => b.values[Math.max(0, Math.min(b.values.length - 1, Math.round((Date.parse(d + 'T00:00:00Z') - t0) / 864e5)))];
      const out = (D.brokers || []).filter(x => x.in_history === false && ok(x.value)); const W0 = wealth(), flat = sum(out.map(x => x.value)) + W0.plus - W0.debt; // what has no usable past is drawn level
      const gain = v.map((x, i) => x - p[i]); const y = v.map((x, i) => x + flat + bankAt(ds[i])); y[n1] = wealth().net; gain[n1] = gainNow();
      return { mode, dates: ds, y, ref: v.map(x => x + flat - W0.plus + W0.debt), gain, end: wealth().net, late: k0 > 0, level: [...b.level, ...out.map(x => x.name), ...(W0.plus || W0.debt ? ['your other amounts'] : [])] };
    }
    return mode === 'gain' ? { mode, dates, y: val.map((v, i) => (i === val.length - 1 ? gainNow() : v - dep[i])), dep, ref: null, end: null } : { mode: 'value', dates, y: val, ref: dep, end: a.total_value };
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
    $('#hero-lbl').textContent = { net: 'All your money', value: BK && BK.linked ? 'Your investment accounts' : 'Account value', gain: 'Gain on the money you put in', return: 'Time-weighted return' }[h.mode];
    $('#hero-legend').innerHTML = { net: '<span class="k1">All accounts</span><span class="k2">Of which investments</span>', value: '<span class="k1">Value</span><span class="k2">Money you put in</span>', gain: '<span class="k1">Value minus money in</span>', return: `<span class="k1">Your account</span><span class="k2">${esc(benchName())}</span>` }[h.mode];
    const chip = (el, v, txt, eps) => { el.className = 'chip ' + (Math.abs(v) < eps ? '' : tone(v)); el.textContent = txt; el.hidden = !txt; };
    const saved = x => (x < -0.5 ? `${F.money(-x)} taken from savings` : `${F.money(x, 0, true)} saved`);
    const gainAt = i => (h.mode === 'net' ? h.gain[i] : h.mode === 'gain' ? h.y[i] : h.ref ? h.y[i] - h.ref[i] : 0);
    const read = (i, live) => { // what the panel says for one day
      num._run = 0; const last = i === n - 1; const v = last && !live && ok(h.end) ? h.end : h.y[i];
      if (last && !live && (h.mode === 'value' || h.mode === 'net')) countTo(num, v, fmt); else num.textContent = fmt(v);
      if (isPct) { const d = h.y[i] - h.ref[i]; chip(c1, d, `${F.num(d * 100, 1, true)} points vs ${benchName()}`, 5e-4); chip(c2, 0, '', 1); }
      else if (h.mode === 'net') {
        const d = h.y[i] - h.y[0], g = h.gain[i] - h.gain[0]; const since = last && !live && !h.late ? RANGE_TXT[S.ovRange] || '' : 'since ' + F.date(h.dates[0]);
        chip(c1, d, i === 0 ? 'Start of this period' : `${F.money(d, 0, true)} ${since}`, 0.5); chip(c2, 0, i === 0 ? '' : `${F.money(g, 0, true)} from investing, ${saved(d - g)}`, 1);
      } else {
        const g = last && !live && ok(h.end) ? gainNow() : gainAt(i), d = g - gainAt(0);
        if (h.mode === 'value') chip(c1, g, `${F.money(g, 0, true)} vs money in`, 0.5); else chip(c1, g, `${F.pct(h.dep[i] ? g / h.dep[i] : NaN, 1, true)} of money in`, 0.5);
        chip(c2, d, i === 0 ? 'Start of this period' : `${F.money(d, 0, true)} gained ${last && !live ? RANGE_TXT[S.ovRange] || '' : 'since ' + F.date(h.dates[0])}`, 0.5);
      }
      dt.textContent = last && !live ? `Prices to ${F.date(D.meta.price_date)}${h.level && h.level.length ? `. The past of ${h.level.join(' and ')} is not known and drawn level` : ''}` : F.date(h.dates[i]);
      wrap.setAttribute('aria-valuenow', i); wrap.setAttribute('aria-valuetext', `${F.date(h.dates[i])}: ${num.textContent}`);
    };
    const measure = (i, j) => { // what changed between two days
      if (i > j) [i, j] = [j, i]; num._run = 0;
      const days = Math.round((Date.parse(h.dates[j]) - Date.parse(h.dates[i])) / 864e5);
      if (isPct) { const r = (1 + h.y[j]) / (1 + h.y[i]) - 1, b = (1 + h.ref[j]) / (1 + h.ref[i]) - 1; num.textContent = F.pct(r, 1, true); chip(c1, r - b, `${F.num((r - b) * 100, 1, true)} points vs ${benchName()}`, 5e-4); chip(c2, 0, '', 1); }
      else { const g = gainAt(j) - gainAt(i); num.textContent = F.money(h.y[j] - h.y[i], 0, true); chip(c1, g, `${F.money(g, 0, true)} ${h.mode === 'net' ? 'from investing' : 'gained'}`, 0.5); if (h.mode === 'net') chip(c2, 0, saved(h.y[j] - h.y[i] - g), 1); else if (h.mode === 'value') chip(c2, 0, `${F.money(h.ref[j] - h.ref[i], 0, true)} put in`, 1); else chip(c2, 0, '', 1); }
      dt.textContent = `${F.date(h.dates[i])} to ${F.date(h.dates[j])}, ${days} days`;
    };

    const ms = h.dates.map(d => Date.parse(d + 'T00:00:00Z')); let G = null;
    const draw = animate => {
      const w = wrap.clientWidth, H = wrap.clientHeight; if (!w || !H) return;
      const all = h.ref ? [...h.y, ...h.ref] : h.y; let lo = Math.min(...all.filter(ok)), hi = Math.max(...all.filter(ok));
      const level = h.mode === 'value' || h.mode === 'net'; if (!level) { lo = Math.min(lo, 0); hi = Math.max(hi, 0); } const pad = (hi - lo) * 0.09 || Math.abs(hi) * 0.05 || 1; lo -= pad; hi += pad;
      const top = 10, bot = H - 26, right = w - 14; const X = i => (ms[i] - ms[0]) / (ms[n - 1] - ms[0] || 1) * right, Y = v => bot - (v - lo) / (hi - lo) * (bot - top);
      const px = { a: h.y.map((v, i) => [X(i), Y(v)]), b: h.ref ? h.ref.map((v, i) => [X(i), Y(v)]) : null };
      const line = p => 'M' + p.map(q => q[0].toFixed(1) + ' ' + q[1].toFixed(1)).join('L'); const base = level ? bot : Y(0);
      const area = p => `${line(p)}L${p[p.length - 1][0].toFixed(1)} ${base.toFixed(1)}L${p[0][0].toFixed(1)} ${base.toFixed(1)}Z`;
      // gridlines at round numbers, month labels as many as fit
      const raw = (hi - lo) / 4, mag = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map(k => k * mag).find(k => k >= raw); let grid = '';
      for (let v = Math.ceil(lo / step) * step; v < hi; v += step) { const y = Y(v); if (y > top + 6 && y < bot - 6) grid += `<line x1="0" x2="${w}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" class="${Math.abs(v) < step / 1e6 && !level ? 'zero' : ''}"/><text x="14" y="${(y - 5).toFixed(1)}" class="yl">${isPct ? F.pct(v, step < 0.01 ? 1 : 0) : F.money(v)}</text>`; }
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

  // ================================================================== ALL YOUR MONEY: banks and brokers together
  // Everything here reads BK, which stays in this page: it is never put in D, because the research agent, the daily email and the saved file are built from that.

  // one picture of everything you own, used by every page
  function wealth() {
    const a = D.account; const linked = !!(BK && BK.linked); const banks = linked ? BK.accounts : []; const brokers = brokerList().filter(b => b.status !== 'setup');
    const bank = linked ? BK.total : 0; const inv = a.total_value, bcash = a.cash, hold = a.invested, other = inv - bcash - hold; // other: on its way, such as card payments and orders not booked yet
    const more = (linked && BK.other) || [], own = more.filter(x => x.counts), plus = sum(own.filter(x => x.value > 0).map(x => x.value)), debt = -sum(own.filter(x => x.value < 0).map(x => x.value));
    const gaps = [...banks.filter(x => !ok(x.value)).map(x => x.label), ...brokers.filter(x => !ok(x.value)).map(x => x.name)];
    return { linked, banks, brokers, bank, inv, bcash, hold, other: Math.abs(other) < 1 ? 0 : other, cash: bank + bcash, more, plus, debt, all: bank + inv + plus, net: bank + inv + plus - debt, gaps }; // all: before debts
  }
  const ofAll = (x, w) => F.pct(w.all > 0 ? x / w.all : NaN, x / w.all < 0.095 ? 1 : 0);

  const gainNow = () => { const a = D.account, h = D.account_history; return a.total_value - (ok(a.net_deposits) ? a.net_deposits : h.net_deposits[h.net_deposits.length - 1]); };

  // money in and out per month over every account. Payments between your own accounts and to your Trading 212 card are left out
  // of the bank figures already, so the card's spending can be added without counting anything twice
  function flows() {
    if (!BK || !BK.linked) return null; const sv = D.savings; const cur = iso(new Date()).slice(0, 7);
    const months = BK.months.map(m => { const i = sv ? sv.months.indexOf(m.month) : -1; const at = k => (i >= 0 && sv[k] ? sv[k][i] || 0 : 0);
      const card = Math.max(0, at('spending') - at('refunds') - at('cashback')); return { month: m.month, in: m.in, bank: m.out, card, out: m.out + card, full: m.full, cur: m.month === cur, buckets: m.buckets, i }; });
    const full = months.filter(m => m.full).slice(-12); const avg = k => (full.length ? sum(full.map(m => m[k])) / full.length : NaN);
    return { months, full, in: avg('in'), out: avg('out'), bank: avg('bank'), card: avg('card') };
  }

  // ---------------------------------------------------------------- the bar and its parts
  const PARTS = w => [['hold', 'Invested', w.hold, '--s1'], ['bcash', 'Cash at brokers', w.bcash, '--s4'], ...(w.other ? [['other', 'Not booked yet', w.other, '--s6']] : []), ...(w.linked ? [['bank', 'Bank accounts', w.bank, '--s3']] : []), ...(w.plus ? [['plus', 'Other amounts', w.plus, '--s7']] : [])];
  const moneyBar = (w, lit = null) => `<span class="mbar" aria-hidden="true">${PARTS(w).filter(p => p[2] > 0).map(p => `<i class="${lit && !lit.includes(p[0]) ? 'dim' : ''}" style="flex:${(p[2] / w.all).toFixed(4)};background:var(${p[3]})"></i>`).join('')}</span>`;
  const moneyKey = w => `<div class="mkey">${PARTS(w).map(p => `<span><i style="background:var(${p[3]})"></i>${p[1]} <b class="num">${F.money(p[2])}</b> <small>${ofAll(p[2], w)}</small></span>`).join('')}${w.debt ? `<span><i style="background:var(--mut)"></i>Owed <b class="num">${F.money(-w.debt)}</b></span>` : ''}</div>`;

  // ---------------------------------------------------------------- every account with its balance
  function accountsCard(full) {
    const w = wealth(); const sym = a => (a.currency !== CCY && ok(a.balance) ? `, ${new Intl.NumberFormat('en-IE', { style: 'currency', currency: a.currency, maximumFractionDigits: 0 }).format(a.balance)}` : '');
    const stat = a => (a.ended ? '<span class="badge-s warn">Approve again</span>' : a.error ? `<span class="badge-s warn">${full ? esc(a.error) : 'Not updated'}</span>` : a.days_left < 14 ? `<span class="badge-s warn">${plural(a.days_left, 'day')} of access left</span>` : a.as_of ? F.ago(a.as_of) : 'Not read yet');
    const row = (attr, name, sub, value, right) => `<button class="acct" ${attr}><span><b>${name}</b><small>${sub}</small></span><span class="acct-v"><b class="num">${ok(value) ? F.money(value) : '–'}</b><small>${right}</small></span></button>`;
    const head = (name, value, color) => `<div class="acct-g"><span><i style="background:var(${color})"></i>${name}</span><span><b class="num">${F.money(value)}</b> <small>${ofAll(value, w)}</small></span></div>`;
    const late = { saved: x => `<span class="badge-s warn">Positions of ${F.date(x.as_of)}</span>`, missing: () => '<span class="badge-s warn">Sign-in needed</span>' };
    const many = b => plural(D.holdings.filter(h => atBroker(h, b.name)).length, 'position');
    return card(w.linked ? 'All your accounts' : 'Your investments', `${moneyBar(w)}${moneyKey(w)}
      ${w.linked ? head(plural(w.banks.length, 'bank account'), w.bank, '--s3') + w.banks.map((a, i) => row(`data-bank="${i}"`, esc(a.label), `${esc(a.bank)}${a.last4 ? ' ··' + esc(a.last4) : ''}${sym(a)}${a.joint && ok(a.full) ? `, joint: ${F.pct(a.share, 0)} of ${F.money(a.full)}` : ''}`, a.value, stat(a))).join('') : ''}
      ${head(plural(w.brokers.length, 'investment account'), w.inv, '--s1') + w.brokers.map(b => row(`data-broker="${esc(b.name)}"`, esc(b.name), ok(b.value) ? `${many(b)}, ${F.money(b.cash)} cash` : 'Not connected', b.value, late[b.status] ? late[b.status](b) : D.meta.generated ? F.ago(D.meta.generated) : '')).join('')}
      ${w.more.length || (full && canEdit()) ? othersList(w, full, row) : ''}
      ${w.gaps.length ? `<p class="note">Without ${w.gaps.map(esc).join(' and ')}, which could not be read.</p>` : ''}${!full && D.meta.new_money ? `<p class="note">New savings go to <b>${esc(D.meta.new_money)}</b>.</p>` : ''}`, '', 'accts');
  }
  function bindAccounts(el) {
    $$('[data-amount]', el).forEach(r => r.addEventListener('click', () => { if (S.tab !== 'accounts') { location.hash = 'accounts'; return; } if (canEdit()) amountForm(BK.other.find(x => x.id === r.dataset.amount)); }));
    const add = $('#amt-add', el); if (add) add.addEventListener('click', () => amountForm(null));
    $$('[data-broker]', el).forEach(r => r.addEventListener('click', () => { S.hBroker = r.dataset.broker; S.hSearch = ''; location.hash = 'holdings'; }));
    $$('[data-bank]', el).forEach(r => r.addEventListener('click', () => { S.bAcc = +r.dataset.bank; S.bLimit = 40; if (S.tab === 'accounts') { render(); const p = $('#acc-pay'); if (p) p.scrollIntoView({ behavior: REDUCED ? 'auto' : 'smooth', block: 'start' }); } else location.hash = 'accounts'; }));
  }

  // ---------------------------------------------------------------- amounts kept by hand: what has no safe connection
  const KIND = { friends: ['Friends (WieBetaaltWat)', 'WieBetaaltWat', 1], pension: ['Pension', 'Pension', 0], tax: ['Tax refund or bill', 'Income tax', 1], loan: ['Loan or debt', 'Loan', 1], savings: ['Savings elsewhere', 'Savings', 1], other: ['Something else', '', 1] };
  const canEdit = () => LIVE && !VIEW && !!BK && Array.isArray(BK.other);
  function othersList(w, full, row) {
    const edit = full && canEdit(); const line = x => row(`data-amount="${esc(x.id)}"`, esc(x.name), `${(KIND[x.kind] || KIND.other)[0]}${x.value < 0 ? ', you owe this' : ''}`, x.value, `Set ${F.date(x.updated)}`);
    const inn = w.more.filter(x => x.counts), out = w.more.filter(x => !x.counts); const tot = w.plus - w.debt;
    return `${inn.length ? `<div class="acct-g"><span><i style="background:var(--s7)"></i>${plural(inn.length, 'other amount')}</span><span><b class="num">${F.money(tot)}</b></span></div>${inn.map(line).join('')}` : ''}
      ${out.length ? `<div class="acct-g"><span>Not in your total</span></div>${out.map(line).join('')}` : ''}${edit ? '<button class="btn" id="amt-add" style="margin-top:14px">Add an amount</button><p class="note">For what has no safe connection, such as WieBetaaltWat, your pension, a tax refund or bill, or a loan.</p>' : ''}`;
  }
  // 1.250,50 and 1,250.50 and 1250 all work
  function readAmount(t) {
    t = String(t).replace(/[^\d.,-]/g, ''); const c = t.lastIndexOf(','), p = t.lastIndexOf('.'); const at = Math.max(c, p);
    if (at >= 0) { const only = c < 0 || p < 0; const tail = t.length - at - 1; const thousands = only && tail === 3; t = thousands ? t.replace(/[.,]/g, '') : t.slice(0, at).replace(/[.,]/g, '') + '.' + t.slice(at + 1); }
    return t && isFinite(+t) ? Math.abs(+t) : NaN;
  }
  const takeBank = r => { BK = r; dataVer++; render(); };
  function amountForm(x) {
    lastFocus = document.activeElement; const it = x || { kind: 'friends', name: '', value: NaN, counts: true };
    $('#modal-root').innerHTML = `<div class="modal-scrim" id="amt-scrim"><form class="help amt" role="dialog" aria-modal="true" aria-label="${x ? 'Change amount' : 'Add an amount'}"><h3>${x ? 'Change amount' : 'Add an amount'}</h3>
      <label>What is it?<select id="amt-kind">${Object.entries(KIND).map(([k, v]) => `<option value="${k}" ${k === it.kind ? 'selected' : ''}>${v[0]}</option>`).join('')}</select></label>
      <label>Name<input id="amt-name" maxlength="40" autocomplete="off" value="${esc(it.name)}" placeholder="${esc(KIND[it.kind][1])}"></label>
      <label>Amount in euros<input id="amt-value" inputmode="decimal" autocomplete="off" value="${ok(it.value) ? esc(String(Math.abs(it.value)).replace('.', ',')) : ''}"></label>
      <label id="amt-dir">Who gets it?<select id="amt-owe"><option value="0">I get or have this</option><option value="1" ${it.value < 0 ? 'selected' : ''}>I owe this</option></select></label>
      <label class="amt-c"><input type="checkbox" id="amt-counts" ${it.counts ? 'checked' : ''}> Count it in “All your money”</label><p class="amt-e neg" role="alert"></p>
      <div class="amt-b">${x ? '<button type="button" class="btn" id="amt-del">Remove</button>' : ''}<span></span><button type="button" class="btn" id="amt-no">Cancel</button><button class="btn primary" id="amt-ok">Save</button></div></form></div>`;
    const kind = $('#amt-kind'), name = $('#amt-name'); const shape = first => { const k = KIND[kind.value]; name.placeholder = k[1]; $('#amt-dir').hidden = kind.value === 'loan' || kind.value === 'pension' || kind.value === 'savings'; if (!first) $('#amt-counts').checked = !!k[2]; };
    $('#amt-value').addEventListener('input', () => { $('.amt-e').textContent = ''; }); shape(true); kind.addEventListener('change', () => shape(false));
    const send = async (path, body) => { const b = $('#amt-ok'); b.disabled = true; try { const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'dashboard' }, body: JSON.stringify(body) }); const j = await r.json(); if (!r.ok) throw new Error(j.error || 'That could not be saved.'); closeModal(); takeBank(j); } catch (e) { const m = $('.amt-e'); if (m) m.textContent = e instanceof TypeError ? UNREACHABLE : e.message; b.disabled = false; } };
    $('.amt').addEventListener('submit', e => { e.preventDefault(); const v = readAmount($('#amt-value').value); if (!ok(v)) { $('.amt-e').textContent = 'Fill in an amount, for example 62,50.'; return; }
      send('/api/amounts/save', { id: x ? x.id : '', kind: kind.value, name: name.value.trim() || KIND[kind.value][1], amount: v, owe: kind.value === 'loan' || (!$('#amt-dir').hidden && $('#amt-owe').value === '1'), counts: $('#amt-counts').checked }); });
    $('#amt-no').addEventListener('click', closeModal); $('#amt-scrim').addEventListener('mousedown', e => { if (e.target.id === 'amt-scrim') closeModal(); });
    const del = $('#amt-del'); if (del) del.addEventListener('click', () => send('/api/amounts/delete', { id: x.id })); (x ? $('#amt-value') : kind).focus();
  }

  // ---------------------------------------------------------------- box 3: worked out by the server, shown with its steps
  function box3Card() {
    const b = BK && BK.box3; if (!b) return ''; const r = b.rates, p = x => F.pct(x, 2), same = b.low === b.high; const base = b.bank + b.broker_cash + b.invested + b.other - Math.max(0, b.debts - r.debt_free);
    const line = (l, v, s = '') => `<div class="acc-row"><div><b>${l}</b>${s ? `<div class="tk">${s}</div>` : ''}</div><div class="acc-v num">${v}</div></div>`;
    return card(`Box 3 estimate for ${b.year}`, `<div class="b3"><b class="num">${same ? F.money(b.low) : `${F.money(b.low)} to ${F.money(b.high)}`}</b><span>${b.high ? `About ${F.money(b.high / 12)} a month${same ? '' : ' at most'}` : 'You stay under the tax-free amount'}</span></div>
      <div class="acc">${line('Money at banks', F.money(b.bank), `Assumed return ${p(r.bank)}, provisional`)}${line('Investments', F.money(b.invested + b.other), `Assumed return ${p(r.other)}`)}${b.broker_cash ? line('Cash at your brokers', F.money(b.broker_cash), same ? '' : 'Low estimate: counts as bank money. High: as an investment') : ''}${b.debts ? line('Debts', F.money(-b.debts), `The first ${F.money(r.debt_free)} does not count`) : ''}${line('Tax-free amount', F.money(r.free), base > r.free ? `${F.money(base - r.free)} is above it. Tax: ${F.pct(r.rate, 0)} of the assumed return on that part` : 'For one person')}</div>
      <p class="note">What you had when ${b.year} began decides this.${b.rules !== b.year ? ` It uses the percentages of ${b.rules}.` : ''} ${b.notes.map(esc).join(' ')} An estimate for one person without a tax partner, with your share of joint accounts. Your pension is not in box 3. If your real return was lower, you may owe less. Not tax advice.</p>`, 'From your own balances');
  }

  // ---------------------------------------------------------------- money in and out
  function flowCard(n = 6) {
    if (innerWidth < 700) n = Math.min(n, 6);
    const f = flows(); if (!f || !f.months.length) return ''; const L = f.months.slice(-n); const top = Math.max(...L.flatMap(m => [m.in, m.out]), 1); const left = f.in - f.out;
    const bar = (v, c, m) => `<i class="${m.full ? '' : 'part'}" style="height:${Math.max(v / top * 100, v > 0 ? 2 : 0).toFixed(1)}%;background:var(${c})"></i>`;
    const words = m => `${F.monthLong(m.month)}${m.cur ? ', so far' : m.full ? '' : ', partly read'}: ${F.money(m.in)} in, ${F.money(m.out)} out`;
    return card('Money in and out', `<p class="flow-sum">${f.full.length ? `On average <b>${F.money(f.in)}</b> comes in and <b>${F.money(f.out)}</b> goes out each month: <b class="${toneM(left)}">${F.money(Math.abs(left))} ${left < 0 ? 'short' : 'left'}</b>.` : 'No month has been read in full yet.'}</p>
      <div class="flow" style="grid-template-columns:repeat(${L.length},minmax(0,1fr))">${L.map(m => `<div title="${esc(words(m))}"><div class="flow-b" role="img" aria-label="${esc(words(m))}">${bar(m.in, '--s3', m)}${bar(m.out, '--s2', m)}</div><small>${F.month(m.month)}</small></div>`).join('')}</div>
      <div class="legend" style="margin:10px 0 0"><span><i style="background:var(--s3)"></i>In</span><span><i style="background:var(--s2)"></i>Out</span>${L.some(m => !m.full) ? '<span>Lighter: month not complete</span>' : ''}</div>`, 'Banks and Trading 212 card');
  }

  // ---------------------------------------------------------------- the line on top of every other page: the total, and what this page means for it
  const RANGE_WORDS = { '1M': 'in the last month', '3M': 'in the last 3 months', '6M': 'in the last 6 months', YTD: 'this year', '1Y': 'in the last 12 months', '3Y': 'in the last 3 years', MAX: 'since the start' };
  const COVERS = w => [`These figures are about your investments in shares and funds: <b>${F.money(w.hold)}</b>, or <b>${ofAll(w.hold, w)}</b> of all your money.`, ['hold']];
  const ABOUT = {
    holdings: w => [`<b>${ofAll(w.hold, w)}</b> is invested, in ${plural(D.holdings.length, 'position')}. The rest is cash: <b>${F.money(w.bcash)}</b> at your brokers${w.linked ? ` and <b>${F.money(w.bank)}</b> at your banks` : ''}.`, ['hold']],
    performance: w => {
      const h = D.account_history; const at = h && S.range in RANGE_WORDS ? Math.max(0, h.dates.findIndex(d => d > rangeStart(h.dates[h.dates.length - 1], S.range))) : -1;
      const g = at < 0 ? NaN : gainNow() - (h.value[at] - h.net_deposits[at]);
      return [`Your investment accounts hold <b>${ofAll(w.inv, w)}</b> of all your money.${ok(g) ? ` They ${g < 0 ? 'lost' : 'gained'} <b class="${toneM(g)}">${F.money(Math.abs(g))}</b> ${RANGE_WORDS[S.range]}.` : ''}`, ['hold', 'bcash']];
    },
    risk: w => { const sl = slice('holdings', '1Y'); const m = metrics(sl.r, sl.b); const loss = m ? 0.1 * m.beta * w.hold : NaN; return ok(loss) && loss > 0 ? [`If the ${esc(benchName())} falls 10%, you could lose about <b>${F.money(loss)}</b>. That is <b>${ofAll(loss, w)}</b> of all your money.`, ['hold']] : COVERS(w); },
    countries: w => { const c = D.country.filter(x => x.country !== 'Other').sort((x, y) => y.weight - x.weight)[0]; return c ? [`Your largest country is ${esc(c.country)}: <b>${F.money(c.weight * w.hold)}</b>, or <b>${ofAll(c.weight * w.hold, w)}</b> of all your money.`, ['hold']] : COVERS(w); },
    savings: w => { const f = flows(); return f && f.out > 0 ? [`All your cash, <b>${F.money(w.cash)}</b>, covers <b>${plural(Math.floor(w.cash / f.out), 'month')}</b> of spending at ${F.money(f.out)} a month (${F.money(f.bank)} from your banks, ${F.money(f.card)} with your Trading 212 card).`, ['bcash', 'bank']] : [`You hold <b>${F.money(w.cash)}</b> in cash, <b>${ofAll(w.cash, w)}</b> of all your money.`, ['bcash', 'bank']]; },
    activity: w => { const h = D.account_history; const i = h ? Math.max(0, h.dates.findIndex(d => d > rangeStart(h.dates[h.dates.length - 1], '1Y'))) : -1; const put = i < 0 ? NaN : h.net_deposits[h.dates.length - 1] - h.net_deposits[i]; return ok(put) ? [`In the last 12 months you ${put < 0 ? 'took' : 'put'} <b>${F.money(Math.abs(put))}</b> ${put < 0 ? 'out of' : 'into'} your investment accounts, which now hold <b>${ofAll(w.inv, w)}</b> of all your money.`, ['hold', 'bcash']] : COVERS(w); },
    trades: w => { const L = todo().items.filter(x => x.action !== 'cash' && x.amount); const buy = sum(L.filter(x => x.action === 'buy').map(x => x.amount)), sell = sum(L.filter(x => x.action === 'sell').map(x => x.amount)); const need = buy - sell; const have = `<b>${F.money(w.bcash)}</b> at your brokers${w.linked ? ` and <b>${F.money(w.bank)}</b> at your banks` : ''}`;
      return [Math.abs(need) < 1 ? `Your cash: ${have}.` : need > 0 ? `This month’s orders need <b>${F.money(need)}</b>. Your cash: ${have}.` : `This month’s orders free up <b>${F.money(-need)}</b>. Your cash: ${have}.`, ['bcash', 'bank']]; },
    factors: COVERS, quant: COVERS, ideas: COVERS,
  };
  function drawSum() {
    const el = $('#sum'); const about = D && ABOUT[S.tab]; if (!el) return; const w = about ? wealth() : null; const show = !!w && (w.linked || w.brokers.length > 1);
    el.hidden = !show; if (!show) { el.innerHTML = ''; return; }
    let t; try { t = about(w); } catch (e) { console.error(e); t = COVERS(w); }
    el.innerHTML = `<a class="sum-t" href="#accounts" title="See all accounts"><span>${w.linked ? 'All your money' : 'All investments'}</span><b class="num">${F.money(w.net)}</b></a><div class="sum-b">${moneyBar(w, t[1])}<p>${t[0]}</p></div>`;
  }

  // ---------------------------------------------------------------- accounts page
  function renderAccounts(el) {
    const b = BK; const w = wealth();
    if (!w.linked) {
      el.innerHTML = accountsCard(true) + '<div class="gap"></div>' + card('Bank accounts', `<p>${!LIVE ? 'Bank accounts are shown in the live dashboard only. They are never saved in this file.' : b ? 'No bank is linked yet. On your computer, run <code>python -m portfolio_dashboard bank setup</code>, then <code>bank link Rabobank</code>.' : 'Your bank accounts could not be read from the dashboard server.'}</p>`);
      bindAccounts(el); return;
    }
    const f = flows(); const t = T(); const nf2 = f.full.length; const sv = D.savings;
    // what the money goes to: bank payments and the Trading 212 card use the same groups
    const B = {}; f.full.forEach(m => { Object.entries(m.buckets).forEach(([k, v]) => { B[k] = (B[k] || 0) + v; }); if (sv && m.i >= 0) Object.entries(sv.by_bucket || {}).forEach(([k, v]) => { if (v[m.i] > 0) B[k] = (B[k] || 0) + v[m.i]; }); });
    const top = Object.entries(B).filter(x => x[1] > 0).sort((x, y) => y[1] - x[1]).slice(0, 9); const most = top.length ? top[0][1] : 1;
    const kinds = { in: 'Money in', out: '', own: 'Between own accounts', back: 'Repaid to you' };
    if (S.bAcc !== 'all' && !b.accounts[S.bAcc]) S.bAcc = 'all';
    const q = S.bSearch.toLowerCase(); const P = b.payments.filter(p => (S.bAcc === 'all' || p.n === S.bAcc) && (S.bKind === 'all' || p.kind === S.bKind || (S.bKind === 'in' && p.kind === 'back')) && (!q || (p.name + ' ' + (p.note || '') + ' ' + (p.bucket || '')).toLowerCase().includes(q)));
    const list = P.slice(0, S.bLimit).map(p => `<div class="acc-row"><div><b>${esc(p.name)}</b>${p.note && p.note !== p.name ? `<div class="acc-n">${esc(p.note)}</div>` : ''}<div class="tk">${F.date(p.date)}, ${esc(p.account)}${kinds[p.kind] || p.bucket ? ', ' + esc(kinds[p.kind] || p.bucket) : ''}</div></div><div class="acc-v ${p.kind === 'own' ? 'mut' : p.value > 0 ? 'pos' : ''}">${F.money(p.value, 2, true)}</div></div>`).join('');
    const silent = b.accounts.filter(a => !a.payments).map(a => a.label);
    el.innerHTML = `<div class="kpis">
        ${kpi('All your money', F.money(w.net), w.gaps.length ? `Without ${w.gaps.map(esc).join(', ')}` : w.debt || w.plus ? `With ${F.money(w.plus - w.debt)} in other amounts` : `${plural(w.banks.length + w.brokers.length, 'account')} together`)}
        ${kpi('Bank accounts', F.money(w.bank), `${ofAll(w.bank, w)} of all your money`)}
        ${kpi('Investment accounts', F.money(w.inv), `${F.money(w.hold)} invested, ${F.money(w.bcash)} cash`)}
        ${kpi('All cash', F.money(w.cash), f.out > 0 ? `Covers ${plural(Math.floor(w.cash / f.out), 'month')} of spending` : `${ofAll(w.cash, w)} of all your money`)}
        ${kpi('In per month', F.money(f.in), nf2 ? `Average of ${plural(nf2, 'full month')}` : 'No full month yet')}
        ${kpi('Out per month', F.money(f.out), nf2 ? `Banks ${F.money(f.bank)}, Trading 212 card ${F.money(f.card)}` : 'Your share, without transfers to yourself')}
      </div><div class="gap"></div>
      <div class="grid g-do"><div class="stack">${accountsCard(true)}${flowCard(12)}</div>
        ${card('Where the money goes', top.length ? `<div class="acc">${top.map(([k, v]) => `<div class="acc-b"><span>${esc(k)}</span><b>${F.money(v / nf2)}</b><i style="width:${(v / most * 100).toFixed(1)}%;background:${t.s[0]}"></i></div>`).join('')}</div>` : '<p class="mut">No full month of payments yet.</p>', 'Average per month, banks and Trading 212 card')}</div>
      ${BK.agent ? `<div class="gap ag-ask-btn"></div><div class="card ag-ask-btn money-ask"><div><b>Ask the agent about your money</b><p>It can read your accounts and payments, in a conversation without web access.</p></div><div>${MONEY_PROMPTS.slice(0, 3).map(([l], i) => `<button class="btn" data-mq="${i}">${esc(l)}</button>`).join('')}</div></div>` : ''}
      <div class="gap"></div>${box3Card()}<div class="gap"></div><div id="acc-pay"></div>
      ${card('Bank payments', `<div class="controls acc-ctl"><label class="select"><span>Account</span><select id="acc-sel" aria-label="Account"><option value="all">All</option>${b.accounts.map((a, i) => `<option value="${i}" ${S.bAcc === i ? 'selected' : ''}>${esc(a.label)}</option>`).join('')}</select></label>${seg('bKind', [['all', 'All'], ['in', 'In'], ['out', 'Out'], ['own', 'Own transfers']], S.bKind)}<input type="search" id="acc-q" placeholder="Search payments" aria-label="Search payments" value="${esc(S.bSearch)}"></div>
        ${list ? `<div class="acc">${list}</div>` : `<p class="mut">${b.payments.length ? 'No payments match.' : 'No payments read yet.'}</p>`}${P.length > S.bLimit ? '<button class="btn" id="acc-more" style="margin-top:12px">Show more</button>' : ''}`, 'Your share of each payment')}
      <p class="note">Banks are read at most every six hours.${silent.length ? ` Payments of ${silent.map(esc).join(' and ')} are not read, by your choice.` : ''} Payments with your Trading 212 card are listed on the Savings page. Tikkies and other repayments lower your spending; they are not income. ${BK.agent ? 'The agent sees your balances and monthly totals, and single payments only in a My money conversation; what it reads is sent to Anthropic.' : 'The agent cannot see your bank data.'} Bank data never goes to the daily email or the saved dashboard file.</p>`;
    bindAccounts(el); $$('[data-mq]', el).forEach(x => x.addEventListener('click', () => agAsk(MONEY_PROMPTS[+x.dataset.mq][1], 'money')));
    bindSegs(el, { bKind: v => { S.bKind = v; S.bLimit = 40; render(); } });
    $('#acc-sel', el).addEventListener('change', e => { S.bAcc = e.target.value === 'all' ? 'all' : +e.target.value; S.bLimit = 40; render(); });
    $('#acc-q', el).addEventListener('input', e => { S.bSearch = e.target.value; S.bLimit = 40; render(); const i = $('#acc-q'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); });
    const more = $('#acc-more', el); if (more) more.addEventListener('click', () => { S.bLimit += 60; render(); });
  }
