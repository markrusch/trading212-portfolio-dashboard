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
| `[bank]` | `own_transfers`: names that mean your own money moving |
| `[phone]` | `backend`: `local`, `supabase` or `both`, see [iPhone app](#iphone-app) |
| `[brokers]` | `new_money`: the broker new savings go to |
| `[analysis]` | Benchmarks, history length, risk-free rate, factor region |
| `[analysis.candidates]` | Extra funds the optimiser may use |
| `[rebalance]` | Target weight and allowed band per holding, by Trading 212 ticker |
| `[rebalance_groups.<id>]` | One target for several funds, with optional buying budgets |
| `[symbols]` | Corrections when a holding is matched to the wrong Yahoo symbol |
| `[etf_lookthrough]` | Country weights for ETFs the built-in templates don't cover |
| `[spending.merchants]` | Corrections to card spending categories |
| `[agent]` | Research agent model, effort and cost limit. What you choose on the Agent page wins (`data/agent/settings.json`) |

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

## Bank accounts

Optional, read-only, and shown on the **Accounts** page with your net worth. Access goes through [Enable Banking](https://enablebanking.com), a licensed service that is free for your own accounts. You approve access at your bank, and your bank password never passes through the dashboard.

1. In the Enable Banking Control Panel, add a **Production** application with redirect URL `https://localhost/bank`. Your browser downloads a `.pem` key.
2. Choose **Activate by linking accounts** and approve each account you want to see.
3. Run `python -m portfolio_dashboard bank setup`, and delete the downloaded `.pem` afterwards. On Windows you can double-click `scripts\connect-bank.bat` instead of steps 3 and 4.
4. Run `bank link Rabobank`, then `bank link Revolut`. Add a country code for a bank that is listed elsewhere, such as `bank link Trade Republic DE`. For a shared account, give your share in percent. Its payments are only read if you say so, because they include the other person's.

```
python -m portfolio_dashboard bank status           balances and how long access lasts
python -m portfolio_dashboard bank link Rabobank    approve again (banks end access after at most 180 days)
python -m portfolio_dashboard bank unlink Rabobank  end access and delete its data
```

Banks are read at most every six hours, because many allow only four background reads a day. Transfers between linked accounts and to your brokers count as neither income nor spending. Add other names of your own under `[bank] own_transfers`. Money put into a shared account is not counted as income. A Tikkie or Splitser payment you receive lowers your spending; it is not income either.

For what has no safe connection, add an amount by hand on the **Accounts** page: an open WieBetaaltWat balance, a pension, a tax refund or bill, a loan. You choose whether it counts towards your total.

The **box 3 estimate** (Dutch tax on savings and investments) uses your balances at the start of the year and the percentages of the Belastingdienst for 2027. It is for one person without a tax partner and is not tax advice. It is a range, because cash at a broker may count as bank money or as an investment.

Keys and bank data are kept in `%LOCALAPPDATA%\portfolio-dashboard` (macOS and Linux: `~/.local/share/portfolio-dashboard`), outside the project folder. They are not encrypted by the dashboard, so turn on BitLocker or FileVault.

## iPhone app

Optional. `backend` under `[phone]` in `config.toml` decides where the app gets its figures:

| | `local` | `supabase` |
|---|---|---|
| Works with the computer off | No | Yes, with the figures of the last refresh |
| Research agent, undo, refresh | Yes | No, view only |
| Reachable from the internet | No | The locked copy is, the figures are not |
| Needs | Tailscale | A free Supabase project and a web host, such as Vercel |

`both` gives you both, each with its own icon.

### From this computer (`local`)

Your computer must be on, with the dashboard running.

1. Install [Tailscale](https://tailscale.com/download) on your computer and iPhone, and sign in to both with the same account. Protect that account with two-step verification.
2. Run `python -m portfolio_dashboard phone` (or double-click `scripts\connect-phone.bat`). If Tailscale asks you to turn on HTTPS, follow its link once.
3. Restart the dashboard, open the address shown in Safari on the iPhone, tap **Add this phone** and enter the code.
4. Tap **Share**, then **Add to Home Screen**.

How it is protected:

- The server listens on your computer only. Tailscale passes on requests from your own login; other people and the public internet are refused. Never turn on Tailscale Funnel for it.
- Each phone needs a passkey, unlocked with Face ID. Adding one takes a code from your computer that works once, for ten minutes, with five tries.
- It locks as soon as it leaves the screen: when you close it, switch to another app or lock the phone. Opening it again takes Face ID. No figures are saved on the phone.
- Demo mode (*More*, then *Demo mode*) shows invented accounts, so you can show the app to others. While it is on, your computer sends this phone nothing of yours. Turning it off takes Face ID. On the computer it is in the search box (Ctrl K).
- You can use the research agent and the research desk, and undo changes. Deleting conversations, reports or memory, and signing in to a broker or bank, is only possible on the computer.
- Questions asked from the phone are limited to 10 a day (`phone_questions_per_day` under `[agent]`; 0 turns them off), on top of the cost limit per question.

Lost your phone? Remove it in the Tailscale admin console and run `python -m portfolio_dashboard phone off`.

### With the computer off (`supabase`)

After each refresh, this computer locks the figures (AES-256) and uploads them. Supabase and the web host never get the key, so they only hold text they cannot read.

1. Create a free project at [supabase.com](https://supabase.com). Under **Settings > API Keys**, copy the project URL and the **publishable** key. Never use the secret key here.
2. Run `python -m portfolio_dashboard cloud setup`. It writes `output/supabase_setup.sql`. Paste that in the project's **SQL editor** and run it.
3. Set `backend = "supabase"` (or `"both"`) under `[phone]` in `config.toml`.
4. Run `python -m portfolio_dashboard cloud app`, and put the folder `output/cloud_app` on a web host as a static site.
5. Run `python -m portfolio_dashboard cloud phone https://<address of the app>` and scan the code with your iPhone (iOS 18.4 or newer, with iCloud Keychain on). Add the phone with Face ID, then tap **Share** and **Add to Home Screen**.

Good to know:

- The copy holds everything the app shows, including bank accounts and payments you linked. It is locked before it leaves this computer.
- The QR code hands over the key. It works once, for 15 minutes. Don't share it or take a picture of it.
- Free Supabase projects pause after a week without use. Restart one in its dashboard; nothing is lost.
- Whoever can change the app page could read your figures the next time you unlock it. Use two-step verification on GitHub and on the web host.
- `cloud status` shows the last upload and any problem. `cloud reset` deletes everything at Supabase and changes the key, for a lost phone. After an update of the dashboard, run `cloud app` again and upload the folder.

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

Set `bank_data = true` under `[agent]` to let the agent see your money too:

- In every conversation: balances, monthly totals per category and the amounts you added by hand.
- Single payments only in a **My money** conversation. Anyone can put text in a payment, so that conversation has no web access, shows no links, cannot write to the agent's memory and cannot change your plan. It is stored with your bank data, outside the project folder.
- Single payments of a joint account stay out. Ask the other holder before you set `joint_payments = true`.

What the agent reads is sent to Anthropic.

With `serve --demo` the agent works on the fictional account. Its conversations, memory, targets and trade plan are kept in `data/demo/`, separate from your own.
