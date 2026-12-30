# Features

A page-by-page reference. Everything also works with `--demo`. The research agent then needs only an Anthropic API key.

**Keyboard:** `Ctrl K` or `/` search, `R` refresh, `H` blur amounts, `T` theme, `1`–`0` switch tabs, `?` all shortcuts, `Esc` closes panels.

- **Overview › Trades**: your trade plan (`data/trade_plan.json`, empty until you or the agent create one). *This month* lists the orders with amount, approximate shares, weight before → after and why; each is ticked off automatically when Trading 212 shows the fill. *Upcoming months* shows the planned trades per month (one-off and monthly), what goes to the cash buffer and to equities, and the projected weight of each target and sleeve (red = outside the band). Below that: the change log with **Undo** and your rebalancing targets.
- **Overview**: account value, latest session, real total return, P/L, cash and income, account value over time (holdings vs cash vs net deposits, plus the trading P/L line and CFD-account transfer markers; switch to *Profit & loss* to split total gain into trading P/L, interest & dividends and other), automatic insights, holdings map, biggest movers, risk at a glance.
- **Holdings**: sortable, searchable table with three views (overview / returns & risk / details), 90-day sparklines, P/L and return-vs-risk charts. Click any holding for a detail panel: price chart with your average cost and buy/sell markers, position and risk stats, factor loadings, country and sector look-through, trade list.
- **Performance**: *actual account* (time-weighted, rebuilt from your Trading 212 history) or *current holdings*, against any of six benchmarks (switch in the header): growth chart, drawdowns, calendar-year and period returns, monthly heatmap, contribution by holding, rolling returns.
- **Risk**: choose the window, VaR confidence (95/97.5/99%) and horizon (1 day to 1 month). Full metric table (volatility, Sharpe, Sortino, drawdowns, historical/parametric VaR, expected shortfall, beta, tracking error, information ratio, skew, kurtosis), return distribution, rolling volatility/beta/correlation, risk contribution per holding, correlation matrix, worst drawdowns, stress tests and a **scenario builder** with sliders.
- **Factors**: CAPM, Fama-French 3 and FF5 + Momentum loadings with confidence intervals, variance decomposition, 52-week return attribution, rolling loadings, loadings per holding.
- **Quant**: nine sections.
  - *Next trades*: a decision framework with three lenses. **Quant**: does a trade raise your Sharpe ratio, robustly across return models? **Factor**: does it move your factor loadings toward the target? **Fundamental**: does it move valuation, quality and cost toward the target? The target is a resampled max-Sharpe portfolio. The section has four parts:
    - *Gap analysis*: where you are against the target, measure by measure.
    - *What to look for*: each characteristic's direction and threshold, backed by long-run theory, out-of-sample evidence from your own data and the target.
    - *Candidate scorecard*: every fund scored on all three lenses.
    - *Trade plan*: for any amount, the buys (and optional trims) that maximise the worst-case Sharpe improvement.
    - **Not momentum:** the framework is momentum-neutral by default. Price history is used for risk only; momentum is left out of expected returns and the factor target (there is a toggle to include it). Your `[rebalance]` targets come first: a fund below its band is topped back up to target before any model trade, a fund inside its band is left alone, and sleeves (`[rebalance_groups]`) are built up within their budget. Funds inside their band are never trimmed. A loser guard blocks selling after a fall of more than 20% unless the fund is still more expensive than the world market. A Momentum check shows the correlation between scores and last year's returns.
    - **Cash buffer:** a 9-month buffer by default (months × average monthly spending), adjustable. Only cash above it is offered for investing, here and in Projection and Ideas.
  - *Projection* also lets you set how much your monthly saving rises each month (default +€10).
  - *Risk model*: GARCH(1,1) and EWMA volatility, a forecast cone, a volatility term structure with fat-tail VaR, a VaR backtest (Kupiec test and Basel traffic light), and covariance estimators compared.
  - *Extreme tails*: extreme value theory. A Generalized Pareto distribution is fitted to the worst days (peaks over threshold), giving tail VaR and expected shortfall up to 1-in-10-years with bootstrap intervals, a conditional version for tomorrow (McNeil–Frey), return-level and threshold-stability plots.
  - *Diversification*: PCA with the Marchenko-Pastur noise bound, Meucci's effective number of bets, a clustered correlation map, the absorption ratio, and correlation and beta in sell-offs.
  - *Fundamentals*: valuation (P/E, P/B, earnings yield), costs and top holdings per fund, portfolio versus benchmark, a value–growth map, and the stocks behind your funds scored on value, quality and growth.
  - *Optimiser*:
    - Portfolios: minimum variance, max Sharpe, risk parity, HRP, max diversification and 1/N.
    - Risk models: Ledoit-Wolf, factor-model or sample covariance.
    - Return models: factor premia, valuation, CAPM equilibrium or shrunk historical.
    - Funds: your own, plus index funds, plus the factor, bond and gold funds from `[analysis.candidates]`.
    - An efficient frontier and a walk-forward out-of-sample test. Any portfolio opens in the portfolio lab.
  - *Projection*: Monte Carlo (block bootstrap of real weekly returns) with monthly contributions, a goal and an option to show results in today's money.
  - *Skill or luck*: probabilistic Sharpe ratio, minimum track record length, a bootstrap interval for active return, and up and down capture.
  - *Crisis replay*: 11 historical episodes from 2000 to 2022, replayed through each portfolio's factor loadings.
- **Agent** (live dashboard only): a research agent built on Claude that combines your quant framework with fundamentals and web research.
  - **Read-only tools:** your portfolio, the Next-trades framework output, `analyze_security` for any ticker (alpha against your own portfolio under three return models, factor loadings, correlation, valuation, quality and costs, plus a verdict per lens), holding deep-dives, ticker search, risk context, and web search and page reading.
  - **Equity research:**
    - `get_financials`: five years or six quarters of statements with growth, margins, ROE, ROIC, cash conversion, leverage and dilution.
    - `dcf_valuation`: a 10-year two-stage DCF with a reverse DCF and a sensitivity grid.
    - `compare_peers` and `get_analyst_view`: estimate revisions, surprises, targets and the next earnings date.
    - The agent follows a fixed loop: question, business quality, valuation, expectations and catalysts, portfolio fit, scenarios, then a decision with kill criteria.
  - **Charts and reports:** charts (price history, fundamentals over time, or any data it assembles) appear inline in the answer. Deep-dives are saved to the Reports panel (`data/agent/reports/`). Files it creates in its sandbox (PDF, PNG) are downloaded to `data/agent/files/` and shown as attachments.
  - **Stop and steer:** *Stop* works at once and keeps what was found so far. While it works you can type a new direction and press *Steer*; it is used at the next step.
  - **Reaching it:** the **AI Ask** button in the header shows whether it's idle, working or has an answer ready. Press `A` from any page, type a question in Ctrl K, or use the "Ask the agent" buttons on a holding and on the trade plan.
  - **Editing the dashboard:** with your agreement it can change your rebalancing targets and sleeves (`[rebalance]`, `[rebalance_groups]` in `config.toml`) and the trade plan on Overview › Trades. Nothing else: no code, no other settings. Every change is validated, backed up to `data/agent/backups/`, logged in `data/agent/changes.jsonl` and can be undone from Overview › Trades. Target changes trigger a refresh by themselves.
  - **Memory:** it remembers you across conversations in `data/agent/memory/`. You can view and delete what it remembers in the Memory panel.
  - **Journal:** it logs its other calls (trims, holds, swaps) with that day's prices in `data/agent/journal.jsonl`, so it can grade them later.
  - **Limits and costs:** it cannot trade. The model, effort level and cost limit per question are set under `[agent]` in `config.toml`.
  - **Security:** the API key (`ANTHROPIC_API_KEY` in `.env`) stays on the local server.
- **Countries**: look-through exposure map (exposure / country risk premium / equity risk premium), region and sovereign-rating breakdowns, exposure vs country risk, full Damodaran country risk table, economic vs listing currency, sectors.
- **Savings**: net saving per month with 3-month average and trend, money in vs out, cumulative savings, card spending by bucket (groceries, eating out, holidays & travel, transport, clothing, …), detected trips, top merchants, every card payment (searchable), and transfers to/from the **CFD account**.
- **Activity**: monthly deposits/withdrawals/CFD transfers, investing, interest and dividends, all trades, realised P/L per position (open and closed), dividends.
- **Ideas**: a research desk with a pipeline, a strategy lab, housekeeping checks and a portfolio lab.
  - *Research desk* (live dashboard only), in three steps:
    1. **Explore.** A separate scout agent searches the academic literature on a theme you type, or on what your portfolio lacks. Titles, authors and abstracts come straight from OpenAlex, Crossref or arXiv, so every paper exists. You read the abstract and the scout's reading of it, then choose *Develop* (with your own angle if you like) or *Skip*. The scout cannot test or change anything.
    2. **Develop.** Papers you picked and ideas you add yourself, in your order. The analyst first writes a plan: what must be true and what would sink the idea. You can ask to see the plan before anything is tested. Then the server runs two tests. *Perfect world*: long against short, without costs; is there alpha, is it more than momentum, is it new? *Real world*, only if the first passed: long only, after assumed trading costs and a fund fee, since publication, for nearby versions, and against a bar that rises with every idea tried. At most three versions per topic. Each topic ends with a finding per claim, a conclusion and next angles you can add with one click.
    3. **Decide.** Tradeable ideas enter the pipeline below. For a strategy from the desk, the pipeline also checks that the fund you would buy really moves with the strategy.
    - What can be tested: US shares sorted on 14 characteristics (value, profitability, accruals, share issuance, beta, variance and others), baskets of 49 US industries, calendar rules, and factor tilts, most from 1963 or earlier (Kenneth French data library). Anything else can only be tested through a stated proxy, or is marked as not testable. Results are for US shares, while you would probably buy a European or global fund.
  - *Research pipeline* (live dashboard only): each idea has a stage: idea, watch, ready, pilot, rejected or closed. The agent must write down the logic, the other side, the strongest counter-argument and a kill rule before it can file one. To become *ready*, the server itself checks that a strategy passed the lab, that the position improves the portfolio in at least 2 of 3 return models, that valuation and quality do not disagree, that it is small (5% for a fund, 3% for a stock), and that it fits your own rebalancing bands. An idea becomes a *pilot* only when the account shows the purchase. Every open idea has a review date, at most 180 days ahead. Stored in `data/agent/pipeline.json`.
  - *Strategy lab*: seven investment strategies. Each states why the return should exist, who is on the other side and when to stop. Each is then simulated on decades of data after costs and judged on six tests: it beats a fair rival, still works after publication, works in several regions, does not depend on exact settings, is not momentum in disguise, and survives a bar that rises with the number of ideas tried. Rejected strategies stay visible. A pilot size is suggested only for a supported strategy, from cash above your buffer and after your own rebalancing targets.
  - The research agent can design a strategy and run it through the same tests. It must explain the logic first, and every attempt counts.
  - *Housekeeping*: risk hotspots, overlapping funds, spare cash and fund costs.
  - *Portfolio lab*: pick a preset or type target weights and compare return, volatility, Sharpe, drawdown and VaR against the current mix, with the trades needed to get there.
- **Method**: data sources, how each number is calculated, notes from the latest run.

## How the account history is rebuilt

Orders, transactions (deposits, withdrawals, transfers, interest, fees) and dividends are downloaded once and cached in `data/live/`. Later runs only fetch what's new. Holdings and cash are rebuilt **backwards from today's exact quantities and cash**, so the latest point always matches the account. Prices come from Yahoo Finance and are checked against your actual fill prices; reverse splits and one-day bad ticks are corrected automatically.
