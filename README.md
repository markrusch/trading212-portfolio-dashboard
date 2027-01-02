# Rusch-Fund

[![Tests](https://github.com/markrusch/rusch-fund/actions/workflows/tests.yml/badge.svg)](https://github.com/markrusch/rusch-fund/actions/workflows/tests.yml)
[![Python 3.11+](https://img.shields.io/badge/python-3.11%2B-2445c8)](requirements.txt)
[![License: Apache 2.0](https://img.shields.io/badge/license-Apache%202.0-2445c8)](LICENSE)

A self-hosted dashboard that shows retail investors what they own, how it has really performed and where the risk sits, with an AI research agent that investigates ideas against your actual portfolio. It reads Trading 212, Saxo Bank and your bank accounts through their official interfaces and runs on your own computer. It cannot place trades or make payments.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/overview-dark.png">
  <img alt="Overview page: account value over time, returns, profit and loss, cash and income" src="docs/images/overview.png">
</picture>

<sub>All screenshots show the built-in demo account, which is fictional.</sub>

## Try it without an account

You need Python 3.11 or newer and an internet connection for market data.

```bash
git clone https://github.com/markrusch/rusch-fund.git
cd rusch-fund
python -m venv .venv
.venv\Scripts\activate          # macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
python -m portfolio_dashboard serve --demo
```

The dashboard opens at <http://127.0.0.1:8050>. The first build usually takes under a minute.

## What it does

| | |
|---|---|
| **Overview** | Account value you can explore by day or period, the trades to do next, a holdings map and what stands out. |
| **Real performance** | Rebuilds daily account value from your orders, deposits and dividends. Shows time-weighted and money-weighted returns against six benchmarks. |
| **Risk** | Value at risk, expected shortfall, drawdowns, volatility, risk contribution per holding, stress tests and a scenario builder. |
| **Factor analysis** | CAPM, Fama-French and momentum loadings with confidence intervals and return attribution. |
| **Look-through** | Country, sector and currency exposure underneath your ETFs, with country risk premiums. |
| **Research desk** | A scout agent searches the academic literature and brings back real papers with their abstracts. You pick one, or add your own idea. It is then tested twice: does the alpha exist in a perfect world, and is it still there after costs, long-only and since publication? |
| **Research pipeline** | Ideas move from idea to watch, ready and pilot. The dashboard reruns the evidence at each step and refuses ideas that fail, whatever the agent thinks. Every idea comes back for review. |
| **Strategy lab** | Investment strategies that start from economic logic and must survive six hard tests on decades of data. Shows what failed, too. |
| **Portfolio construction** | Rebalancing bands, an optimiser with an out-of-sample test, Monte Carlo projections and a trade planner. |
| **Accounts** | Every balance at brokers and banks with the total, your share of joint accounts, money in and out per month, payments. The total is also on top of every other page. Read-only, optional. |
| **iPhone app** | The dashboard and the research agent on your Home Screen, over your own private network and locked with Face ID. Optional. |
| **Savings and spending** | Monthly saving, card spending by category, and trips, if you use the Trading 212 card. |
| **Daily email** | Optional summary with the full dashboard attached as a single HTML file. |
| **Research agent** | Researches companies, funds and trade ideas in the context of what you already own. Optional, [see below](#research-agent). |

| Performance | Risk |
|---|---|
| ![Performance page](docs/images/performance.png) | ![Risk page](docs/images/risk.png) |
| **Factors** | **Next trades** |
| ![Factors page](docs/images/factors.png) | ![Quant page with the trade planner](docs/images/quant.png) |

See [docs/features.md](docs/features.md) for every page.

## Research agent

Ask a question such as "What is my weakest holding?" or "Would this ETF improve my portfolio?" The agent, built on Claude, plans the research, runs the analysis and answers with its evidence and the main risks.

![Research agent answering which single stock fits the portfolio worst, with a comparison table and a risk chart](docs/images/agent.png)

<sub>A real, unedited answer about the fictional demo account. It took 50 seconds and cost $0.28. It is an example, not investment advice.</sub>

![Test of the rule "buy last year's best S&P 500 share and hold it for a year": growth against the whole group, the checks it fails, and every purchase](docs/images/hypothesis.png)

<sub>A rule from the internet, tested as stated. It roughly matched the whole group, and only 2 of 12 start months beat it.</sub>

![Research desk with academic papers found by the scout agent, each with its main claim and whether it can be tested](docs/images/research-desk.png)

<sub>Papers the scout found for the theme "why boring, stable businesses are priced too cheaply". Titles, authors and abstracts come from the source, not from the model.</sub>

- **Tests your hypothesis.** Type a rule you read somewhere, such as "buy last year's best S&P 500 share and hold it for a year". It tests exactly that first, shows every purchase, then tries other groups and periods and compares it all with lucky picking.
- **Finds and tests research.** A scout brings back academic papers, you choose what to develop, and each idea is tested without costs first and as something you could really trade second.
- **Takes direction.** Add your own ideas, see the test plan before it runs, and steer or stop the agent while it works.
- **Knows your portfolio.** It works from your holdings, risk, factor exposures, cash buffer and rebalancing targets.
- **Does the analysis.** It can test how a security would fit alongside your holdings, read financial statements, run a discounted cash flow valuation, compare peers and search the web for recent news.
- **Shows its work.** Answers can include charts, and in-depth research is saved as a report.
- **Keeps a record.** It remembers your preferences and logs its ideas with that day's prices, so you can review its past calls.
- **Leaves you in control.** It cannot trade. It can update your targets and trade plan when you agree, and you can undo each change.

The agent needs your own Anthropic API key, and usage is billed to you. You set a cost limit per question. It also works with the demo account (`serve --demo`), which keeps its own separate conversations and settings. Like any AI system it can be wrong, so check its conclusions before acting on them. [Set it up](docs/configuration.md#research-agent).

## Connect your account

1. In Trading 212, go to **Settings > API (Beta)** and generate a key with **read permissions only**.
2. Copy `.env.example` to `.env` and fill in the key and secret.
3. Run `python -m portfolio_dashboard serve`.

To add a Saxo Bank account, bank accounts or the iPhone app, see [docs/configuration.md](docs/configuration.md#saxo-bank).

Your settings live in `config.toml`, created on first run. [docs/configuration.md](docs/configuration.md) covers benchmarks, rebalancing targets, the daily email and the research agent.

## Privacy and security

- The server listens on `127.0.0.1` only and refuses cross-site requests. There is no telemetry.
- Credentials stay in `.env`. Account data stays in `data/`, `output/` and `logs/`. Git ignores all of these, and `config.toml`.
- Bank keys, bank data and phone passkeys are stored outside the project folder, in your user profile. Bank data is never part of the report, so it does not reach the email or the saved HTML file. The research agent sees it only if you turn on `bank_data`; single payments then stay in separate conversations without web access.
- The iPhone app needs your Tailscale network, your login and Face ID. Nothing is open to the internet.
- If you set the iPhone app to work with the computer off, a locked copy of your figures is kept at Supabase. The key stays on your computer and phone.
- Market data requests send the ticker symbols you hold to Yahoo Finance. The live page loads everything else from your own computer; the saved HTML snapshot gets its charting library from jsDelivr.
- If you enable the daily email, the report goes through your mail provider. If you enable the research agent, the data it uses is sent to Anthropic.
- These files are not encrypted. Anyone with access to your user account can read them.

To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Data sources and limits

Prices and fundamentals come from Yahoo Finance through [yfinance](https://github.com/ranaroussi/yfinance), factor returns from the [Kenneth R. French Data Library](https://mba.tuck.dartmouth.edu/pages/faculty/ken.french/data_library.html), and country risk from [Aswath Damodaran](https://pages.stern.nyu.edu/~adamodar/). Index membership comes from [fja05680/sp500](https://github.com/fja05680/sp500) and [jmccarrell/n100tickers](https://github.com/jmccarrell/n100tickers). Each source has its own terms of use. No market data is included in this repository.

- Free market data can be late, missing or wrong. The Method page lists the problems found in each run.
- ETF country weights are approximations from built-in index templates, and you can override them.
- Results from a few years of data are uncertain. Optimiser and projection output is an estimate, not a forecast.

## Development

```bash
pip install -r requirements-dev.txt
python -m pytest
```

The tests use synthetic prices and need no network or credentials. See [CONTRIBUTING.md](CONTRIBUTING.md) and [CHANGELOG.md](CHANGELOG.md).

## Disclaimer

This software is for information and education. It is not investment advice, and its author is not acting as a financial adviser. Check any figure before relying on it. This is an independent project, not affiliated with or endorsed by Trading 212.

## License

[Apache License 2.0](LICENSE)
