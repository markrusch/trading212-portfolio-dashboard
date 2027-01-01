# Contributing

Bug reports and pull requests are welcome. For a larger change, open an issue first so we can agree on the approach.

1. Create a virtual environment and run `pip install -r requirements-dev.txt`.
2. Make your change on a branch. Add a test when it affects a calculation.
3. Run `python -m pytest`, then check the pages with `python -m portfolio_dashboard serve --demo`.
4. Open a pull request that explains what changed and why.

**Never include real account data** in an issue, test or screenshot. Use the demo account.

The Trading 212 and Saxo clients stay read-only: pull requests that place or change orders will not be accepted.

## Code layout

| Path | Purpose |
|---|---|
| `trading212.py`, `saxo.py`, `marketdata.py`, `fundamentals.py` | Fetch account and market data |
| `history.py`, `spending.py` | Rebuild account history and categorise spending |
| `risk.py`, `factors.py`, `quant.py`, `countries.py` | Calculations |
| `report.py`, `payload.py` | Combine everything into the JSON the page reads |
| `server.py`, `web/` | Local server and front end (no build step) |
| `agent.py`, `*_tools.py` | Research agent and its tools |
| `demo.py` | Fictional account for `--demo` and the tests |

## How the back end fits together

- **Reading a broker or bank:** use `readonly.ReadOnlyApi`. Whatever has to be sent besides GET goes on its `allow` list. Orders, payments and transfers never do.
- **Answering the page:** declare the address in `server.py` with `@route(method, path, phone=...)`, return an object and raise `Refused` for an error. Opening an address to the phone also means changing the list in `tests/test_phone.py`.
- **Private data:** bank data, keys and passkeys go in `config.private_dir()`, never in the report, which feeds the email, the saved file and the agent.
- **The locked copy:** `cloud.py` and `web/cloud.js` must derive the same names and locks. After a change to `cloud.SQL`, run it on a real Postgres with `node tests/supabase_sql.mjs <file.sql>` (needs `npm install @electric-sql/pglite`): everything except `rf_get` must be refused.
