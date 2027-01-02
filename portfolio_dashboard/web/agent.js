  // ================================================================== RESEARCH AGENT (chat UI)
  // Inlined into app.js after quant.js. Talks to the local server (/api/agent/*); the API key stays server-side.
  const AG = { thread: store.get('agThread', null), display: [], live: null, running: false, seq: 0, timer: null, status: '', turnCost: 0,
    threadCost: 0, threads: [], memory: null, journal: null, cfg: null, side: store.get('agSide', 'threads'), draft: '', startedAt: null, step: 0, unseen: false, charts: {}, reports: null, follow: true, stopping: false, sending: false, offline: false, mode: '', start: '',
    desk: null, deskTab: store.get('agDeskTab', 'explore'), dkOpen: null };
  const MONEY_PROMPTS = [
    ['Where does my money go?', 'Where does my money go? Compare the last three full months with the months before, name what changed and why, and show the largest categories per month.'],
    ['Find my subscriptions', 'List my recurring payments with the cost per year. Which ones went up in price, look double, or have I possibly forgotten?'],
    ['How much can I invest?', 'How much can I safely invest each month, given my income, my spending, how much they vary, and all my cash? Show how you get there and what could go wrong.'],
    ['This month so far', 'How is this month going compared with a normal month at the same point? What is still to come, such as rent and subscriptions?'],
    ['Shared costs', 'How much did I pay and get back through Tikkies and shared costs in the last twelve months, and did I advance more than I got back?'],
  ];
  const agHeaders = { 'Content-Type': 'application/json', 'X-Requested-With': 'dashboard' };
  // A request without an answer (network changed, computer asleep) is given up, so the next one can try.
  const agGet = async (url, wait = 30000) => { const r = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(wait) }); if (!r.ok) throw new Error(r.status); return r.json(); };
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
      .replace(/\[([^\]]+)\]\((https:\/\/[^\s)]+)\)/g, (m, t, u) => (AG.mode === 'money' ? t : `<a href="${u}" target="_blank" rel="noopener noreferrer">${t}</a>`)); // no links next to payments: a click could carry data out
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
  const TOOL_LABEL = { get_money_overview: ['Your money', '€'], get_payments: ['Payments', '€'], get_recurring_payments: ['Recurring costs', '↻'], get_portfolio_overview: ['Portfolio', '◧'], get_framework_snapshot: ['Framework', '◎'], analyze_security: ['Analyse', '⚖'],
    search_securities: ['Find', '⌕'], get_holding_detail: ['Holding', '◫'], get_market_and_risk_context: ['Risk context', '≈'], get_research_journal: ['Journal', '☰'],
    log_research_note: ['Log idea', '✎'], get_strategy_lab: ['Strategy lab', '⚗'], test_strategy: ['Test strategy', '⚗'], get_pipeline: ['Pipeline', '☰'], file_idea: ['File idea', '✎'], move_idea: ['Check idea', '⚖'], memory: ['Memory', '◆'], web_search: ['Web search', '⌕'], web_fetch: ['Read page', '↗'],
    code_execution: ['Filter results', '⚙'], bash_code_execution: ['Filter results', '⚙'], text_editor_code_execution: ['Filter results', '⚙'],
    get_financials: ['Financials', '▤'], dcf_valuation: ['DCF', '≋'], compare_peers: ['Peers', '⇆'], get_analyst_view: ['Analysts', '◉'],
    plot_price_history: ['Chart', '📈'], plot_fundamentals: ['Chart', '📊'], plot_data: ['Chart', '📊'], save_research_report: ['Report', '▣'], search_papers: ['Find papers', '⌕'], save_paper: ['Save paper', '✎'], get_research_desk: ['Research desk', '☰'],
    plan_topic: ['Test plan', '☰'], test_topic: ['Alpha test', '⚗'], record_topic: ['Conclude', '✎'] };
  const toolArg = (name, inp) => {
    if (!inp) return '';
    if (name === 'memory') return `${inp.command || ''} ${inp.path || inp.old_path || ''}`;
    if (name === 'web_search') return inp.query || '';
    if (name === 'web_fetch') return inp.url || '';
    if (name === 'get_payments') return [inp.search, inp.category, inp.group_by && 'per ' + inp.group_by].filter(Boolean).join(', ');
    return inp.symbol || inp.query || inp.identifier || inp.section || inp.title || inp.name || '';
  };
  function partHtml(p) {
    if (p.kind === 'text') return `<div class="ag-text">${mdToHtml(p.text)}</div>`;
    if (p.kind === 'thinking') return p.text && p.text.trim() ? `<details class="ag-think"><summary>Reasoning</summary><div>${mdToHtml(p.text)}</div></details>` : '';
    if (p.kind === 'note') return `<div class="ag-note ${p.error ? 'err' : ''}">${esc(p.text)}</div>`;
    if (p.kind === 'file') return '';
    if (p.kind === 'steer') return `<div class="ag-steer"><b>Your direction</b> ${esc(p.text)}</div>`;
    if (p.kind === 'tool') {
      const [lbl, ic] = TOOL_LABEL[p.name] || [p.name, '•']; const arg = toolArg(p.name, p.input);
      const hits = (p.hits || []).filter(h => /^https:\/\//.test(h.url || '')).map(h => `<a href="${esc(h.url)}" target="_blank" rel="noopener noreferrer">${esc(h.title || h.url)}</a>`).join('');
      return `<div class="ag-tool ${p.error ? 'err' : ''} ${p.summary === undefined ? 'busy' : ''}"><span class="ag-ti">${ic}</span><b>${esc(lbl)}</b>${arg ? ` <span class="ag-targ">${esc(String(arg).slice(0, 90))}</span>` : ''}${p.summary !== undefined ? `<span class="ag-tsum">${esc(String(p.summary).slice(0, 220))}</span>` : '<span class="ag-tsum"><span class="spin-dot"></span></span>'}${hits ? `<div class="ag-hits">${hits}</div>` : ''}</div>`;
    }
    return '';
  }
  const plural = (n, a, b) => `${n} ${n === 1 ? a : (b || a + 's')}`;
  const fmtDur = s => (s == null ? '' : s < 60 ? `${Math.round(s)}s` : `${Math.floor(s / 60)}m ${String(Math.round(s % 60)).padStart(2, '0')}s`);
  const TOOL_VERB = { get_money_overview: 'Reading your accounts', get_payments: 'Going through your payments', get_recurring_payments: 'Looking for recurring costs', memory: 'Using its memory', get_portfolio_overview: 'Reading your portfolio', get_framework_snapshot: 'Reading the Next-trades framework',
    analyze_security: 'Testing securities', search_securities: 'Searching for instruments', get_holding_detail: 'Looking into a holding',
    get_market_and_risk_context: 'Checking market and risk context', get_research_journal: 'Reviewing past ideas', log_research_note: 'Logging ideas',
    web_search: 'Searching the web', web_fetch: 'Reading a web page', code_execution: 'Filtering search results',
    get_financials: 'Reading financial statements', dcf_valuation: 'Running a DCF valuation', compare_peers: 'Comparing peers',
    get_analyst_view: 'Checking analyst estimates', plot_price_history: 'Drawing a chart', plot_fundamentals: 'Drawing a chart', plot_data: 'Drawing a chart',
    save_research_report: 'Saving the research report', search_papers: 'Searching academic papers', save_paper: 'Putting a paper on your desk',
    get_research_desk: 'Reading your research desk', plan_topic: 'Writing the test plan', test_topic: 'Testing for alpha', record_topic: 'Writing the conclusion',
    get_pipeline: 'Reading the pipeline', file_idea: 'Filing an idea', move_idea: 'Checking the evidence', test_strategy: 'Testing a strategy', get_strategy_lab: 'Reading the strategy lab' };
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
    add(by('get_research_desk'), '☰', 'Read your research desk');
    const sp = by('search_papers'); add(sp, '⌕', `Searched academic papers ${sp.length}×`);
    const sv = by('save_paper'); add(sv, '✎', `Put ${plural(sv.filter(p => !p.error).length, 'paper')} on your desk`);
    add(by('plan_topic'), '☰', 'Wrote the test plan');
    by('test_topic').forEach(p => add([p], '⚗', `Alpha test: ${p.summary || ((p.input || {}).stage === 'real' ? 'real world' : 'perfect world')}`));
    add(by('test_strategy'), '⚗', 'Tested a strategy');
    const fi = by('file_idea'); add(fi, '✎', `Filed ${plural(fi.filter(p => !p.error).length, 'idea')} in the pipeline`);
    by('move_idea').forEach(p => add([p], '⚖', `Pipeline check: ${p.summary || 'running'}`));
    add(by('record_topic'), '✎', 'Recorded the conclusion');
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
  const ST_LABEL = { done: ['ok', '✓ Done'], stopped: ['mid', '■ Stopped'], limit: ['mid', 'Limit reached'], error: ['bad', '! Not finished'], interrupted: ['bad', '! Interrupted'] };
  function summaryLine(sm) {
    const st = ST_LABEL[sm.status] || ST_LABEL.done;
    const bits = [sm.duration_s != null ? fmtDur(sm.duration_s) : null, sm.steps ? plural(sm.steps, 'step') : null,
      (sm.securities_tested || []).length ? `tested ${plural(sm.securities_tested.length, 'security', 'securities')}` : null,
      sm.valuations ? plural(sm.valuations, 'valuation') : null, sm.charts ? plural(sm.charts, 'chart') : null,
      sm.web_searches ? plural(sm.web_searches, 'web search', 'web searches') : null, sm.ideas_logged ? `${plural(sm.ideas_logged, 'idea')} logged` : null, sm.ideas_moved ? `${plural(sm.ideas_moved, 'pipeline check')}` : null,
      sm.papers ? `${plural(sm.papers, 'paper')} found` : null, sm.reports ? 'report saved' : null, (sm.files || []).length ? plural(sm.files.length, 'file') : null,
      sm.memory_writes ? 'memory updated' : null, sm.cost_usd != null ? `$${Number(sm.cost_usd).toFixed(2)}` : null].filter(Boolean);
    return `<span class="ag-st ${st[0]}">${st[1]}</span><span class="ag-sumtxt">${esc(bits.join(' · '))}</span>`;
  }
  // One answer that cannot be drawn shows its plain text, and never hides the rest of the conversation.
  function itemHtml(it, live) {
    try { return itemBody(it, live); }
    catch (e) {
      console.error('Answer could not be drawn', e);
      const text = ((it && it.parts) || []).filter(p => p && p.kind === 'text').map(p => p.text).join('\n\n');
      return `<div class="ag-msg bot"><div class="ag-av">AI</div><div class="ag-body"><div class="ag-note err">This answer could not be shown in full.</div><div class="ag-text">${esc(text).replace(/\n/g, '<br>')}</div></div></div>`;
    }
  }
  function itemBody(it, live) {
    if (it.role === 'user') return `<div class="ag-msg user"><div class="ag-bubble">${esc(it.text).replace(/\n/g, '<br>')}</div></div>`;
    const parts = it.parts || [];
    const trailParts = parts.filter(p => p.kind !== 'text');
    const answer = parts.filter(p => p.kind === 'text').map(p => `<div class="ag-text">${mdToHtml(p.text, id => `<div class="ag-fig-wait">Chart appears when the research is finished</div>`)}</div>`).join('');
    const notes = parts.filter(p => p.kind === 'note' || p.kind === 'steer').map(partHtml).join('');
    const steps = trailSteps(parts, live);
    const detail = trailParts.filter(p => p.kind !== 'note' && p.kind !== 'steer').map(partHtml).join('');
    if (live) {
      const busyTool = [...parts].reverse().find(p => p.kind === 'tool' && p.summary === undefined);
      const lastP = parts[parts.length - 1];
      const phase = AG.offline ? 'No contact with the dashboard, trying again' : AG.again ? AG.again : AG.stopping ? 'Stopping' : busyTool ? (TOOL_VERB[busyTool.name] || 'Working') : lastP && lastP.kind === 'text' ? 'Writing the answer' : lastP && lastP.kind === 'thinking' ? 'Thinking' : 'Starting';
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
      ${answerC || (notes ? '' : '<div class="ag-note">No answer text.</div>')}${notes}${it === AG.display[AG.display.length - 1] && canResume() ? '<button class="btn primary ag-go" data-resume>Continue</button>' : ''}${rest.length ? `<div class="ag-gallery">${rest.map(figHtml).join('')}</div>` : ''}${filesHtml(parts)}</div></div>`;
  }
  // The finished conversation is only redrawn when it changes; the live answer is redrawn while it grows. The view follows
  // new text until you scroll up, and starts following again when you return to the bottom.
  const canResume = () => { const it = AG.display[AG.display.length - 1]; return !AG.running && !AG.sending && !!AG.thread && it && it.role === 'assistant' && it.summary && ['interrupted', 'error', 'limit', 'stopped'].includes(it.summary.status); };
  function drawMsgs() {
    const box = $('#ag-msgs'); if (!box) return;
    if (!$('#ag-hist', box)) { box.innerHTML = '<div id="ag-hist"></div><div id="ag-live"></div>'; AG.histKey = null; }
    const hist = $('#ag-hist', box), live = $('#ag-live', box), top = box.scrollTop;
    const key = `${AG.thread}|${AG.display.length}|${AG.running}|${AG.start}|${AG.loadErr}`;
    if (AG.histKey !== key || AG.histRef !== AG.display) {
      AG.histKey = key; AG.histRef = AG.display;
      if (AG.loadErr) hist.innerHTML = `<div class="ag-empty"><div class="ag-empty-t">This conversation did not load</div><p>${esc(AG.loadErr)}</p><button class="btn primary" data-reload>Try again</button></div>`;
      else hist.innerHTML = AG.display.map(it => itemHtml(it, false)).join('') || (AG.live ? '' : AG.start === 'money' ? '<div class="ag-empty"><div class="ag-empty-t">Your money analyst</div><p>Goes through your accounts and payments: what comes in, where it goes, which costs return and what you can invest.</p></div>' : `<div class="ag-empty"><div class="ag-empty-t">Your research analyst</div><p>Combines your quant framework with fundamentals and the web, remembers what you tell it, and logs every idea so it can grade itself later. It reads; it never trades.</p></div>`);
      plotAgCharts(hist);
      $$('[data-resume]', hist).forEach(b => b.addEventListener('click', () => agResume()));
      $$('[data-reload]', hist).forEach(b => b.addEventListener('click', () => openThread(AG.thread)));
    }
    const sel = getSelection(), selecting = sel && !sel.isCollapsed && live.contains(sel.anchorNode);
    if (!AG.live) live.innerHTML = '';
    else if (!selecting) { // keep opened details open, and don't pull text away while it is being selected
      const open = $$('details', live).map(d => d.open);
      live.innerHTML = itemHtml(AG.live, true);
      $$('details', live).forEach((d, k) => { if (open[k]) d.open = true; });
    }
    box.scrollTop = AG.follow ? box.scrollHeight : top; AG.lastTop = box.scrollTop;
    drawControls(); agIndicator();
  }
  function fitChat() { // the input box always stays on screen, whatever is above the chat
    const m = $('.ag-main'); if (m) m.style.height = Math.max(420, innerHeight - (m.getBoundingClientRect().top + scrollY) - 14 - ($('#dock').offsetHeight || 0)) + 'px';
  }
  function drawControls() {
    const btn = $('#ag-send'), stop = $('#ag-stop'), ta = $('#ag-input'); if (!btn) return;
    btn.textContent = AG.running ? 'Steer' : 'Send'; btn.disabled = !!AG.sending || AG.stopping || (AG.cfg && !AG.cfg.configured);
    stop.hidden = !AG.running; stop.disabled = AG.stopping; stop.textContent = AG.stopping ? 'Stopping…' : 'Stop';
    ta.placeholder = AG.running ? 'Give it a new direction while it works, e.g. “focus on Europe” or “skip the news”…' : 'Ask for research, a deep-dive, or to remember something about you…  (Enter to send, Shift+Enter for a new line)';
    const fresh = !AG.running && !AG.display.length && !AG.loadErr && !AG.choosing; $('.ag-quick').hidden = !fresh; const kb0 = $('#ag-kind'); kb0.hidden = !fresh || !(AG.cfg && AG.cfg.bank_data); const mny = (AG.display.length || AG.running ? AG.mode : AG.start) === 'money';
    $('.ag-title').textContent = mny ? 'My money' : 'Research agent'; if (AG.cfg && AG.cfg.configured) $('#ag-cfg').textContent = mny ? 'Reads your accounts and payments. No web access, and nothing is changed.' : agCfgText();
    if (mny && !AG.running) ta.placeholder = 'Ask about your income, spending, subscriptions or savings…';
    $('#ag-latest').hidden = AG.follow;
    const c = $('#ag-cost'); if (c) c.textContent = AG.thread ? `This conversation $${AG.threadCost.toFixed(2)}` : '';
  }
  // header button: Ask / Working… / Answer ready, visible on every page
  function agIndicator() {
    const b = $('#agent-btn'); if (!b) return;
    b.classList.toggle('busy', AG.running); b.classList.toggle('new', !AG.running && AG.unseen);
    const l = b.querySelector('.ag-btn-l'); if (l) l.textContent = AG.running ? 'Working…' : AG.unseen ? 'Answer ready' : 'Ask';
    b.title = AG.running ? 'The research agent is working; click to watch' : AG.unseen ? 'Research finished: open the answer' : 'Ask the research agent (A)';
  }
  // ask from anywhere: opens the Agent tab in a new conversation
  function agAsk(text, mode = '') {
    if (!LIVE) { location.hash = 'agent'; return; }
    if (AG.running || AG.sending) { location.hash = 'agent'; toast('The agent is still working. Stop it first, or send it a new direction.'); return; }
    AG.thread = null; store.set('agThread', null); AG.display = []; AG.live = null; AG.threadCost = 0; AG.loadErr = '';
    location.hash = 'agent'; setTimeout(() => agSend(text, mode), 60);
  }
  function agentInit() {
    addEventListener('resize', fitChat);
    setInterval(() => { if (AG.running && !document.hidden && Date.now() - AG.heard > 1500) tick(); }, 1000);
    document.addEventListener('visibilitychange', wake); addEventListener('online', wake); addEventListener('pageshow', wake);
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
    if (ev.type === 'step') { AG.step = ev.n; AG.mark = L.parts.length; AG.again = ''; return; }
    if (ev.type === 'again') { // this step is done once more: take off what had arrived of it
      const k = AG.mark || 0; L.parts = [...L.parts.slice(0, k), ...L.parts.slice(k).filter(p => p.kind === 'steer')]; AG.again = ev.text || ''; return;
    }
    if (ev.type !== 'usage' && ev.type !== 'steer') AG.again = '';
    if (ev.type === 'thinking') { if (last && last.kind === 'thinking') last.text += ev.delta; else L.parts.push({ kind: 'thinking', text: ev.delta }); }
    else if (ev.type === 'text') { if (last && last.kind === 'text') last.text += ev.delta; else L.parts.push({ kind: 'text', text: ev.delta }); }
    else if (ev.type === 'tool_call') L.parts.push({ kind: 'tool', id: ev.id, name: ev.name, input: ev.input });
    else if (ev.type === 'tool_result') { const p = L.parts.find(x => x.id === ev.id); if (p) { p.summary = ev.summary; p.hits = ev.hits; p.error = ev.error; if (ev.charts && ev.charts.length) p.charts = ev.charts; } }
    else if (ev.type === 'steer') { L.parts.push({ kind: 'steer', text: ev.text }); }
    else if (ev.type === 'status') AG.status = ev.text;
    else if (ev.type === 'usage') { AG.turnCost = ev.turn_cost; AG.threadCost = ev.thread_cost; }
    else if (ev.type === 'error') L.parts.push({ kind: 'note', text: ev.text, error: true });
    else if (ev.type === 'file') L.parts.push({ kind: 'file', name: ev.name, mime: ev.mime, size: ev.size });
  }
  async function finishRun() {
    await loadThread(AG.thread); // throws when the computer cannot be reached: poll tries again, and the run keeps its place
    if (AG.running) return;      // another device already asked the next question
    AG.stopping = false; AG.unseen = S.tab !== 'agent';
    try {
      const lastA = [...AG.display].reverse().find(x => x.role === 'assistant') || {}, sm = lastA.summary || {}, ideas = sm.ideas_logged;
      const edits = (lastA.parts || []).filter(p => p.kind === 'tool' && /^set_(rebalance_rule|rebalance_group|trade_plan)$/.test(p.name) && !p.error);
      if (edits.length) { toast('The agent changed your dashboard · see the Trades page'); afterPlanChange(edits.some(p => p.name !== 'set_trade_plan')); }
      loadThreads(); loadPipeline(); if (AG.side === 'journal') loadJournal(); if (AG.side === 'memory') loadMemory(); if (AG.side === 'reports') loadReports();
      const open = AG.unseen ? ' · open Agent to read' : '';
      toast(sm.status === 'stopped' ? 'Stopped. What it found so far is kept.' : ['error', 'interrupted', 'limit'].includes(sm.status) ? `The agent could not finish. Nothing is lost: press Continue${open}` : `Research finished${ideas ? ` · ${plural(ideas, 'idea')} logged` : ''}${open}`, ['error', 'interrupted'].includes(sm.status));
    } catch (e) { console.error(e); }
  }
  // Reads what is new about the run. Whatever goes wrong here, the next round tries again: the run itself is on the computer.
  async function poll() {
    clearTimeout(AG.timer);
    const id = AG.thread; if (!id || AG.polling) return;
    AG.polling = true;
    try {
      const r = await agGet(`/api/agent/events?thread=${encodeURIComponent(id)}&since=${AG.seq}`, 12000);
      AG.heard = Date.now();
      if (AG.thread !== id || !AG.running) return;
      if (AG.run && r.run && r.run !== AG.run) await loadThread(id); // a newer run: start reading it from the top
      else {
        r.events.forEach(ev => { try { applyEvent(ev); } catch (e) { console.error('Event skipped', ev.type, e); } });
        AG.seq = r.next; if (r.run) AG.run = r.run;
        if (r.usage) AG.threadCost = r.usage.cost_usd || AG.threadCost;
        if (r.events.some(e => e.type === 'done') || (!r.running && r.events.length === 0)) await finishRun();
      }
      AG.misses = 0;
    } catch (e) { AG.misses = (AG.misses || 0) + 1; console.warn('Agent: no update', e); }
    finally {
      AG.polling = false;
      if (AG.running) AG.timer = setTimeout(poll, AG.misses ? Math.min(8000, 700 * AG.misses) : document.hidden ? 3000 : 450);
    }
    tick();
  }
  // also between rounds: the clock keeps running, and the page says so when it has had no contact for a while
  function tick() {
    AG.offline = AG.running && (AG.misses > 1 || Date.now() - (AG.heard || 0) > 5000) && !document.hidden;
    try { drawMsgs(); } catch (e) { console.error(e); }
  }
  // back from another app, another network or sleep: look at once instead of waiting for the next round
  const wake = () => { if (AG.running && !document.hidden) { AG.misses = 0; poll(); } };
  async function loadThread(id) {
    const t = await agGet(`/api/agent/thread?id=${encodeURIComponent(id)}`);
    AG.thread = t.id; AG.mode = t.mode || ''; store.set('agThread', t.id); AG.threadCost = t.usage?.cost_usd || 0; AG.loadErr = ''; AG.run = t.run || '';
    if (t.running) { // rebuild the live answer from the event log
      const lastA = t.display[t.display.length - 1], has = lastA && lastA.role === 'assistant';
      AG.display = has ? t.display.slice(0, -1) : t.display; AG.live = { role: 'assistant', parts: [] }; AG.seq = 0; AG.mark = 0; AG.again = ''; AG.heard = Date.now(); AG.running = true; AG.turnCost = 0;
      AG.startedAt = lastA && lastA.at ? new Date(lastA.at).getTime() : Date.now(); AG.step = 0; clearTimeout(AG.timer); AG.timer = setTimeout(poll, 50);
    } else { AG.display = t.display || []; AG.live = null; AG.running = false; }
  }
  // open a conversation from the list, and say so when that fails instead of showing an empty screen
  async function openThread(id) {
    AG.follow = true;
    try { await loadThread(id); }
    catch (e) { AG.thread = id; AG.display = []; AG.live = null; AG.loadErr = e.message === '404' ? 'It is no longer on your computer, or its file is damaged.' : 'The dashboard did not send it. The conversation itself is saved.'; }
    drawMsgs(); drawSide();
  }
  async function loadThreads() { try { AG.threads = (await agGet('/api/agent/threads')).threads; drawSide(); } catch (e) { /* server offline */ } }
  async function loadMemory() { try { AG.memory = (await agGet('/api/agent/memory')).files; drawSide(); } catch (e) { /* ignore */ } }
  async function loadReports() { try { AG.reports = (await agGet('/api/agent/reports')).reports; drawSide(); } catch (e) { /* ignore */ } }
  async function loadJournal() { try { AG.journal = (await agGet('/api/agent/journal')).entries; drawSide(); } catch (e) { /* ignore */ } }

  async function agSend(text, mode = AG.thread ? '' : AG.start) {
    text = (text || '').trim(); if (!text || AG.sending || AG.stopping) return;
    const clear = () => { const ta = $('#ag-input'); if (ta) ta.value = ''; AG.draft = ''; };
    AG.follow = true;
    if (AG.running) { // a new direction for the run that is going on
      AG.sending = true; drawControls();
      try {
        const r = await agPost('/api/agent/steer', { thread_id: AG.thread, message: text });
        if (r.accepted) clear(); else toast('It was just finishing. Send it again as a new question.', true);
      } catch (e) { toast('Could not send: ' + e.message, true); }
      AG.sending = false; drawControls(); return;
    }
    await agStart({ message: text, mode }, text, mode, clear);
  }
  const agResume = () => { if (canResume()) { AG.follow = true; agStart({ resume: true }, '', AG.mode); } };
  async function agStart(body, text, mode, clear) {
    AG.sending = true; drawControls();
    try {
      const r = await agPost('/api/agent/send', { thread_id: AG.thread, snapshot: agentSnapshot(), ...body });
      if (AG.thread !== r.thread_id) { AG.display = []; AG.mode = mode; }
      AG.thread = r.thread_id; store.set('agThread', r.thread_id); AG.loadErr = '';
      if (text) AG.display = [...AG.display, { role: 'user', text }];
      Object.assign(AG, { live: { role: 'assistant', parts: [] }, running: true, seq: 0, mark: 0, run: r.run || '', again: '', misses: 0, heard: Date.now(), offline: false, turnCost: 0, status: 'Starting', startedAt: Date.now(), step: 0, unseen: false, sending: false });
      if (clear) clear();
      drawMsgs(); loadThreads(); poll();
    } catch (e) { toast('Could not start: ' + e.message, true); }
    AG.sending = false; drawControls();
  }
  async function agStop() {
    if (!AG.thread || !AG.running || AG.stopping) return;
    AG.stopping = true; drawMsgs();
    try { await agPost('/api/agent/stop', { thread_id: AG.thread }); } catch (e) { AG.stopping = false; toast('Could not stop: ' + e.message, true); drawMsgs(); }
  }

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
      const stIcon = t => (t.running ? '<span class="spin-dot"></span>' : `<span class="ag-st-i ${(ST_LABEL[(t.last || {}).status] || ST_LABEL.done)[0]}">${{ stopped: '■', limit: '■', error: '!', interrupted: '!' }[(t.last || {}).status] || '✓'}</span>`);
      body = `<button class="btn primary ag-new" id="ag-new">+ New research</button>` + (AG.threads.length ? AG.threads.map(t => `<div class="ag-th ${t.id === AG.thread ? 'on' : ''}" data-th="${esc(t.id)}"><div class="ag-th-t">${stIcon(t)}<span class="ag-th-tt">${t.mode === 'money' ? '<span class="pill">My money</span> ' : ''}${esc(t.title || 'Untitled')}</span></div>${t.running ? '<div class="ag-th-h mut">Working…</div>' : (t.last || {}).headline ? `<div class="ag-th-h">${esc(t.last.headline)}</div>` : ''}<div class="ag-th-m">${esc(F.ago(t.updated))}${(t.last || {}).ideas ? ` · ${plural(t.last.ideas, 'idea')}` : ''} · $${Number(t.cost_usd || 0).toFixed(2)}<button class="ag-x" data-del="${esc(t.id)}" title="Delete conversation" aria-label="Delete conversation">✕</button></div></div>`).join('') : '<p class="mut ag-pad">No conversations yet.</p>');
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
    const nb = $('#ag-new', box); if (nb) nb.addEventListener('click', () => { if (AG.running) return toast('Wait for the current research to finish, or stop it.'); AG.thread = null; store.set('agThread', null); AG.display = []; AG.live = null; AG.threadCost = 0; AG.loadErr = ''; drawMsgs(); drawSide(); $('#ag-input')?.focus(); });
    $$('[data-th]', box).forEach(d => d.addEventListener('click', async e => { if (e.target.closest('[data-del]')) return; if (AG.running && d.dataset.th !== AG.thread) return toast('Wait for the current research to finish, or stop it.'); await openThread(d.dataset.th); }));
    $$('[data-del]', box).forEach(b => b.addEventListener('click', async () => { if (!confirm('Delete this conversation? Memory and journal entries stay.')) return; try { await agPost('/api/agent/thread/delete', { thread_id: b.dataset.del }); if (AG.thread === b.dataset.del) { AG.thread = null; AG.display = []; AG.live = null; drawMsgs(); } loadThreads(); } catch (e) { toast('Delete failed', true); } }));
    $$('[data-memdel]', box).forEach(b => b.addEventListener('click', async () => { if (!confirm(`Delete memory file ${b.dataset.memdel}?`)) return; await agPost('/api/agent/memory/delete', { path: b.dataset.memdel }); loadMemory(); }));
  }

  // ---------------------------------------------------------------- research pipeline (shown on Ideas)
  const DK_STEP = { queued: ['Not started', 'info'], planned: ['Plan ready', 'info'], perfect: ['Perfect world tested', 'warn'], real: ['Real world tested', 'warn'] };
  const DK_VERDICT = { pursue: ['Worth pursuing', 'good'], not_now: ['Not now', 'warn'], reject: ['Rejected', 'warn'], cannot_test: ['Could not be tested', 'info'] };
  const topicAsk = (t, plan) => `${plan ? 'Write the test plan for' : 'Develop'} this topic from my research desk (${t.id}): "${t.text}".${t.paper ? ' It comes from a paper I picked.' : ' It is my own. If it states a rule, test exactly that rule first and the variations next to it; if it is a loose idea, find its strongest version.'}${t.note ? ` My note: "${t.note}".` : ''} ${plan ? 'Only write the plan with plan_topic, then show it to me and ask what to change. Do not test yet.' : `${t.plan ? 'Follow the plan that is on the desk.' : 'Plan first.'} Then test it in a perfect world, and only if that passes in the real world. If it is tradeable, find a fund and take it into the pipeline. Record the conclusion.`}`;
  const deskCall = async (what, body) => { try { const r = await agPost('/api/agent/desk/' + what, body); await loadPipeline(); return r; } catch (e) { toast(e.message, true); return null; } };
  const pctA = x => `<b class="${x > 0 ? 'pos' : 'neg'}">${F.pct(x, 1, true)}</b>`;
  const UNI = { sp500: 'S&P 500', nasdaq100: 'Nasdaq-100', countries: 'Countries', industries: 'US industries', tickers: 'Your list' };
  const mths = m => (m % 12 === 0 ? plural(m / 12, 'year') : plural(m, 'month'));
  // A raw rule: buy the N best or worst of a group. Shows the literal version first, then luck, start dates and variations.
  function rankTable(t) {
    const p = t.perfect, r = t.real, m = p.main, y = p.years || {}, st = y.starts, c = p.coverage, S = p.spec, one = m.top === 1;
    const mk = v => (v === true ? '<span class="pos">✓</span>' : v === false ? '<span class="neg">✕</span>' : '<span class="mut">–</span>');
    const row = (v, l, d) => `<tr><td>${mk(v)}</td><td class="l"><b>${l}</b><br><span class="mut">${d}</span></td></tr>`;
    const sc = x => (S.signal === 'volatility' ? `${F.pct(x, 1)} a month` : S.signal === 'distance_from_high' ? F.pct(-Math.abs(x), 0, true) : F.pct(x, 0, true));
    const per = (x, w) => (x ? `${F.pct(x.alpha, 1, true)} a year (t ${F.num(x.t, 1)}) ${w}` : 'too short to judge');
    const luck = p.best_by_luck <= 0.05, best = p.best, bAsked = best === m || (best.universe === m.universe && best.top === m.top && best.lookback === m.lookback && best.hold === m.hold);
    const gName = g => `${UNI[g.universe]}, top ${g.top}`, more = (l, b) => `<details class="dk-more"><summary>${l}</summary>${b}</details>`;
    return `<p class="dk-what"><b>${esc(p.name)}.</b> ${esc(p.description)}. ${UNI[m.universe]}, ${m.start.slice(0, 4)} to ${m.end.slice(0, 4)}.</p>
      ${y.periods ? `<div class="dk-kpis"><div><span>Your rule${S.hold[0] === 12 && S.lookback[0] === 12 && S.start_month === 1 ? ', each January' : ''}</span><b>${F.pct(y.growth, 1)}</b><small>growth a year, ${plural(y.periods, 'purchase')}</small></div><div><span>Buying the whole group</span><b>${F.pct(y.group_growth, 1)}</b><small>growth a year, same dates</small></div>
        <div><span>Better than the group</span><b>${y.won} of ${y.periods}</b><small>${plural(y.lost_money, 'time')} it lost money, worst ${F.pct(y.worst, 0, true)}</small></div>${st ? `<div><span>If you had started in another month</span><b>${F.pct(st.low, 0)} to ${F.pct(st.high, 0)}</b><small>a year; ${st.beat_group} of ${st.count} start months beat the group</small></div>` : ''}</div>` : ''}
      <div class="st-cols"><div><h3 class="st-sub">1. Perfect world ${pctA(m.alpha)}</h3><p class="note">No costs, a new purchase every month so the start date does not matter.</p><table class="st-tests"><tbody>
        ${row(p.tests.exists, 'The effect exists', `${F.pct(m.alpha, 1, true)} a year over the group at the same market risk, t ${F.num(m.t, 1)} (needs 2)`)}
        ${row(p.tests.beats_random, 'It is more than lucky picking', `better than ${F.pct(m.beats_random, 0)} of random picks among equally wild ${m.universe === 'countries' ? 'markets' : m.universe === 'industries' ? 'industries' : 'shares'} (needs 95%)`)}
        ${row(p.tests.compounds, 'Your money really grows faster', `averaged over all start months ${F.pct(m.growth, 1)} a year against ${F.pct(m.group_growth, 1)}, worst fall ${F.pct(m.drawdown, 0)}`)}
        ${p.grid.length > 1 ? row(null, 'The variations', `${F.pct(p.grid_positive, 0)} of ${p.grid.length} are positive. Best: ${gName(best)}, ${mths(best.lookback)} back, ${mths(best.hold)} held${bAsked ? ' (yours)' : ''}. ${luck ? `Luck alone ${p.best_by_luck < 0.01 ? 'almost never' : 'rarely'} gives a best one this good.` : `Luck alone gives a best one this good in ${F.pct(p.best_by_luck, 0)} of cases.`}`) : ''}
        ${p.momentum && Math.abs(p.momentum.exposure) >= 0.15 ? row(null, p.momentum.exposure > 0 ? 'It is a momentum bet' : 'It bets against momentum', `without momentum ${F.pct(p.momentum.alpha_without, 1, true)} a year is left, t ${F.num(p.momentum.t_without, 1)}`) : ''}</tbody></table></div>
      <div><h3 class="st-sub">2. Real world ${r ? pctA(r.alpha) : ''}</h3>${r ? `<p class="note">Compared with an index fund, after ${F.pct(r.cost, 1)} a year for trading and fund costs (assumed).</p><table class="st-tests"><tbody>
        ${row(r.tests.costs, 'Survives costs', `${F.pct(r.alpha, 1, true)} a year at the same market risk, t ${F.num(r.t, 1)} (needs 2)`)}
        ${row(r.tests.compounds, 'Beats the index fund', `${F.pct(r.growth, 1)} a year against ${F.pct(r.index_growth, 1)}, worst fall ${F.pct(r.drawdown, 0)} against ${F.pct(r.index_drawdown, 0)}`)}
        ${row(r.tests.later, 'Still works later', per(r.later, `${r.later_is_publication ? 'after publication' : 'in the later half'}, from ${r.later_from.slice(0, 4)}`))}
        ${row(r.tests.settings, 'Does not depend on exact settings', r.settings_positive == null ? 'no nearby versions' : `positive in ${F.pct(r.settings_positive, 0)} of nearby versions`)}
        ${c ? row(r.tests.clean_data, 'Holds where the data is complete', r.clean_data ? per(r.clean_data, `from ${r.clean_data_from.slice(0, 4)}`) : 'never complete enough to tell') : ''}
        ${row(r.tests.many_tries, 'Survives the number of ideas tried', `t ${F.num(r.t, 1)} against ${F.num(r.bar_t, 1)} for ${r.tries} strategies and variations`)}</tbody></table>
        ${r.passed ? `<p><b>Plan on ${F.pct(r.plan_edge, 1)} a year</b>, about ${F.money(r.plan_edge * D.account.invested * 0.05)} a year on a 5% position.</p>` : ''}` : `<p class="mut">${p.passed ? 'Not tested yet.' : 'Skipped: your rule shows no skill in a perfect world, so there is nothing to trade.'}</p>`}
        ${c ? `<p class="note"><b>How complete is the data?</b> ${c.survivors_only ? 'Only companies that exist today, so this looks better than it was.' : `Prices exist for ${F.pct(c.start, 0)} of the real members at the start and ${F.pct(c.end, 0)} now. Missing ones were mostly taken over or went bust, which flatters any rule.`}${p.broad && p.broad.all ? ` Check on all US shares, with every failed company: the ${S.pick === 'highest' ? 'best' : 'worst'} tenth of the past year gave ${F.pct(p.broad.all.alpha, 1, true)} a year beyond the market since ${p.broad.all.start.slice(0, 4)} (t ${F.num(p.broad.all.t, 1)}), before costs and trading monthly.` : ''}</p>` : ''}</div></div>
      ${(y.rows || []).length ? more('Every purchase', `<div class="scroll"><table><thead><tr><th class="l">Bought</th><th class="l">Pick${one ? '' : 's'}</th><th>${S.signal === 'past_return' ? 'Return before' : 'Signal'}</th><th>Return after</th><th>Whole group</th></tr></thead><tbody>${y.rows.slice().reverse().map(x => `<tr><td class="l">${esc(x.bought)}</td><td class="l">${esc(x.picks.join(', '))}${m.top > 3 ? ', …' : ''}</td><td>${sc(x.score)}</td><td class="${x.return >= x.group ? 'pos' : 'neg'}">${F.pct(x.return, 0, true)}</td><td>${F.pct(x.group, 0, true)}</td></tr>`).join('')}</tbody></table></div>`) : ''}
      ${p.grid.length > 1 ? more(`All ${p.grid.length} variations`, `<div class="scroll"><table><thead><tr><th class="l">Group</th><th>Look back</th><th>Hold</th><th>Beyond the group</th><th>t</th><th>Growth</th><th>Group</th><th>Beats random</th></tr></thead><tbody>${p.grid.map(g => `<tr><td class="l">${gName(g)}</td><td>${mths(g.lookback)}</td><td>${mths(g.hold)}</td><td class="${g.alpha > 0 ? 'pos' : 'neg'}">${F.pct(g.alpha, 1, true)}</td><td>${F.num(g.t, 1)}</td><td>${F.pct(g.growth, 1)}</td><td>${F.pct(g.group_growth, 1)}</td><td>${F.pct(g.beats_random, 0)}</td></tr>`).join('')}</tbody></table></div>`) : ''}
      ${(p.notes || []).length ? `<p class="note">${p.notes.map(esc).join('. ')}.</p>` : ''}`;
  }
  function testTable(t) {
    const p = t.perfect, r = t.real; if (!p) return '';
    if (p.spec && p.spec.kind === 'rank') return rankTable(t);
    const per = (x, w) => (x ? `${F.pct(x.alpha, 1, true)} (t ${F.num(x.t, 1)}) ${w}` : 'too short to judge'), mk = v => (v === true ? '<span class="pos">✓</span>' : v === false ? '<span class="neg">✕</span>' : '<span class="mut">–</span>');
    const when = x => `${x.later_is_publication ? 'after publication' : 'in the later half'}, from ${x.later_from.slice(0, 4)}`;
    const row = (v, l, d) => `<tr><td>${mk(v)}</td><td class="l"><b>${l}</b><br><span class="mut">${d}</span></td></tr>`;
    return `<p class="dk-what"><b>${esc(p.name)}.</b> ${esc(p.description)}. US data ${p.start.slice(0, 4)} to ${p.end.slice(0, 4)}.</p><div class="st-cols">
      <div><h3 class="st-sub">1. Perfect world ${pctA(p.alpha)}</h3><p class="note">${p.timing ? 'No costs.' : 'Long and short, no costs.'} Is there any alpha?</p><table class="st-tests"><tbody>
        ${row(p.tests.exists, 'The effect exists', `${F.pct(p.alpha, 1, true)} a year over the market, t ${F.num(p.t, 1)} (needs 2)`)}
        ${row(p.tests.not_momentum, 'It is not momentum', `${F.pct(p.alpha_ex_momentum, 1, true)} a year without momentum, t ${F.num(p.t_ex_momentum, 1)}`)}
        ${row(p.is_new ? true : null, p.is_new ? 'It adds something new' : 'It looks like a known premium', `${F.pct(p.alpha_beyond_known, 1, true)} a year beyond size, value, profitability, investment and momentum, t ${F.num(p.t_beyond_known, 1)}`)}
        ${p.timing ? row(null, 'How often it is in the market', `${F.pct(p.timing.share_of_time_held, 0)} of the time, ${p.timing.times_bought} times. Average month when in ${F.pct(p.timing.average_month_held, 1, true)}, when out ${F.pct(p.timing.average_month_not_held, 1, true)}`) : ''}
        ${row(null, 'Later on', per(p.later, when(p)))}</tbody></table></div>
      <div><h3 class="st-sub">2. Real world ${r ? pctA(r.alpha) : ''}</h3>${r ? `<p class="note">Long only, after ${F.pct(r.cost, 1)} a year for trading and fund costs (assumed).</p><table class="st-tests"><tbody>
        ${row(r.tests.costs, 'Survives costs without short selling', `${F.pct(r.alpha, 1, true)} a year, t ${F.num(r.t, 1)} (needs 2)`)}
        ${row(r.tests.later, 'Still works later', per(r.later, when(r)))}
        ${row(r.tests.settings, 'Does not depend on exact settings', r.settings_positive == null ? 'no nearby versions' : `positive in ${F.pct(r.settings_positive, 0)} of nearby versions`)}
        ${row(r.tests.many_tries, 'Survives the number of ideas tried', `t ${F.num(r.t, 1)} against ${F.num(r.bar_t, 1)} for ${r.tries} strategies`)}</tbody></table>
        ${r.passed ? `<p><b>Plan on ${F.pct(r.plan_edge, 1)} a year</b>, about ${F.money(r.plan_edge * D.account.invested * 0.05)} a year on a 5% position.</p>` : ''}` : `<p class="mut">${p.passed ? 'Not tested yet.' : 'Skipped: without alpha in a perfect world there is nothing to trade.'}</p>`}</div></div>`;
  }
  function paperRow(p) {
    const on = AG.dkOpen === p.id;
    return `<div class="st ${on ? 'on' : ''}"><button class="st-h" data-dk="${esc(p.id)}" aria-expanded="${on}"><span class="st-n"><b>${esc(p.title)}</b><span class="mut">${esc((p.authors || []).slice(0, 3).join(', '))}${(p.authors || []).length > 3 ? ' and others' : ''} · ${p.year || ''}${p.venue ? ' · ' + esc(p.venue) : ''}${p.citations ? ` · cited ${p.citations}×` : ''}</span><span class="dk-claim">${esc(p.claim)}</span></span><span class="badge-s ${p.testable === 'yes' ? 'good' : p.testable === 'partly' ? 'warn' : 'info'}">${{ yes: 'Testable here', partly: 'Partly testable', no: 'Not testable here' }[p.testable] || ''}</span></button>
      ${on ? `<div class="st-body"><div class="st-cols"><div><h3 class="st-sub">Abstract</h3><p>${esc(p.abstract)}</p>${/^https:\/\//.test(p.url || '') ? `<p><a href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">Open the paper ↗</a></p>` : ''}</div>
        <div><h3 class="st-sub">The scout's reading</h3><p><b>Why it should work.</b> ${esc(p.mechanism)}</p><p><b>Why for you.</b> ${esc(p.why_you)}</p><p><b>How to test it.</b> ${esc(p.how_to_test)}</p><p><b>Main doubt.</b> ${esc(p.doubts)}</p></div></div>
        ${p.status === 'new' ? `<div class="pl-act"><input class="dk-note" id="dk-note" maxlength="600" placeholder="Optional: your angle on this paper" aria-label="Your angle on this paper"><button class="btn primary" data-dk-do="develop" data-id="${esc(p.id)}">Develop this</button><button class="btn ghost" data-dk-do="skip" data-id="${esc(p.id)}">Skip</button></div>` : p.status === 'skipped' ? `<button class="btn" data-dk-do="restore" data-id="${esc(p.id)}">Bring back</button>` : '<p class="mut">You are developing this one.</p>'}</div>` : ''}</div>`;
  }
  function topicRow(t) {
    const on = AG.dkOpen === t.id, [l, b] = t.result ? DK_VERDICT[t.result.verdict] : DK_STEP[t.step], done = !!t.result, n = AG.desk.topics.filter(x => !x.result);
    const res = { holds: '<span class="pos">✓</span>', fails: '<span class="neg">✕</span>', unclear: '<span class="mut">?</span>' };
    return `<div class="st ${on ? 'on' : ''}"><button class="st-h" data-dk="${esc(t.id)}" aria-expanded="${on}"><span class="st-n"><b>${esc(t.text)}</b><span class="mut">${t.paper ? `Paper, ${t.paper.year || ''}` : 'Your idea'}${t.note ? ` · your note: ${esc(t.note)}` : ''}</span></span><span class="badge-s ${b}">${l}</span></button>
      ${on ? `<div class="st-body">${t.result ? `<p><b>Conclusion.</b> ${esc(t.result.conclusion)}</p>` : ''}
        ${testTable(t)}
        ${t.plan ? `<h3 class="st-sub">Test plan</h3><p>${esc(t.plan.question)}</p><table class="st-tests"><tbody>${t.plan.claims.map((c, k) => { const f = t.result && t.result.findings[k]; return `<tr><td>${f ? res[f.result] : k + 1}</td><td class="l"><b>${esc(c.claim)}</b><br><span class="mut">Test: ${esc(c.how)} Sinks if: ${esc(c.fails_if)}</span>${f ? `<br>${esc(f.finding)}` : ''}</td></tr>`; }).join('')}</tbody></table>` : '<p class="mut">Nothing tested yet. The agent first writes down what must be true and what would sink the idea, then tests that.</p>'}
        ${t.ideas.length ? `<p><b>In the pipeline:</b> ${t.ideas.map(e => `${esc(e.title)} (${PL_STAGE[e.stage][0].toLowerCase()})`).join(', ')}</p>` : ''}
        ${done && t.result.next_angles.length ? `<h3 class="st-sub">Angles to try next</h3><div class="pl-act">${t.result.next_angles.map(x => `<button class="btn" data-dk-angle="${esc(x)}">+ ${esc(x)}</button>`).join('')}</div>` : ''}
        <div class="pl-act dk-foot">${done ? '' : `<button class="btn primary" data-dk-run="${esc(t.id)}">${t.plan ? 'Run this plan' : 'Develop now'}</button>${t.perfect ? '' : `<button class="btn" data-dk-plan="${esc(t.id)}">${t.plan ? 'Change the plan' : 'Show me the plan first'}</button>`}<button class="btn ghost" data-dk-note="${esc(t.id)}">${t.note ? 'Edit note' : 'Add a note'}</button>${n.length > 1 && n[0].id !== t.id ? `<button class="btn ghost" data-dk-do="first" data-id="${esc(t.id)}">Move to top</button>` : ''}`}<button class="btn ghost" data-dk-do="remove" data-id="${esc(t.id)}">Remove</button></div></div>` : ''}</div>`;
  }
  const DK_TRY = ['Buy last year’s best S&P 500 share and hold it for a year', 'Buy the market after it fell 20% in half a year', 'The calmest shares beat the wildest ones', 'Buy the worst stock market of the past three years'];
  function drawDesk() {
    const box = $('#dk-box'); if (!box) return;
    if (!AG.desk) { box.innerHTML = `<p class="mut">${AG.plErr ? 'The research desk could not be loaded. Refresh the page to try again.' : 'Loading…'}</p>`; return; }
    const { papers, topics } = AG.desk, fresh = papers.filter(p => p.status === 'new'), skipped = papers.filter(p => p.status === 'skipped'), open = topics.filter(t => !t.result), done = topics.filter(t => t.result);
    const ideas = (AG.pipeline || []).filter(e => PL_STAGE[e.stage][2]).length, tab = AG.deskTab;
    const keep = $('#dk-in', box) ? $('#dk-in', box).value : '';
    const tabs = [['explore', 'Explore', plural(fresh.length, 'paper') + ' to review'], ['develop', 'Develop', plural(open.length, 'topic') + ' to test'], ['decide', 'Decide', plural(ideas, 'idea') + ' in the pipeline']];
    const more = (rows, label, fn) => (rows.length ? `<details class="pl-done"><summary>${label}</summary><div class="st-list">${rows.map(fn).join('')}</div></details>` : '');
    box.innerHTML = `<div class="dk-entry"><label for="dk-in">What do you want to find out?</label>
      <textarea id="dk-in" rows="2" maxlength="1000" placeholder="A rule to test, as you would say it to a friend. Or a theme to read about."></textarea>
      <div class="dk-try"><span class="mut">For example</span>${DK_TRY.map(x => `<button type="button" data-dk-try="${esc(x)}">${esc(x)}</button>`).join('')}</div>
      <div class="pl-act"><button class="btn primary" id="dk-test">Test this</button><button class="btn" id="dk-scout">Find papers on this</button><button class="btn ghost" id="dk-add">Save for later</button></div></div>
      <div class="dk-tabs" role="tablist">${tabs.map(([k, l, d], i) => `<button role="tab" aria-selected="${tab === k}" class="${tab === k ? 'on' : ''}" data-dk-tab="${k}"><b>${i + 1}. ${l}</b><span>${d}</span></button>`).join('')}</div>
      ${tab === 'explore' ? `<p>A scout reads the academic literature and brings back papers with their abstracts. You pick what is worth developing. Leave the box empty to let it look at what your portfolio lacks.</p>
        ${fresh.length ? `<div class="st-list">${fresh.map(paperRow).join('')}</div>` : '<p class="mut">No papers waiting for you.</p>'}${more(skipped, `${plural(skipped.length, 'paper')} skipped`, paperRow)}`
      : tab === 'develop' ? `<p>Each topic gets a plan, then a test in a perfect world without costs. Only if there is alpha does it get tested as something you could really trade.</p>
        ${open.length ? `<div class="st-list">${open.map(topicRow).join('')}</div>` : '<p class="mut">Nothing to develop yet. Type a hypothesis above, or pick a paper under Explore.</p>'}${more(done, `${plural(done.length, 'topic')} finished`, topicRow)}` : '<div id="pl-box"></div>'}`;
    const inp = $('#dk-in', box); if (inp) inp.value = keep;
    $$('[data-dk-tab]', box).forEach(b => b.addEventListener('click', () => { AG.deskTab = b.dataset.dkTab; store.set('agDeskTab', AG.deskTab); drawDesk(); $(`[data-dk-tab="${AG.deskTab}"]`).focus(); }));
    $$('.pl-done', box).forEach((d, k) => { d.open = !!(AG.dkMore || {})[tab + k]; d.addEventListener('toggle', () => { (AG.dkMore = AG.dkMore || {})[tab + k] = d.open; }); });
    $$('[data-dk]', box).forEach(b => b.addEventListener('click', () => { AG.dkOpen = AG.dkOpen === b.dataset.dk ? null : b.dataset.dk; drawDesk(); $(`[data-dk="${b.dataset.dk}"]`)?.focus(); }));
    $$('[data-dk-try]', box).forEach(b => b.addEventListener('click', () => { inp.value = b.dataset.dkTry; inp.focus(); }));
    const scout = () => { const x = inp.value.trim(); inp.value = ''; agAsk(x ? `Explore the academic research on this theme and put the best papers on my desk: ${x}` : 'Explore the academic research for ideas that address what my portfolio lacks, and put the best papers on my desk.', 'scout'); };
    const add = async (text, run) => {
      if (text.trim().length < 5) { toast('Write a few words first'); inp.focus(); return; }
      const same = topics.find(t => !t.result && t.text.toLowerCase() === text.trim().replace(/\s+/g, ' ').toLowerCase()), r = same ? { topic: same } : await deskCall('add', { text }); if (!r) return;
      AG.dkOpen = r.topic.id; AG.deskTab = 'develop'; store.set('agDeskTab', 'develop'); const i2 = $('#dk-in'); if (i2) i2.value = ''; drawDesk();
      if (run) agAsk(topicAsk(r.topic, false)); else toast('Saved under Develop');
    };
    $('#dk-scout', box).addEventListener('click', scout);
    $('#dk-add', box).addEventListener('click', () => add(inp.value, false));
    $('#dk-test', box).addEventListener('click', () => add(inp.value, true));
    inp.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); add(inp.value, true); } });
    const topic = id => topics.find(t => t.id === id);
    $$('[data-dk-run]', box).forEach(b => b.addEventListener('click', () => agAsk(topicAsk(topic(b.dataset.dkRun), false))));
    $$('[data-dk-plan]', box).forEach(b => b.addEventListener('click', () => agAsk(topicAsk(topic(b.dataset.dkPlan), true))));
    $$('[data-dk-angle]', box).forEach(b => b.addEventListener('click', () => add(b.dataset.dkAngle)));
    $$('[data-dk-note]', box).forEach(b => b.addEventListener('click', () => { const t = topic(b.dataset.dkNote); const x = prompt('What should the agent keep in mind for this topic?', t.note || ''); if (x !== null) deskCall('note', { id: t.id, text: x }); }));
    $$('[data-dk-do]', box).forEach(b => b.addEventListener('click', async () => {
      const what = b.dataset.dkDo; if (what === 'remove' && !confirm('Remove this topic with its plan and test results?')) return;
      const r = await deskCall(what, { id: b.dataset.id, note: ($('#dk-note', box) || {}).value });
      if (r && what === 'develop') { AG.deskTab = 'develop'; store.set('agDeskTab', 'develop'); AG.dkOpen = r.topic.id; drawDesk(); toast('Added to Develop'); }
    }));
    drawPipeline();
  }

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
  async function loadPipeline() { try { const r = await agGet('/api/agent/pipeline'); AG.pipeline = r.ideas; AG.desk = { papers: r.papers, topics: r.topics }; AG.plErr = false; } catch (e) { AG.plErr = true; } drawDesk(); }

  const AG_PROMPTS = [
    ['Run the pipeline', 'Run my research pipeline. First review every idea that is due. Then develop the open topics on my research desk in my order, at most two. If the pipeline is empty, look in the journal for open buy ideas that still make sense and are not done yet, and file only those. Only if there are no open topics, look for at most two new ideas that address what my portfolio actually lacks. Argue against each one, file the ones that survive, and move each open idea as far as the evidence allows. End with what is ready for my decision, what you rejected and why, and what we wait for.'],
    ['Trade ideas', 'Give me this month’s trade ideas. Start from the Next-trades framework, test the best candidates and any better instruments you can find with analyze_security, check fundamentals and recent news, respect my cash buffer and rebalancing targets, and log each idea.'],
    ['Explore research', 'Explore the academic research for ideas that address what my portfolio lacks, and put the best papers on my desk.', 'scout'],
    ['New strategy', 'Develop one new investment strategy for my portfolio from economic logic, not from what went up. Start with what my portfolio lacks, write down a few candidate mechanisms with who is on the other side of each, drop the weak ones, then test the best one or two with test_strategy. Argue against the survivor, and give me a pilot size with kill criteria, or tell me plainly that nothing is good enough.'],
    ['Weakest holding', 'Deep-dive my weakest holding on fundamentals and quant combined. Is the thesis still intact? Hold, top up or trim, and why?'],
    ['Company deep-dive', 'Run a full equity research deep-dive on the largest single company I own through my ETFs: business quality, valuation (peers, DCF and reverse DCF), estimate revisions and news, portfolio fit, bear/base/bull scenarios, with charts. Save it as a report.'],
    ['Close my gaps', 'Find UCITS ETFs available on Trading 212 that close my biggest factor and fundamental gaps versus the target (profitability, investment, market beta, ROE) without chasing momentum. Compare the 3 best.'],
    ['Stress test', 'Where is my portfolio most fragile right now (concentration, country, currency, factor and tail risk)? What is the cheapest fix?'],
    ['Review my calls', 'Review the research journal: how have past ideas done versus the benchmark, what did you get right or wrong, and what do you change in your process? Update your memory with the lessons.'],
  ];

  const agCfgText = () => `Remembers you · web ${AG.cfg.web_search ? 'on' : 'off'} · never trades`;
  const modelName = id => ((AG.cfg.models || []).find(m => m.id === id) || { name: id }).name;
  const effortName = id => ((AG.cfg.efforts || []).find(e => e.id === id) || { name: id }).name;
  const DEPTH_NOTE = { low: 'Short thinking. Good for a quick look-up.', medium: 'A good balance for most questions.', high: 'Thinks longer and checks more. Costs more.', xhigh: 'For the hardest questions. Clearly more expensive.' };
  // model, depth and cost limit: used from the next question on
  function drawChoices() {
    const b = $('#ag-model'), box = $('#ag-choices'); if (!b || !AG.cfg || !AG.cfg.models) return;
    const c = AG.cfg, own = (list, v, name) => (list.some(x => x[0] === v) ? list : [[v, name], ...list]);
    b.hidden = !c.configured; b.textContent = `${modelName(c.model)} · ${effortName(c.effort)}`; b.setAttribute('aria-expanded', !!AG.choosing);
    box.hidden = !AG.choosing; if (!AG.choosing) { box.innerHTML = ''; return; }
    const note = (c.models.find(m => m.id === c.model) || {}).note || 'Set in config.toml';
    box.innerHTML = `<div><b>Model</b>${seg('agModel', own(c.models.map(m => [m.id, esc(m.name)]), c.model, esc(c.model)), c.model)}<span class="mut">${esc(note)}</span></div>
      <div><b>Depth</b>${seg('agEffort', own(c.efforts.map(e => [e.id, esc(e.name)]), c.effort, esc(c.effort)), c.effort)}<span class="mut">${esc(DEPTH_NOTE[c.effort] || '')}</span></div>
      <div><b>Cost limit per question</b>${seg('agLimit', own(c.cost_limits.map(x => ['$' + x, '$' + x.toFixed(2)]), '$' + c.max_cost_per_turn_usd, '$' + Number(c.max_cost_per_turn_usd).toFixed(2)), '$' + c.max_cost_per_turn_usd)}<span class="mut">From here on it gets no more data and writes its answer, which can take it a little over.</span></div>
      <p class="mut">Used from your next question on.</p>`;
    const pick = d => async () => { try { AG.cfg = await agPost('/api/agent/settings', d); } catch (e) { toast('Could not save: ' + e.message, true); } drawChoices(); };
    bindSegs(box, { agModel: v => pick({ model: v })(), agEffort: v => pick({ effort: v })(), agLimit: v => pick({ max_cost_per_turn_usd: Number(String(v).slice(1)) })() });
  }
  function renderAgent(el) {
    if (!LIVE) {
      el.innerHTML = card('Research agent', `<p>The agent runs in the live dashboard, because it needs the local server to call the Claude API with the key in <code>.env</code> (the key never goes to the browser). Run <code>python -m portfolio_dashboard serve</code> and come back to this tab.</p>`);
      return;
    }
    el.innerHTML = `
      <div class="ag-wrap">
        <aside class="ag-side card" id="ag-side"></aside>
        <section class="ag-main card">
          <div class="ag-head"><div><div class="ag-title">Research agent</div><div class="card-s" id="ag-cfg">Connecting…</div></div><div class="ag-head-r"><button class="btn ghost" id="ag-model" aria-controls="ag-choices" aria-expanded="false" title="Choose the model, how deep it thinks and the cost limit" hidden></button><div class="card-s" id="ag-cost"></div></div></div>
          <div id="ag-choices" hidden></div>
          <div class="ag-scroll"><div class="ag-msgs" id="ag-msgs" tabindex="0" aria-label="Conversation"></div><button class="btn" id="ag-latest" hidden>↓ Latest</button></div>
          <div id="ag-kind" hidden>${seg('agKind', [['', 'Research'], ['money', 'My money']], AG.start)}</div>
          <div class="ag-quick"></div>
          <div class="ag-compose"><textarea id="ag-input" rows="2" aria-label="Message to the agent">${esc(AG.draft)}</textarea><button class="btn stop" id="ag-stop" hidden>Stop</button><button class="btn primary" id="ag-send">Send</button></div>
        </section>
      </div>`;
    AG.unseen = false;
    AG.follow = true; fitChat(); drawSide(); drawMsgs();
    $('#ag-model', el).addEventListener('click', () => { AG.choosing = !AG.choosing; drawChoices(); drawControls(); });
    const ta = $('#ag-input', el);
    ta.addEventListener('input', () => { AG.draft = ta.value; });
    ta.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); agSend(ta.value); } });
    $('#ag-send', el).addEventListener('click', () => agSend(ta.value)); $('#ag-stop', el).addEventListener('click', agStop);
    const mb = $('#ag-msgs', el); const setFollow = f => { if (f !== AG.follow) { AG.follow = f; $('#ag-latest').hidden = f; } };
    mb.addEventListener('wheel', e => { if (e.deltaY < 0 && mb.scrollTop > 0) setFollow(false); }, { passive: true });
    mb.addEventListener('scroll', () => { // any move up stops following at once; reaching the bottom starts it again
      if (mb.scrollHeight - mb.scrollTop - mb.clientHeight < 8) setFollow(true); else if (mb.scrollTop < AG.lastTop - 1) setFollow(false);
      AG.lastTop = mb.scrollTop;
    }, { passive: true });
    $('#ag-latest', el).addEventListener('click', () => { setFollow(true); mb.scrollTop = mb.scrollHeight; AG.lastTop = mb.scrollTop; });
    const quick = () => { const L = AG.start === 'money' ? MONEY_PROMPTS : AG_PROMPTS; $('.ag-quick', el).innerHTML = L.map(([l], i) => `<button class="btn ghost" data-q="${i}">${esc(l)}</button>`).join('');
      $$('[data-q]', el).forEach(b => b.addEventListener('click', () => agSend(L[+b.dataset.q][1], AG.start === 'money' ? 'money' : L[+b.dataset.q][2] || ''))); };
    quick(); bindSegs(el, { agKind: v => { AG.start = v === 'money' ? 'money' : ''; quick(); drawMsgs(); } });
    (async () => {
      try {
        AG.cfg = await agGet('/api/agent/status');
        const c = $('#ag-cfg'); if (c) c.textContent = AG.cfg.configured ? agCfgText() : 'ANTHROPIC_API_KEY missing in .env';
        drawControls(); drawChoices();
      } catch (e) { const c = $('#ag-cfg'); if (c) c.textContent = 'Server unavailable'; }
      loadThreads();
      if (AG.thread && !AG.display.length && !AG.running) { try { await loadThread(AG.thread); } catch (e) { if (e.message === '404') { AG.thread = null; store.set('agThread', null); } else AG.loadErr = 'The dashboard did not send it. The conversation itself is saved.'; } drawMsgs(); }
    })();
  }
