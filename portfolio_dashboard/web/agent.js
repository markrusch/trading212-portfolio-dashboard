  // ================================================================== RESEARCH AGENT (chat UI)
  // Inlined into app.js after quant.js. Talks to the local server (/api/agent/*); the API key stays server-side.
  const AG = { thread: store.get('agThread', null), display: [], live: null, running: false, seq: 0, timer: null, status: '', turnCost: 0,
    threadCost: 0, threads: [], memory: null, journal: null, cfg: null, side: store.get('agSide', 'threads'), draft: '', startedAt: null, step: 0, unseen: false, charts: {}, reports: null };
  const agHeaders = { 'Content-Type': 'application/json', 'X-Requested-With': 'dashboard' };
  const agGet = async url => { const r = await fetch(url, { cache: 'no-store' }); if (!r.ok) throw new Error(r.status); return r.json(); };
  const agPost = async (url, body) => { const r = await fetch(url, { method: 'POST', headers: agHeaders, body: JSON.stringify(body || {}) }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || r.status); return j; };

  // ---------------------------------------------------------------- snapshot of the Next-trades framework for the agent
  function agentSnapshot() {
    try {
      const r4 = x => (ok(x) ? Math.round(x * 1e4) / 1e4 : null), r0 = x => (ok(x) ? Math.round(x) : null);
      const erp = S.qErp ?? D.quant?.erp ?? 0.043; const cp = cashPlan();
      const A = tpAnalysis({ uni: S.tpUni, cap: 0.35, erp, mom: !!S.qMom });
      const budget = S.tpBudget ?? (cp.investable >= 50 ? Math.round(cp.investable) : cp.monthly || 1000);
      const plan = tpPlan(A, budget, S.tpMode, S.tpMax, !!S.tpPolicy); const P1 = A.prof(plan.w1); const ev = tpEvidence(S.tpUni, erp);
      const keys = [...FKEYS, ...VKEYS, 'sharpe', 'ret', 'vol', 'enb', 'worst', 'maxw'];
      const pick = P => Object.fromEntries(keys.map(k => [k, r4(P[k])]));
      const fund = x => ({ fund: x.c.a.label, symbol: x.c.a.sym, amount_eur: r0(x.amount) });
      return {
        settings: { universe: S.tpUni, momentum_in_models: !!S.qMom, respect_rebalancing_targets: !!S.tpPolicy, mode: S.tpMode, max_funds: S.tpMax, erp, risk_free: D.meta.rf },
        cash: { cash_eur: r0(D.account.cash), buffer_months: S.bufMonths, avg_monthly_spending: r0(cp.spend), card_spending: r0(cp.card), transfers_to_bank: r0(cp.bank),
          buffer_eur: r0(cp.buffer), investable_above_buffer: r0(cp.investable), months_to_fill_buffer: r4(cp.monthsToFill), avg_monthly_saving: r0(cp.saving), saving_growth_per_month: S.savGrowth },
        plan: { budget_eur: budget, topups: plan.topups.map(x => ({ ...fund(x), target: x.pol.target })), buys: plan.buys.map(x => ({ ...fund(x), held: x.c.held })), trims: plan.sells.map(fund),
          not_trimmed: plan.kept.map(k => ({ fund: k.c.a.label, why: k.why })) },
        profile: { now: pick(A.P0), target: pick(A.PT), after_plan: pick(P1),
          target_weights: A.assets.map((a, i) => [a.label, a.sym, r4(A.wT[i])]).filter(x => x[2] > 0.01).sort((x, y) => y[2] - x[2]) },
        scorecard: [...A.cand].sort((x, y) => y.score - x.score).map(c => ({ fund: c.a.label, symbol: c.a.sym, group: c.a.group, held_weight: r4(A.w0[c.i]),
          policy_target: (policyOf(c.a.key) || {}).target ?? null, lenses: c.lens, alpha_vs_portfolio: { factor: r4(c.alpha.factor), valuation: r4(c.alpha.val), capm: r4(c.alpha.capm), ensemble: r4(c.alpha.ens) },
          models_positive: c.votes, sharpe_change_10pct: r4(c.dSR), corr_with_portfolio: r4(c.x.corr), return_12m_reference_only: r4(c.x.r12), factor_fit: r4(c.fitF), fundamental_fit: r4(c.fitV), score: r4(c.score) })),
        evidence: { method: `rank IC of characteristics (trailing ${ev.look}w) vs next ${ev.H}w realised alpha vs your portfolio`, dates: ev.dates,
          stats: ev.stats, quant_screen_top5_minus_bottom5_pa: r4(ev.spreadMean) },
        momentum: { score_vs_12m_return_rank_corr: r4(A.momRho) },
      };
    } catch (e) { console.warn('snapshot failed', e); return null; }
  }

  // ---------------------------------------------------------------- safe markdown (escape first, then a small subset)
  function mdToHtml(src, chartFn) {
    const inline = s => esc(s).replace(/\[\[chart:[a-z0-9]+\]\]/gi, '')
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
      .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<i>$2</i>')
      .replace(/\[([^\]]+)\]\((https:\/\/[^\s)]+)\)/g, (m, t, u) => `<a href="${u}" target="_blank" rel="noopener noreferrer">${t}</a>`);
    const lines = String(src || '').replace(/\r/g, '').split('\n'); const out = []; let i = 0;
    while (i < lines.length) {
      const l = lines[i];
      if (/^```/.test(l)) { const buf = []; i++; while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]); i++; out.push(`<pre class="ag-code">${esc(buf.join('\n'))}</pre>`); continue; }
      if (/^\s*\|.*\|\s*$/.test(l) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
        const row = s => s.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
        const head = row(l); i += 2; const body = [];
        while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) body.push(row(lines[i++]));
        out.push(`<div class="tbl-wrap"><table class="ag-tbl"><thead><tr>${head.map(h => `<th class="l">${inline(h)}</th>`).join('')}</tr></thead><tbody>${body.map(r => `<tr>${r.map(c => `<td class="l wrap-txt">${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
        continue;
      }
      const cm = l.match(/^\s*\[\[chart:([a-z0-9]+)\]\]\s*$/i);
      if (cm) { out.push(chartFn ? chartFn(cm[1]) : ''); i++; continue; }
      const h = l.match(/^(#{1,4})\s+(.*)$/); if (h) { out.push(`<h${Math.min(h[1].length + 2, 6)} class="ag-h">${inline(h[2])}</h${Math.min(h[1].length + 2, 6)}>`); i++; continue; }
      if (/^\s*([-*•]|\d+[.)])\s+/.test(l)) {
        const ordered = /^\s*\d+[.)]\s+/.test(l); const items = [];
        while (i < lines.length && /^\s*([-*•]|\d+[.)])\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*([-*•]|\d+[.)])\s+/, ''));
        out.push(`<${ordered ? 'ol' : 'ul'} class="ag-list">${items.map(x => `<li>${inline(x)}</li>`).join('')}</${ordered ? 'ol' : 'ul'}>`); continue;
      }
      if (/^\s*(---|\*\*\*)\s*$/.test(l)) { out.push('<hr class="ag-hr">'); i++; continue; }
      if (!l.trim()) { i++; continue; }
      const para = []; while (i < lines.length && lines[i].trim() && !/^(#{1,4}\s|```|\s*([-*•]|\d+[.)])\s+|\s*\|)/.test(lines[i])) para.push(lines[i++]);
      if (para.length) out.push(`<p>${para.map(inline).join('<br>')}</p>`); else i++;
    }
    return out.join('');
  }

  // ---------------------------------------------------------------- rendering of one conversation
  const TOOL_LABEL = { get_portfolio_overview: ['Portfolio', '◧'], get_framework_snapshot: ['Framework', '◎'], analyze_security: ['Analyse', '⚖'],
    search_securities: ['Find', '⌕'], get_holding_detail: ['Holding', '◫'], get_market_and_risk_context: ['Risk context', '≈'], get_research_journal: ['Journal', '☰'],
    log_research_note: ['Log idea', '✎'], get_strategy_lab: ['Strategy lab', '⚗'], test_strategy: ['Test strategy', '⚗'], get_pipeline: ['Pipeline', '☰'], file_idea: ['File idea', '✎'], move_idea: ['Check idea', '⚖'], memory: ['Memory', '◆'], web_search: ['Web search', '⌕'], web_fetch: ['Read page', '↗'],
    code_execution: ['Filter results', '⚙'], bash_code_execution: ['Filter results', '⚙'], text_editor_code_execution: ['Filter results', '⚙'],
    get_financials: ['Financials', '▤'], dcf_valuation: ['DCF', '≋'], compare_peers: ['Peers', '⇆'], get_analyst_view: ['Analysts', '◉'],
    plot_price_history: ['Chart', '📈'], plot_fundamentals: ['Chart', '📊'], plot_data: ['Chart', '📊'], save_research_report: ['Report', '▣'] };
  const toolArg = (name, inp) => {
    if (!inp) return '';
    if (name === 'memory') return `${inp.command || ''} ${inp.path || inp.old_path || ''}`;
    if (name === 'web_search') return inp.query || '';
    if (name === 'web_fetch') return inp.url || '';
    return inp.symbol || inp.query || inp.identifier || inp.section || inp.title || inp.name || '';
  };
  function partHtml(p) {
    if (p.kind === 'text') return `<div class="ag-text">${mdToHtml(p.text)}</div>`;
    if (p.kind === 'thinking') return p.text && p.text.trim() ? `<details class="ag-think"><summary>Reasoning</summary><div>${mdToHtml(p.text)}</div></details>` : '';
    if (p.kind === 'note') return `<div class="ag-note ${p.error ? 'err' : ''}">${esc(p.text)}</div>`;
    if (p.kind === 'file') return '';
    if (p.kind === 'tool') {
      const [lbl, ic] = TOOL_LABEL[p.name] || [p.name, '•']; const arg = toolArg(p.name, p.input);
      const hits = (p.hits || []).filter(h => /^https:\/\//.test(h.url || '')).map(h => `<a href="${esc(h.url)}" target="_blank" rel="noopener noreferrer">${esc(h.title || h.url)}</a>`).join('');
      return `<div class="ag-tool ${p.error ? 'err' : ''} ${p.summary === undefined ? 'busy' : ''}"><span class="ag-ti">${ic}</span><b>${esc(lbl)}</b>${arg ? ` <span class="ag-targ">${esc(String(arg).slice(0, 90))}</span>` : ''}${p.summary !== undefined ? `<span class="ag-tsum">${esc(String(p.summary).slice(0, 220))}</span>` : '<span class="ag-tsum"><span class="spin-dot"></span></span>'}${hits ? `<div class="ag-hits">${hits}</div>` : ''}</div>`;
    }
    return '';
  }
  const plural = (n, a, b) => `${n} ${n === 1 ? a : (b || a + 's')}`;
  const fmtDur = s => (s == null ? '' : s < 60 ? `${Math.round(s)}s` : `${Math.floor(s / 60)}m ${String(Math.round(s % 60)).padStart(2, '0')}s`);
  const TOOL_VERB = { memory: 'Using its memory', get_portfolio_overview: 'Reading your portfolio', get_framework_snapshot: 'Reading the Next-trades framework',
    analyze_security: 'Testing securities', search_securities: 'Searching for instruments', get_holding_detail: 'Looking into a holding',
    get_market_and_risk_context: 'Checking market and risk context', get_research_journal: 'Reviewing past ideas', log_research_note: 'Logging ideas',
    web_search: 'Searching the web', web_fetch: 'Reading a web page', code_execution: 'Filtering search results',
    get_financials: 'Reading financial statements', dcf_valuation: 'Running a DCF valuation', compare_peers: 'Comparing peers',
    get_analyst_view: 'Checking analyst estimates', plot_price_history: 'Drawing a chart', plot_fundamentals: 'Drawing a chart', plot_data: 'Drawing a chart',
    save_research_report: 'Saving the research report' };
  // what a run has done so far, as a short checklist in plain language
  function trailSteps(parts, live) {
    const tools = parts.filter(p => p.kind === 'tool' && !/code_execution/.test(p.name));
    const by = n => tools.filter(p => p.name === n);
    const isBusy = arr => live && arr.some(p => p.summary === undefined);
    const out = []; const add = (arr, icon, text) => { if (arr.length) out.push({ icon, text, busy: isBusy(arr), err: arr.every(p => p.error) }); };
    const mem = by('memory'); const memV = mem.filter(p => (p.input || {}).command === 'view'), memW = mem.filter(p => (p.input || {}).command && p.input.command !== 'view');
    add(memV, '◆', 'Recalled what it knows about you');
    add(by('get_portfolio_overview'), '◧', 'Read your portfolio');
    add(by('get_framework_snapshot'), '◎', 'Read the Next-trades framework');
    add(by('get_market_and_risk_context'), '≈', 'Checked market and risk context');
    add(by('get_research_journal'), '☰', 'Reviewed past ideas in the journal');
    const hd = by('get_holding_detail'); add(hd, '◫', 'Looked into ' + [...new Set(hd.map(p => (p.input || {}).identifier).filter(Boolean))].slice(0, 4).join(', '));
    const ss = by('search_securities'); add(ss, '⌕', `Searched for instruments (${ss.length}×)`);
    const an = by('analyze_security'); const syms = [...new Set(an.map(p => (p.input || {}).symbol).filter(Boolean))];
    add(an, '⚖', `Tested ${plural(syms.length, 'security', 'securities')}: ${syms.slice(0, 6).join(', ')}${syms.length > 6 ? ', …' : ''}`);
    const ws = by('web_search'); add(ws, '⌕', `Searched the web ${ws.length}×`);
    const wf = by('web_fetch'); add(wf, '↗', `Read ${plural(wf.length, 'page')}`);
    const sy = n => [...new Set(by(n).map(p => (p.input || {}).symbol).filter(Boolean))];
    add(by('get_financials'), '▤', `Read financial statements: ${sy('get_financials').join(', ')}`);
    add(by('get_analyst_view'), '◉', `Checked analyst estimates and revisions: ${sy('get_analyst_view').join(', ')}`);
    const pr = by('compare_peers'); add(pr, '⇆', `Compared peers (${[...new Set(pr.flatMap(p => (p.input || {}).symbols || []))].length} companies)`);
    add(by('dcf_valuation'), '≋', `Valued with a DCF and reverse DCF: ${sy('dcf_valuation').join(', ')}`);
    const ch = tools.filter(p => /^plot_/.test(p.name)); add(ch, '📊', `Drew ${plural(ch.reduce((n, p) => n + ((p.charts || []).length || 1), 0), 'chart')}`);
    add(by('save_research_report'), '▣', 'Saved a research report (Reports panel)');
    const fl = parts.filter(p => p.kind === 'file'); if (fl.length) out.push({ icon: '⇩', text: `Delivered ${plural(fl.length, 'file')}: ${fl.slice(0, 3).map(f => f.name).join(', ')}${fl.length > 3 ? ', …' : ''}`, busy: false });
    const lg = by('log_research_note'); add(lg, '✎', `Logged ${plural(lg.length, 'idea')} in the journal`);
    add(memW, '◆', `Updated its memory (${plural(memW.length, 'edit')})`);
    return out;
  }
  const checklist = steps => (steps.length ? `<ul class="ag-check">${steps.map(s => `<li class="${s.busy ? 'busy' : s.err ? 'err' : 'ok'}"><span class="ag-ck">${s.busy ? '<span class="spin-dot"></span>' : s.err ? '!' : '✓'}</span><span>${esc(s.text)}</span></li>`).join('')}</ul>` : '');
  function clientSummary(it) {
    const tools = (it.parts || []).filter(p => p.kind === 'tool'); const c = n => tools.filter(p => p.name === n).length;
    return { status: 'done', steps: it.steps, cost_usd: it.cost_usd, duration_s: null, securities_tested: [...new Set(tools.filter(p => p.name === 'analyze_security').map(p => (p.input || {}).symbol).filter(Boolean))],
      web_searches: c('web_search'), ideas_logged: c('log_research_note') + c('file_idea'), ideas_moved: c('move_idea'), memory_writes: tools.filter(p => p.name === 'memory' && (p.input || {}).command !== 'view').length };
  }
  const ST_LABEL = { done: ['ok', '✓ Done'], stopped: ['mid', '■ Stopped'], limit: ['mid', 'Limit reached'], error: ['bad', '! Error'] };
  function summaryLine(sm) {
    const st = ST_LABEL[sm.status] || ST_LABEL.done;
    const bits = [sm.duration_s != null ? fmtDur(sm.duration_s) : null, sm.steps ? plural(sm.steps, 'step') : null,
      (sm.securities_tested || []).length ? `tested ${plural(sm.securities_tested.length, 'security', 'securities')}` : null,
      sm.valuations ? plural(sm.valuations, 'valuation') : null, sm.charts ? plural(sm.charts, 'chart') : null,
      sm.web_searches ? plural(sm.web_searches, 'web search', 'web searches') : null, sm.ideas_logged ? `${plural(sm.ideas_logged, 'idea')} logged` : null, sm.ideas_moved ? `${plural(sm.ideas_moved, 'pipeline check')}` : null,
      sm.reports ? 'report saved' : null, (sm.files || []).length ? plural(sm.files.length, 'file') : null,
      sm.memory_writes ? 'memory updated' : null, sm.cost_usd != null ? `$${Number(sm.cost_usd).toFixed(2)}` : null].filter(Boolean);
    return `<span class="ag-st ${st[0]}">${st[1]}</span><span class="ag-sumtxt">${esc(bits.join(' · '))}</span>`;
  }
  function itemHtml(it, live) {
    if (it.role === 'user') return `<div class="ag-msg user"><div class="ag-bubble">${esc(it.text).replace(/\n/g, '<br>')}</div></div>`;
    const parts = it.parts || [];
    const trailParts = parts.filter(p => p.kind !== 'text');
    const answer = parts.filter(p => p.kind === 'text').map(p => `<div class="ag-text">${mdToHtml(p.text, id => `<div class="ag-fig-wait">Chart appears when the research is finished</div>`)}</div>`).join('');
    const notes = parts.filter(p => p.kind === 'note').map(partHtml).join('');
    const steps = trailSteps(parts, live);
    const detail = trailParts.filter(p => p.kind !== 'note').map(partHtml).join('');
    if (live) {
      const busyTool = [...parts].reverse().find(p => p.kind === 'tool' && p.summary === undefined);
      const lastP = parts[parts.length - 1];
      const phase = busyTool ? (TOOL_VERB[busyTool.name] || 'Working') : lastP && lastP.kind === 'text' ? 'Writing the answer' : lastP && lastP.kind === 'thinking' ? 'Thinking' : 'Starting';
      const think = [...parts].reverse().find(p => p.kind === 'thinking');
      const tail = think && think.text ? think.text.trim().replace(/\s+/g, ' ').slice(-180) : '';
      const elapsed = AG.startedAt ? fmtDur((Date.now() - AG.startedAt) / 1000) : '';
      return `<div class="ag-msg bot"><div class="ag-av live">AI</div><div class="ag-body">
        <div class="ag-progress"><div class="ag-prog-h"><span class="spin-dot"></span><b>${esc(phase)}…</b><span class="mut">${[elapsed, AG.step ? 'step ' + AG.step : '', '$' + AG.turnCost.toFixed(2)].filter(Boolean).join(' · ')}</span></div>
          ${checklist(steps)}${tail && phase === 'Thinking' ? `<div class="ag-now">…${esc(tail)}</div>` : ''}
          ${detail ? `<details class="ag-trail"><summary>Details</summary><div class="ag-trail-d">${detail}</div></details>` : ''}</div>
        ${notes}${answer}</div></div>`;
    }
    const sm = it.summary || clientSummary(it);
    const charts = parts.flatMap(p => p.charts || []); const byId = Object.fromEntries(charts.map(c => [c.id, c])); const used = new Set();
    const fig = id => { const c = byId[id]; if (!c) return ''; used.add(id); AG.charts[id] = c; return figHtml(c); };
    const answerC = parts.filter(p => p.kind === 'text').map(p => `<div class="ag-text">${mdToHtml(p.text, fig)}</div>`).join('');
    const rest = charts.filter(c => !used.has(c.id)); rest.forEach(c => { AG.charts[c.id] = c; });
    return `<div class="ag-msg bot"><div class="ag-av">AI</div><div class="ag-body">
      <details class="ag-trail ag-trail-done"><summary class="ag-sumline">${summaryLine(sm)}<span class="ag-open">Research trail</span></summary>${checklist(steps)}${detail ? `<div class="ag-trail-d">${detail}</div>` : ''}</details>
      ${notes}${answerC || '<div class="ag-note">No answer text.</div>'}${rest.length ? `<div class="ag-gallery">${rest.map(figHtml).join('')}</div>` : ''}${filesHtml(parts)}</div></div>`;
  }
  function drawMsgs() {
    const box = $('#ag-msgs'); if (!box) return;
    const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 140;
    const items = AG.display.map(it => itemHtml(it, false)).join('') + (AG.live ? itemHtml(AG.live, true) : '');
    box.innerHTML = items || `<div class="ag-empty"><div class="ag-empty-t">Your research analyst</div><p>Combines your quant framework with fundamentals and the web, remembers what you tell it, and logs every idea so it can grade itself later. It reads; it never trades.</p></div>`;
    if (nearBottom || AG.running) box.scrollTop = box.scrollHeight;
    plotAgCharts(box);
    const btn = $('#ag-send'); if (btn) { btn.textContent = AG.running ? 'Stop' : 'Send'; btn.classList.toggle('stop', AG.running); }
    const c = $('#ag-cost'); if (c) c.textContent = AG.thread ? `This conversation $${AG.threadCost.toFixed(2)}` : '';
    agIndicator();
  }
  // header button: Ask / Working… / Answer ready, visible on every page
  function agIndicator() {
    const b = $('#agent-btn'); if (!b) return;
    b.classList.toggle('busy', AG.running); b.classList.toggle('new', !AG.running && AG.unseen);
    const l = b.querySelector('.ag-btn-l'); if (l) l.textContent = AG.running ? 'Working…' : AG.unseen ? 'Answer ready' : 'Ask';
    b.title = AG.running ? 'The research agent is working; click to watch' : AG.unseen ? 'Research finished: open the answer' : 'Ask the research agent (A)';
  }
  // ask from anywhere: opens the Agent tab in a new conversation
  function agAsk(text) {
    if (!LIVE) { location.hash = 'agent'; return; }
    if (AG.running) { location.hash = 'agent'; toast('The agent is still working on the previous question.'); return; }
    AG.thread = null; store.set('agThread', null); AG.display = []; AG.live = null; AG.threadCost = 0;
    location.hash = 'agent'; setTimeout(() => agSend(text), 60);
  }
  function agentInit() {
    const b = $('#agent-btn');
    if (b) b.addEventListener('click', () => { location.hash = 'agent'; setTimeout(() => { const i = $('#ag-input'); if (i && !AG.running) i.focus(); }, 120); });
    if (!LIVE) return;
    agGet('/api/agent/threads').then(r => { // re-attach to a run that is still going (e.g. after a page reload)
      AG.threads = r.threads || []; const run = AG.threads.find(t => t.running);
      if (run && !AG.running) loadThread(run.id).then(() => { drawMsgs(); drawSide(); });
      agIndicator();
    }).catch(() => {});
  }
  function applyEvent(ev) {
    const L = AG.live; if (!L) return;
    const last = L.parts[L.parts.length - 1];
    if (ev.type === 'thinking') { if (last && last.kind === 'thinking') last.text += ev.delta; else L.parts.push({ kind: 'thinking', text: ev.delta }); }
    else if (ev.type === 'text') { if (last && last.kind === 'text') last.text += ev.delta; else L.parts.push({ kind: 'text', text: ev.delta }); }
    else if (ev.type === 'tool_call') L.parts.push({ kind: 'tool', id: ev.id, name: ev.name, input: ev.input });
    else if (ev.type === 'tool_result') { const p = L.parts.find(x => x.id === ev.id); if (p) { p.summary = ev.summary; p.hits = ev.hits; p.error = ev.error; if (ev.charts && ev.charts.length) p.charts = ev.charts; } }
    else if (ev.type === 'status') AG.status = ev.text;
    else if (ev.type === 'usage') { AG.turnCost = ev.turn_cost; AG.threadCost = ev.thread_cost; }
    else if (ev.type === 'error') L.parts.push({ kind: 'note', text: ev.text, error: true });
    else if (ev.type === 'file') L.parts.push({ kind: 'file', name: ev.name, mime: ev.mime, size: ev.size });
  }
  async function poll() {
    clearTimeout(AG.timer);
    if (!AG.thread) return;
    try {
      const r = await agGet(`/api/agent/events?thread=${encodeURIComponent(AG.thread)}&since=${AG.seq}`);
      r.events.forEach(ev => { applyEvent(ev); if (ev.type === 'step') AG.step = ev.n; }); AG.seq = r.next;
      if (r.usage) AG.threadCost = r.usage.cost_usd || AG.threadCost;
      const finished = r.events.some(e => e.type === 'done') || (!r.running && r.events.length === 0 && AG.running);
      if (finished) {
        AG.running = false; AG.unseen = S.tab !== 'agent'; await loadThread(AG.thread);
        const edits = (([...AG.display].reverse().find(x => x.role === 'assistant') || {}).parts || []).filter(p => p.kind === 'tool' && /^set_(rebalance_rule|rebalance_group|trade_plan)$/.test(p.name) && !p.error);
        if (edits.length) { toast('The agent changed your dashboard · see Overview › Trades'); afterPlanChange(edits.some(p => p.name !== 'set_trade_plan')); } loadThreads(); if (AG.side === 'journal') loadJournal(); if (AG.side === 'memory') loadMemory(); if (AG.side === 'reports') loadReports();
        const lastA = [...AG.display].reverse().find(x => x.role === 'assistant'); const ideas = lastA?.summary?.ideas_logged;
        toast(`Research finished${ideas ? ` · ${plural(ideas, 'idea')} logged` : ''}${AG.unseen ? ' · open Agent to read' : ''}`);
      }
      drawMsgs();
    } catch (e) { AG.status = 'Connection lost, retrying'; }
    if (AG.running) AG.timer = setTimeout(poll, 450);
  }
  async function loadThread(id) {
    const t = await agGet(`/api/agent/thread?id=${encodeURIComponent(id)}`);
    AG.thread = t.id; store.set('agThread', t.id); AG.threadCost = t.usage?.cost_usd || 0;
    if (t.running) { // rebuild the live answer from the event log
      const lastA = t.display[t.display.length - 1];
      AG.display = t.display.slice(0, -1); AG.live = { role: 'assistant', parts: [] }; AG.seq = 0; AG.running = true; AG.turnCost = 0;
      AG.startedAt = lastA && lastA.at ? new Date(lastA.at).getTime() : Date.now(); AG.step = 0; poll();
    } else { AG.display = t.display; AG.live = null; AG.running = false; }
  }
  async function loadThreads() { try { AG.threads = (await agGet('/api/agent/threads')).threads; drawSide(); } catch (e) { /* server offline */ } }
  async function loadMemory() { try { AG.memory = (await agGet('/api/agent/memory')).files; drawSide(); } catch (e) { /* ignore */ } }
  async function loadReports() { try { AG.reports = (await agGet('/api/agent/reports')).reports; drawSide(); } catch (e) { /* ignore */ } }
  async function loadJournal() { try { AG.journal = (await agGet('/api/agent/journal')).entries; drawSide(); } catch (e) { /* ignore */ } }

  async function agSend(text) {
    text = (text || '').trim(); if (!text || AG.running) return;
    const snap = agentSnapshot();
    try {
      const r = await agPost('/api/agent/send', { thread_id: AG.thread, message: text, snapshot: snap });
      if (AG.thread !== r.thread_id) { AG.display = []; }
      AG.thread = r.thread_id; store.set('agThread', r.thread_id);
      AG.display.push({ role: 'user', text }); AG.live = { role: 'assistant', parts: [] }; AG.running = true; AG.seq = 0; AG.turnCost = 0; AG.status = 'Starting'; AG.startedAt = Date.now(); AG.step = 0; AG.unseen = false;
      const ta = $('#ag-input'); if (ta) ta.value = ''; AG.draft = '';
      drawMsgs(); loadThreads(); poll();
    } catch (e) { toast('Could not start: ' + e.message, true); }
  }
  async function agStop() { if (AG.thread) { try { await agPost('/api/agent/stop', { thread_id: AG.thread }); AG.status = 'Stopping'; } catch (e) { /* ignore */ } } }

  // ---------------------------------------------------------------- charts the agent draws (spec -> Plotly, dashboard theme)
  const fileUrl = (name, dl) => `/api/agent/file?thread=${encodeURIComponent(AG.thread || '')}&name=${encodeURIComponent(name)}${dl ? '&dl=1' : ''}`;
  function filesHtml(parts) {
    const fs = parts.filter(p => p.kind === 'file'); if (!fs.length) return '';
    const kb = n => (n > 1e6 ? (n / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
    const imgs = fs.filter(f => /^image\/(png|jpe?g|gif|webp)$/.test(f.mime || ''));
    return `<div class="ag-files"><div class="ag-files-h">Files from this research</div>
      ${imgs.length ? `<div class="ag-thumbs">${imgs.map(f => `<a href="${fileUrl(f.name)}" target="_blank" rel="noopener"><img src="${fileUrl(f.name)}" alt="${esc(f.name)}" loading="lazy"></a>`).join('')}</div>` : ''}
      <div class="ag-flist">${fs.map(f => `<a class="ag-file" href="${fileUrl(f.name)}" target="_blank" rel="noopener"><span class="ag-fi">${/pdf/.test(f.mime || '') ? 'PDF' : /image/.test(f.mime || '') ? 'IMG' : /csv|sheet|excel/.test(f.mime || '') ? 'CSV' : 'FILE'}</span><span>${esc(f.name)}</span><span class="mut">${f.size ? kb(f.size) : ''}</span></a>`).join('')}</div></div>`;
  }
  const figHtml = c => `<figure class="ag-fig"><figcaption>${esc(c.title)}</figcaption><div class="ag-plot" data-cid="${esc(c.id)}" style="height:${c.type === 'heatmap' ? 230 : 260}px"></div>${c.note ? `<div class="ag-fig-note">${esc(c.note)}</div>` : ''}</figure>`;
  function agPlot(el, c) {
    const t = T(); const fmt = { pct: '.0%', x: '.1f', money: ',.3s', num: ',.2f' }[c.y_format] || ''; const suf = c.y_format === 'x' ? '×' : '';
    let traces;
    if (c.type === 'heatmap') {
      traces = [{ type: 'heatmap', x: c.x, y: c.y, z: c.z, colorscale: seqScale(t), xgap: 2, ygap: 2, texttemplate: '%{z:,.0f}', textfont: { size: 11 },
        hovertemplate: '%{y} · growth %{x}: %{z:,.2f}<extra></extra>', colorbar: { thickness: 10, outlinewidth: 0 } }];
    } else {
      traces = (c.series || []).map((s, i) => ({ type: c.type === 'bar' ? 'bar' : 'scatter', mode: c.type === 'scatter' ? 'markers' : (c.x.length <= 24 ? 'lines+markers' : 'lines'), connectgaps: true, name: s.name, x: c.x, y: s.y,
        marker: { color: t.s[i % 8], cornerradius: 3, size: 8 }, line: { color: t.s[i % 8], width: 2 },
        hovertemplate: `%{y${fmt ? ':' + fmt : ''}}${suf}<extra>${esc(s.name)}</extra>` }));
    }
    plot(el, traces, layout({ hovermode: c.type === 'line' ? 'x unified' : 'closest', showlegend: (c.series || []).length > 1, barmode: 'group', bargap: 0.3,
      margin: { l: 8, r: 8, t: 6, b: 6 }, xaxis: { type: c.type === 'heatmap' ? 'category' : c.x_type === 'date' ? 'date' : 'category' },
      yaxis: { tickformat: c.type === 'heatmap' ? '' : fmt, ticksuffix: suf, zeroline: c.type === 'bar', zerolinecolor: t.axis } }));
  }
  function plotAgCharts(root) { $$('.ag-plot[data-cid]', root).forEach(el => { const c = AG.charts[el.dataset.cid]; if (c) { try { agPlot(el, c); } catch (e) { el.textContent = 'Chart unavailable'; } } }); }

  // ---------------------------------------------------------------- side panel: conversations, memory, journal, reports
  function drawSide() {
    const box = $('#ag-side'); if (!box) return;
    const tabs = `<div class="ag-stabs">${[['threads', 'Chats'], ['reports', 'Reports'], ['journal', 'Journal'], ['memory', 'Memory']].map(([k, l]) => `<button data-agside="${k}" class="${AG.side === k ? 'on' : ''}">${l}</button>`).join('')}</div>`;
    let body = '';
    if (AG.side === 'threads') {
      const stIcon = t => (t.running ? '<span class="spin-dot"></span>' : `<span class="ag-st-i ${(ST_LABEL[(t.last || {}).status] || ST_LABEL.done)[0]}">${{ stopped: '■', limit: '■', error: '!' }[(t.last || {}).status] || '✓'}</span>`);
      body = `<button class="btn primary ag-new" id="ag-new">+ New research</button>` + (AG.threads.length ? AG.threads.map(t => `<div class="ag-th ${t.id === AG.thread ? 'on' : ''}" data-th="${esc(t.id)}"><div class="ag-th-t">${stIcon(t)}<span class="ag-th-tt">${esc(t.title || 'Untitled')}</span></div>${t.running ? '<div class="ag-th-h mut">Working…</div>' : (t.last || {}).headline ? `<div class="ag-th-h">${esc(t.last.headline)}</div>` : ''}<div class="ag-th-m">${esc(F.ago(t.updated))}${(t.last || {}).ideas ? ` · ${plural(t.last.ideas, 'idea')}` : ''} · $${Number(t.cost_usd || 0).toFixed(2)}<button class="ag-x" data-del="${esc(t.id)}" title="Delete conversation" aria-label="Delete conversation">✕</button></div></div>`).join('') : '<p class="mut ag-pad">No conversations yet.</p>');
    } else if (AG.side === 'reports') {
      const rs = AG.reports; body = rs == null ? '<p class="mut ag-pad">Loading…</p>' : rs.length ? `<p class="note ag-pad">Full research write-ups the agent saved. Ask for a “deep-dive” to get one.</p>` + rs.map(r => `<details class="ag-mem ag-rep"><summary><span>${esc(r.title)}</span><span class="mut">${esc(String(r.date || '').slice(0, 10))}</span></summary><div class="ag-jr-m">${esc((r.symbols || []).join(', '))}</div><div class="ag-text">${mdToHtml(r.markdown, id => (AG.charts[id] ? figHtml(AG.charts[id]) : '<div class="ag-fig-wait">Chart: open the conversation that made this report</div>'))}</div><button class="btn ghost" data-repdel="${esc(r.id)}">Delete</button></details>`).join('') : '<p class="mut ag-pad">No reports yet. Ask for a deep-dive on a company or fund.</p>';
    } else if (AG.side === 'memory') {
      const fs = AG.memory; body = fs == null ? '<p class="mut ag-pad">Loading…</p>' : fs.length ? `<p class="note ag-pad">What the agent remembers about you, across conversations. It writes these itself; delete anything that’s wrong.</p>` + fs.map(f => `<details class="ag-mem"><summary><span>${esc(f.path.replace('/memories/', ''))}</span><span class="mut">${(f.size / 1024).toFixed(1)} KB</span></summary><pre>${esc(f.content)}</pre><button class="btn ghost" data-memdel="${esc(f.path)}">Delete</button></details>`).join('') : '<p class="mut ag-pad">Empty. The profile is created on the first conversation.</p>';
    } else {
      const js = AG.journal; body = js == null ? '<p class="mut ag-pad">Loading…</p>' : js.length ? `<p class="note ag-pad">Every idea the agent recommends is logged with that day’s prices; ask it to “review the journal” to grade past calls.</p>` + js.map(e => `<div class="ag-jr"><div class="ag-jr-h"><span class="pill ${/buy|add|top_up/.test(e.action) ? 'buy' : /trim|sell|avoid/.test(e.action) ? 'sell' : ''}">${esc(e.action)}</span><b>${esc(e.title)}</b></div><div class="ag-jr-m">${esc(e.date)} · ${esc((e.symbols || []).join(', '))}${e.amount_eur ? ' · ' + F.money(e.amount_eur) : ''} · ${esc(e.confidence)} confidence · review ${esc(e.review_after)}</div><details><summary>Thesis</summary><div class="ag-jr-t">${mdToHtml(e.thesis)}</div></details></div>`).join('') : '<p class="mut ag-pad">No ideas logged yet.</p>';
    }
    box.innerHTML = tabs + `<div class="ag-sbody">${body}</div>`;
    $$('[data-agside]', box).forEach(b => b.addEventListener('click', () => { AG.side = b.dataset.agside; store.set('agSide', AG.side); if (AG.side === 'memory') loadMemory(); if (AG.side === 'journal') loadJournal(); if (AG.side === 'reports') loadReports(); drawSide(); }));
    $$('details.ag-rep', box).forEach(d => d.addEventListener('toggle', () => { if (d.open) plotAgCharts(d); }));
    $$('[data-repdel]', box).forEach(b => b.addEventListener('click', async () => { if (!confirm('Delete this report?')) return; await agPost('/api/agent/report/delete', { id: b.dataset.repdel }); loadReports(); }));
    const nb = $('#ag-new', box); if (nb) nb.addEventListener('click', () => { if (AG.running) return toast('Wait for the current research to finish, or stop it.'); AG.thread = null; store.set('agThread', null); AG.display = []; AG.live = null; AG.threadCost = 0; drawMsgs(); drawSide(); $('#ag-input')?.focus(); });
    $$('[data-th]', box).forEach(d => d.addEventListener('click', async e => { if (e.target.closest('[data-del]')) return; if (AG.running && d.dataset.th !== AG.thread) return toast('Wait for the current research to finish, or stop it.'); await loadThread(d.dataset.th); drawMsgs(); drawSide(); }));
    $$('[data-del]', box).forEach(b => b.addEventListener('click', async () => { if (!confirm('Delete this conversation? Memory and journal entries stay.')) return; try { await agPost('/api/agent/thread/delete', { thread_id: b.dataset.del }); if (AG.thread === b.dataset.del) { AG.thread = null; AG.display = []; AG.live = null; drawMsgs(); } loadThreads(); } catch (e) { toast('Delete failed', true); } }));
    $$('[data-memdel]', box).forEach(b => b.addEventListener('click', async () => { if (!confirm(`Delete memory file ${b.dataset.memdel}?`)) return; await agPost('/api/agent/memory/delete', { path: b.dataset.memdel }); loadMemory(); }));
  }

  // ---------------------------------------------------------------- research pipeline (shown on Ideas)
  const PL_STAGE = { idea: ['Idea', 'info', 'Written down, not tested'], watch: ['Watch', 'warn', 'Tested, waiting'], ready: ['Ready', 'good', 'Passed the checks, your decision'],
    pilot: ['Pilot', 'good', 'Bought, being followed'], rejected: ['Rejected', 'crit', ''], closed: ['Closed', 'info', ''] };
  const plDate = d => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  function plDetail(e) {
    const ev = e.evidence, open = PL_STAGE[e.stage][2] !== '';
    return `<div class="st-body"><div class="st-cols"><div><p><b>Why it should work.</b> ${esc(e.logic)}</p><p><b>Who is on the other side.</b> ${esc(e.other_side)}</p>
        <p><b>Strongest argument against.</b> ${esc(e.counter)}</p><p><b>When to stop.</b> ${esc(e.kill)}</p></div>
      <div>${ev ? `<table class="st-tests"><tbody>${ev.checks.map(c => `<tr><td>${c.ok === true ? '<span class="pos">✓</span>' : c.ok === false ? `<span class="${c.required ? 'neg' : 'mut'}">✕</span>` : '<span class="mut">–</span>'}</td><td class="l"><b>${esc(c.label)}</b>${c.required ? '' : ' <span class="mut">(note)</span>'}<br><span class="mut">${esc(c.detail)}</span></td></tr>`).join('')}</tbody></table><p class="note">Checked by the dashboard on ${plDate(ev.at)}, for a position of ${F.num(ev.size_pct, 1)}% of holdings.</p>` : '<p class="mut">No evidence yet. The dashboard runs the checks when the agent tries to move this idea.</p>'}</div></div>
      ${open && e.next_step ? `<p><b>Next.</b> ${esc(e.next_step)}</p>` : ''}
      <h3 class="st-sub">History</h3><ul class="pl-hist">${e.history.slice().reverse().map(h => `<li><span class="mut">${plDate(h.at)}</span> <b>${PL_STAGE[h.stage][0]}</b> ${esc(h.reason)}</li>`).join('')}</ul>
      ${open ? `<div class="pl-act"><button class="btn" data-pl-ask="${esc(e.id)}">Review with the agent</button><button class="btn ghost" data-pl-drop="${esc(e.id)}">Drop this idea</button></div>` : ''}</div>`;
  }
  function drawPipeline() {
    const box = $('#pl-box'); if (!box) return;
    const all = AG.pipeline; if (!all) { box.innerHTML = `<p class="mut">${AG.plErr ? 'The pipeline could not be loaded. Refresh the page to try again.' : 'Loading…'}</p>`; return; }
    const open = all.filter(e => PL_STAGE[e.stage][2]), done = all.filter(e => !PL_STAGE[e.stage][2]), due = open.filter(e => e.due || e.stale).length;
    const row = e => { const [l, b] = PL_STAGE[e.stage], on = AG.plOpen === e.id; const flag = e.due ? 'review due' : e.stale ? 'evidence is old, check again' : '';
      return `<div class="st ${on ? 'on' : ''}"><button class="st-h" data-pl="${esc(e.id)}" aria-expanded="${on}"><span class="badge-s ${b === 'crit' ? 'warn' : b} pl-st">${l}</span><span class="st-n"><b>${esc(e.title)}</b><span class="mut">${esc(e.symbol)}${e.strategy ? ` · strategy` : ''} · ${PL_STAGE[e.stage][2] ? `review ${plDate(e.review_on)}` : plDate(e.updated)}</span></span>${flag ? `<span class="badge-s warn">${flag}</span>` : ''}</button>${on ? plDetail(e) : ''}</div>`; };
    box.innerHTML = `<div class="pl-track">${['idea', 'watch', 'ready', 'pilot'].map(k => `<div class="pl-step"><b>${open.filter(e => e.stage === k).length}</b><span>${PL_STAGE[k][0]}</span><span class="mut">${PL_STAGE[k][2]}</span></div>`).join('')}</div>
      ${open.length ? `<div class="st-list">${open.map(row).join('')}</div>` : `<p class="mut">No open ideas yet. The agent files ideas here with their logic and the best argument against them. The dashboard then checks each one before it can move on.</p>`}
      <button class="btn primary" id="pl-run" style="margin-top:14px">${due ? `Review ${plural(due, 'idea')} and look for new ones` : 'Run the pipeline with the agent'}</button>
      ${done.length ? `<details class="pl-done" ${AG.plDone ? 'open' : ''}><summary>${plural(done.length, 'idea')} rejected or closed</summary><div class="st-list">${done.map(row).join('')}</div></details>` : ''}`;
    $$('[data-pl]', box).forEach(b => b.addEventListener('click', () => { AG.plOpen = AG.plOpen === b.dataset.pl ? null : b.dataset.pl; drawPipeline(); $(`[data-pl="${b.dataset.pl}"]`)?.focus(); }));
    const dn = $('.pl-done', box); if (dn) dn.addEventListener('toggle', () => { AG.plDone = dn.open; });
    $('#pl-run', box).addEventListener('click', () => agAsk(AG_PROMPTS[0][1]));
    $$('[data-pl-ask]', box).forEach(b => b.addEventListener('click', () => { const e = all.find(x => x.id === b.dataset.plAsk); agAsk(`Review the idea "${e.title}" (${e.id}) in my research pipeline. Check its kill rule and what changed, make the strongest case against it, then move it as far as the evidence allows.`); }));
    $$('[data-pl-drop]', box).forEach(b => b.addEventListener('click', async () => { if (!confirm('Drop this idea? It stays in the list with its history.')) return; try { await agPost('/api/agent/pipeline/dismiss', { id: b.dataset.plDrop }); } catch (e) { toast('Could not drop the idea', true); } loadPipeline(); }));
  }
  async function loadPipeline() { try { AG.pipeline = (await agGet('/api/agent/pipeline')).ideas; AG.plErr = false; } catch (e) { AG.plErr = true; } drawPipeline(); }

  const AG_PROMPTS = [
    ['Run the pipeline', 'Run my research pipeline. First review every idea that is due. If the pipeline is empty, look in the journal for open buy ideas that still make sense and are not done yet, and file only those. Then look for at most two new ideas that address what my portfolio actually lacks, argue against each one, file the ones that survive, and move each open idea as far as the evidence allows. End with what is ready for my decision, what you rejected and why, and what we wait for.'],
    ['Trade ideas', 'Give me this month’s trade ideas. Start from the Next-trades framework, test the best candidates and any better instruments you can find with analyze_security, check fundamentals and recent news, respect my cash buffer and rebalancing targets, and log each idea.'],
    ['New strategy', 'Develop one new investment strategy for my portfolio from economic logic, not from what went up. Start with what my portfolio lacks, write down a few candidate mechanisms with who is on the other side of each, drop the weak ones, then test the best one or two with test_strategy. Argue against the survivor, and give me a pilot size with kill criteria, or tell me plainly that nothing is good enough.'],
    ['Weakest holding', 'Deep-dive my weakest holding on fundamentals and quant combined. Is the thesis still intact? Hold, top up or trim, and why?'],
    ['Company deep-dive', 'Run a full equity research deep-dive on the largest single company I own through my ETFs: business quality, valuation (peers, DCF and reverse DCF), estimate revisions and news, portfolio fit, bear/base/bull scenarios, with charts. Save it as a report.'],
    ['Close my gaps', 'Find UCITS ETFs available on Trading 212 that close my biggest factor and fundamental gaps versus the target (profitability, investment, market beta, ROE) without chasing momentum. Compare the 3 best.'],
    ['Stress test', 'Where is my portfolio most fragile right now (concentration, country, currency, factor and tail risk)? What is the cheapest fix?'],
    ['Review my calls', 'Review the research journal: how have past ideas done versus the benchmark, what did you get right or wrong, and what do you change in your process? Update your memory with the lessons.'],
  ];

  function renderAgent(el) {
    if (!LIVE) {
      el.innerHTML = card('Research agent', `<p>The agent runs in the live dashboard, because it needs the local server to call the Claude API with the key in <code>.env</code> (the key never goes to the browser). Open <b>Open Dashboard.bat</b> and come back to this tab.</p>`);
      return;
    }
    el.innerHTML = `
      <div class="ag-wrap">
        <aside class="ag-side card" id="ag-side"></aside>
        <section class="ag-main card">
          <div class="ag-head"><div><div class="ag-title">Research agent</div><div class="card-s" id="ag-cfg">Connecting…</div></div><div class="card-s" id="ag-cost"></div></div>
          <div class="ag-msgs" id="ag-msgs" aria-live="polite"></div>
          <div class="ag-quick">${AG_PROMPTS.map(([l], i) => `<button class="btn ghost" data-q="${i}">${esc(l)}</button>`).join('')}</div>
          <div class="ag-compose"><textarea id="ag-input" rows="2" placeholder="Ask for research, a deep-dive, or to remember something about you…  (Enter to send, Shift+Enter for a new line)">${esc(AG.draft)}</textarea><button class="btn primary" id="ag-send">Send</button></div>
        </section>
      </div>`;
    AG.unseen = false;
    drawSide(); drawMsgs();
    const ta = $('#ag-input', el);
    ta.addEventListener('input', () => { AG.draft = ta.value; });
    ta.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); agSend(ta.value); } });
    $('#ag-send', el).addEventListener('click', () => (AG.running ? agStop() : agSend(ta.value)));
    $$('[data-q]', el).forEach(b => b.addEventListener('click', () => agSend(AG_PROMPTS[+b.dataset.q][1])));
    (async () => {
      try {
        AG.cfg = await agGet('/api/agent/status');
        const c = $('#ag-cfg'); if (c) c.textContent = AG.cfg.configured ? `${AG.cfg.model} · effort ${AG.cfg.effort} · memory on · web ${AG.cfg.web_search ? 'on' : 'off'} · max $${AG.cfg.max_cost_per_turn_usd} per question` : 'ANTHROPIC_API_KEY missing in .env';
        if (!AG.cfg.configured) { const s = $('#ag-send'); if (s) s.disabled = true; }
      } catch (e) { const c = $('#ag-cfg'); if (c) c.textContent = 'Server unavailable'; }
      loadThreads();
      if (AG.thread && !AG.display.length && !AG.running) { try { await loadThread(AG.thread); drawMsgs(); } catch (e) { AG.thread = null; store.set('agThread', null); } }
    })();
  }
