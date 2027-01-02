# Changelog

## Unreleased

- The agent uses Claude Opus 5.6. Model, depth and the cost limit per question can be chosen on the Agent page
- The agent recovers by itself from a lost connection, a busy API, a data source that hangs and an answer that is cut off. What cannot be recovered is explained, and *Continue* picks it up where it stopped, also after a restart
- Fixed: a gap in price data made a chart unreadable for the browser, and with it the whole conversation: the page kept waiting for an answer that was already there
- Fixed: one conversation or message that cannot be shown no longer stops the page
- Crashes are now written to `logs/run.log` and `logs/crash.log`, and saving waits when OneDrive has a file open
- Optional bank accounts, read-only, through Enable Banking: a new *Accounts* page with net worth, your share of joint accounts, and money in and out per month
- Overview and every other page now cover all your money: bank accounts and brokers together, one line for your total worth over time split into investing and saving, every balance in one list, and money in and out including the Trading 212 card
- Amounts kept by hand on the Accounts page (WieBetaaltWat, pension, tax, loans), and a box 3 estimate from your balances at the start of the year
- Tikkies you receive lower your spending instead of counting as income, and show their description
- The agent can read your accounts and payments if you allow it, with single payments in separate conversations without web access
- Demo mode in the settings of the app shows invented accounts and amounts, so you can show it to others. The server then sends that browser nothing of yours, and on the phone it takes Face ID to turn it off
- The iPhone app locks as soon as it leaves the screen
- Optional iPhone app with the research agent and research desk, over your own Tailscale network, unlocked with Face ID, with its own Home Screen icon
- The iPhone app can also work with the computer off: set `backend = "supabase"` under `[phone]` to keep an end-to-end encrypted copy at Supabase
- One read-only connection for all brokers and banks: keys only go to their own host, and nothing can be sent that is not on a short list. Orders and payments are on none of them
- One table of everything the server answers, which also says what the phone may use, and one format for errors
- The browser now blocks any script that is not the dashboard's own, on the computer as well
- Faster: brokers are read side by side, pages are packed for the phone (about a quarter of the size), and the list of conversations is no longer read in full each time
- New repository name: `rusch-fund`. Old links keep working
- Bank keys, bank data and passkeys are kept outside the project folder, and never reach the email, the saved file or the research agent
- New design, called Rusch-Fund: a logo, an opening screen, a loading animation, light and dark themes, and a glass bar with every page in one row
- New account chart: switch between value, gain and return, read any day, and drag to measure between two dates
- Overview: *Do next* lists the open trades, and the holdings map can be coloured by session, month, year or your own result
- Trades has its own page (`P`) and shows how many are left to do
- Holdings: cash per broker, what is free to invest and the account total
- Phones get a bottom menu, and trades are shown as cards
- Much faster: charts load after the first paint and are drawn when you scroll to them, pages are kept once drawn, and the Quant calculations run in the background
- The live dashboard loads its chart library and font from your own computer, no longer from outside servers
- Fixed: blurring amounts (`H`) now also hides amounts inside sentences
- Optional Saxo Bank account, read-only: holdings and cash at both brokers in one overview
- Value, cash and share per broker on the Overview, a broker switch on Holdings, and a setting for the broker that new savings go to
- A fund held only at Saxo now counts for its rebalancing rule
- Strategy lab on the Ideas page: seven strategies with their economic logic, tested on decades of data after costs
- Test a raw hypothesis in your own words, such as "buy last year's best S&P 500 share": your exact rule first, then variations across groups, lookbacks and holding periods, compared with luck
- Index tests use the members of that time (S&P 500 since 1996, Nasdaq-100 since 2003), 21 countries and 49 industries
- Reply to the scout to have an idea tested in the same conversation
- Research desk: a scout agent finds academic papers, you pick which to develop, and each is tested in a perfect world first and in the real world second
- Add and order your own topics, see the test plan before testing, and steer the agent while it works
- Fixed the agent chat: it no longer pulls you down while you scroll, *Stop* works at once, and the input stays on screen
- Fixed the holdings map getting stuck on one tile; charts show *Reset zoom*, and the world map has zoom buttons
- Research pipeline on the Ideas page: ideas move forward only when the dashboard's own checks pass, and come back for review
- The research agent can design strategies and must pass the same tests
- Suggestions no longer use past returns as an argument
- The research agent works in demo mode, with storage kept separate from the live account
- Fixed dropped connections on some requests on Windows

## 1.0.0 - 2026-12-30

First public release.

- Live local dashboard with twelve pages, and a self-contained HTML snapshot
- Account history rebuilt from Trading 212 orders, transactions and dividends
- Risk, factor, look-through and portfolio construction analysis
- Optional daily email and optional research agent
- Demo mode with a complete fictional account
