# Configuration

Secrets go in `.env` (copy `.env.example`). Everything else goes in `config.toml`, which is created from `config.example.toml` on first run. Git ignores both.

## Commands

```
python -m portfolio_dashboard serve              live dashboard at http://127.0.0.1:8050
python -m portfolio_dashboard serve --port 8060  use another port
python -m portfolio_dashboard --no-email --open  build output/dashboard.html and open it
python -m portfolio_dashboard                    build and send the daily email (once per day)
python -m portfolio_dashboard --force            send again today
python -m portfolio_dashboard --to me@x.com      send only to this address
```

Add `--demo` to use the fictional account. Logs are written to `logs/run.log`.

## Settings

| Section | What it controls |
|---|---|
| `[trading212]` | `live` or `demo` (paper trading) environment |
| `[saxo]` | `sim` (test the connection) or `live`, and the redirect URL |
| `[brokers]` | `new_money`: the broker new savings go to |
| `[analysis]` | Benchmarks, history length, risk-free rate, factor region |
| `[analysis.candidates]` | Extra funds the optimiser may use |
| `[rebalance]` | Target weight and allowed band per holding, by Trading 212 ticker |
| `[rebalance_groups.<id>]` | One target for several funds, with optional buying budgets |
| `[symbols]` | Corrections when a holding is matched to the wrong Yahoo symbol |
| `[etf_lookthrough]` | Country weights for ETFs the built-in templates don't cover |
| `[spending.merchants]` | Corrections to card spending categories |
| `[agent]` | Research agent model, effort and cost limit |

A rebalancing target looks like this. A fund you don't hold yet also needs `name` and `symbol`:

```toml
[rebalance]
"IS3Nd_EQ" = { target = 10, low = 8, high = 12 }
"EUNAd_EQ" = { target = 5, low = 3, high = 7, name = "iShares Core Global Aggregate Bond EUR Hedged (Acc)", symbol = "EUNA.DE" }
```

## Saxo Bank

Optional. Saxo holdings and cash are added to the dashboard next to Trading 212, and the same listing at both brokers counts as one holding. The connection is read-only.

1. On [developer.saxo](https://www.developer.saxo) open **Apps** and create a simulation app: grant type **Code**, redirect URL `http://localhost:8765/callback`, **trading off**.
2. Put its key and secret in `.env` as `SAXO_APP_KEY` and `SAXO_APP_SECRET`, and run `python -m portfolio_dashboard saxo` (on Windows you can double-click `scripts\connect-saxo.bat`, which also asks for the keys). This tests the connection with play money, which is never added to the dashboard.
3. Under **Live Apps**, link your funded Saxo account and request a live app with the same settings.
4. Replace the key and secret in `.env`, set `environment = "live"` under `[saxo]` in `config.toml`, and run the command again.

Saxo has no permanent key, so you sign in on Saxo's own page. The dashboard renews the sign-in for as long as it runs. After it has been closed for about an hour, the banner offers **Sign in to Saxo**. Until then it shows the last known positions at current prices, also in the daily email.

If a Saxo holding is matched to the wrong market symbol, correct it under `[symbols]`, for example `"IWDA:xams" = "IWDA.AS"`.

## Daily email

1. Set `sender` and `recipients` under `[email]`.
2. For Gmail, create an [app password](https://myaccount.google.com/apppasswords) and put it in `.env` as `GMAIL_APP_PASSWORD`. For another provider, also change `smtp_host` and `smtp_port`.
3. Test it: `python -m portfolio_dashboard --to you@example.com`

The email contains your balances, and the attached dashboard contains your transactions. Set `attach_dashboard = false` to leave the attachment out.

On Windows, schedule it for weekdays at 18:00 with:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install-schedule.ps1 -Time 18:00
```

On macOS or Linux, run `python -m portfolio_dashboard` from cron with the virtual environment's Python.

## Windows shortcuts

`scripts\open-dashboard.bat` starts the dashboard without a console window. `scripts\run-daily.bat` builds the report and sends the email. Both expect the virtual environment in `.venv`.

## Research agent

Add `ANTHROPIC_API_KEY` to `.env`. Usage is billed to your Anthropic account. `max_cost_per_turn_usd` limits each question: the agent is told to finish at 80% of the limit and is stopped at 120%.

The agent can read your portfolio and the web. It can change rebalancing targets and the trade plan when you agree, and you can undo each change. It cannot trade or edit code.

With `serve --demo` the agent works on the fictional account. Its conversations, memory, targets and trade plan are kept in `data/demo/`, separate from your own.
