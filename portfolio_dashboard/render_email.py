"""Email-safe HTML summary (inline styles, no JavaScript) plus one PNG chart."""
from __future__ import annotations

import math

import io

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import pandas as pd

from .factors import FACTOR_LABELS
from .fmt import esc, money, num, pct

INK, INK2, MUT, LINE, POS, NEG = "#0b0b0b", "#52514e", "#898781", "#e1e0d9", "#006300", "#c02f2f"
TD = f"padding:5px 8px;border-bottom:1px solid {LINE};text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums"
TDL = f"padding:5px 8px;border-bottom:1px solid {LINE};text-align:left"
TH = f"padding:5px 8px;border-bottom:1px solid {LINE};text-align:right;font-size:12px;color:{INK2};font-weight:600"
THL = TH.replace("text-align:right", "text-align:left")


def _c(x) -> str:
    if x is None or x != x or x == 0:
        return ""
    return f"color:{POS}" if x > 0 else f"color:{NEG}"


def _table(head: list[str], rows: list[list[tuple[str, str]]]) -> str:
    """rows: list of [(html, extra_style), ...]; first column left-aligned."""
    th = "".join(f"<th style='{THL if i == 0 else TH}'>{h}</th>" for i, h in enumerate(head))
    body = "".join("<tr>" + "".join(f"<td style='{(TDL if i == 0 else TD)};{st}'>{v}</td>"
                                    for i, (v, st) in enumerate(row)) + "</tr>" for row in rows)
    return f"<table cellpadding='0' cellspacing='0' style='border-collapse:collapse;width:100%;font-size:13px'><tr>{th}</tr>{body}</table>"


def _h2(t: str) -> str:
    return f"<h2 style='font-size:15px;margin:26px 0 8px;color:{INK}'>{t}</h2>"


def perf_chart_png(r: dict) -> bytes:
    port, b = r["port_returns"], r["bench_returns"]
    cut = port.index.max() - pd.DateOffset(years=1)
    p1, b1 = port[port.index > cut], b[b.index > cut]
    pi, bi = 100 * (1 + p1).cumprod(), 100 * (1 + b1).cumprod()
    fig, ax = plt.subplots(figsize=(7.2, 2.8), dpi=150)
    ax.plot(pi.index, pi, color="#2a78d6", lw=2, label="Current holdings")
    ax.plot(bi.index, bi, color="#eb6834", lw=2, label=r["settings"].benchmark_name)
    for s, col in ((pi, "#2a78d6"), (bi, "#eb6834")):
        ax.annotate(f"{s.iloc[-1] - 100:+.1f}%", (s.index[-1], s.iloc[-1]), xytext=(4, 0),
                    textcoords="offset points", va="center", fontsize=8, color=INK2)
    ax.set_title("Last 12 months, indexed to 100 (current holdings at today's weights)", fontsize=9, color=INK2, loc="left")
    ax.legend(frameon=False, fontsize=8, loc="upper left")
    for sp in ("top", "right"):
        ax.spines[sp].set_visible(False)
    for sp in ("left", "bottom"):
        ax.spines[sp].set_color("#c3c2b7")
    ax.tick_params(colors=MUT, labelsize=8)
    ax.grid(axis="y", color=LINE, lw=0.8)
    fig.tight_layout()
    buf = io.BytesIO()
    fig.savefig(buf, format="png")
    plt.close(fig)
    return buf.getvalue()


def render_email(r: dict) -> tuple[str, str]:
    """Returns (subject, html). The html references the chart as cid:perfchart."""
    a, base, st = r["account"], r["base"], r["settings"]
    prev = r["prev_snapshot"]
    subject = (f"{'[DEMO] ' if r['demo'] else ''}Portfolio {r['generated']:%a %d %b %Y}: "
               f"{money(a['total_value'], base)} ({pct(r['day_ret'], 2, True)} latest session)")

    tiles = [("Account value", money(a["total_value"], base), f"Cash {money(a['cash'], base)}", ""),
             ("Latest session", money(r["day_pl"], base, sign=True), pct(r["day_ret"], 2, True), _c(r["day_pl"])),
             ("Unrealised P/L", money(a["unrealized_pl"], base, sign=True),
              pct(a["unrealized_pl"] / a["cost"] if a["cost"] else None, 1, True), _c(a["unrealized_pl"]))]
    if r.get("twr") is not None:
        tiles.append(("Total return", pct(r["twr"], 1, True),
                      f"time-weighted · {pct(r['xirr'], 1)} p.a. money-weighted" if r.get("xirr") is not None else "time-weighted",
                      _c(r["twr"])))
    if prev is not None:
        d = a["total_value"] - prev["total_value"]
        tiles.append(("Since last report", money(d, base, sign=True), f"{prev.name:%a %d %b}", _c(d)))
    tile_html = "".join(
        f"<td style='padding:10px 12px;border:1px solid {LINE};border-radius:8px;background:#fcfcfb;vertical-align:top'>"
        f"<div style='font-size:12px;color:{INK2}'>{t}</div><div style='font-size:20px;font-weight:600;{c}'>{v}</div>"
        f"<div style='font-size:12px;color:{MUT}'>{s}</div></td><td style='width:8px'></td>" for t, v, s, c in tiles)

    perf_keys = list(r["perf"])
    perf = _table([""] + perf_keys, [
        [("Current holdings", "")] + [(pct(r["perf"][k]["portfolio"], 1, True), _c(r["perf"][k]["portfolio"])) for k in perf_keys],
        [(esc(st.benchmark_name), "")] + [(pct(r["perf"][k]["benchmark"], 1, True), "") for k in perf_keys]])

    movers = sorted([h for h in r["holdings"] if h["day_ret"] == h["day_ret"]], key=lambda h: h["day_ret"])
    mv = (movers[-3:][::-1] + movers[:3]) if len(movers) > 6 else movers[::-1]
    movers_html = _table(["Biggest moves", "Session", f"{base}"],
                         [[(esc(h["name"]), ""), (pct(h["day_ret"], 2, True), _c(h["day_ret"])),
                           (money(h["day_pl"], base, sign=True), _c(h["day_pl"]))] for h in mv])

    hold_rows = [[(f"{esc(h['name'])}<br><span style='font-size:11px;color:{MUT}'>{esc(h['ticker'])}</span>", ""),
                  (money(h["value"], base), ""), (pct(h["weight"]), ""),
                  (pct(h["day_ret"], 2, True), _c(h["day_ret"])),
                  (money(h["pnl"], base, sign=True), _c(h["pnl"])), (pct(h["pnl_pct"], 1, True), _c(h["pnl_pct"]))]
                 for h in r["holdings"][:20]]
    holdings = _table(["Holding", "Value", "Weight", "Session", "Unrealised P/L", "P/L %"], hold_rows)
    if len(r["holdings"]) > 20:
        holdings += f"<p style='font-size:12px;color:{MUT}'>+{len(r['holdings']) - 20} smaller positions in the attached dashboard.</p>"

    s1, sL = r["stats"].get("1Y") or {}, r["stats"].get(f"{st.lookback_years}Y") or {}
    inv = a["invested"]
    rk = lambda k, kind="pct": (pct(s1.get(k), 2) if kind == "pct" else num(s1.get(k)), "")
    rkl = lambda k, kind="pct": (pct(sL.get(k), 2) if kind == "pct" else num(sL.get(k)), "")
    risk_rows = [
        [("Volatility (annualised)", ""), rk("volatility"), rkl("volatility"), ("", "")],
        [("Sharpe ratio", ""), rk("sharpe", "n"), rkl("sharpe", "n"), ("", "")],
        [("Sortino ratio", ""), rk("sortino", "n"), rkl("sortino", "n"), ("", "")],
        [("Max drawdown", ""), rk("max_drawdown"), rkl("max_drawdown"), ("", "")],
        [("1-day VaR 95%", ""), rk("var95_hist"), rkl("var95_hist"), (money(s1.get("var95_hist", 0) * inv, base), f"color:{MUT}")],
        [("1-day VaR 99%", ""), rk("var99_hist"), rkl("var99_hist"), (money(s1.get("var99_hist", 0) * inv, base), f"color:{MUT}")],
        [("Expected shortfall 95%", ""), rk("cvar95"), rkl("cvar95"), (money(s1.get("cvar95", 0) * inv, base), f"color:{MUT}")],
        [(f"Beta vs {esc(st.benchmark_name)}", ""), rk("beta", "n"), rkl("beta", "n"), ("", "")],
        [("Tracking error", ""), rk("tracking_error"), rkl("tracking_error"), ("", "")],
    ]
    cc = r["concentration"]
    risk_html = _table(["Metric", "1Y", f"{st.lookback_years}Y", f"1Y in {base}"], risk_rows) + (
        f"<p style='font-size:12px;color:{INK2}'>Concentration: largest position {pct(cc['top1'])} · top 5 {pct(cc['top5'])} · "
        f"effective number of positions {num(cc['effective_n'], 1)}</p>")

    f = r["factors"]
    factor_html = f"<p style='color:{MUT}'>Factor data unavailable.</p>"
    if f and f["portfolio"].get("FF5 + Momentum"):
        res = f["portfolio"]["FF5 + Momentum"]
        rows = []
        for k, v in res["loadings"].items():
            t = res["t_stats"][k]
            rows.append([(esc(FACTOR_LABELS[k]), ""), (num(v, 2, True), ""), (num(t, 1), f"color:{MUT}"),
                         ("significant" if abs(t) > 1.96 else "", f"color:{MUT}")])
        rows.append([("Alpha (annualised)", ""), (pct(res["alpha_ann"], 1, True), ""), (num(res["alpha_t"], 1), f"color:{MUT}"), ("", "")])
        factor_html = _table(["Factor (FF5 + Momentum)", "Loading", "t-stat", ""], rows) + (
            f"<p style='font-size:12px;color:{MUT}'>R² {res['r2']:.2f} · {res['obs']} weekly returns to "
            f"{res['end']:%b %Y} · {esc(st.factor_region)} factors (Kenneth French library)</p>")

    cdf = r["country"]
    country_html = ""
    if len(cdf):
        has = "crp" in cdf
        rows = [[(esc(c), ""), (pct(row["weight"]), ""),
                 (esc(row["rating"]) if has and isinstance(row.get("rating"), str) else "–", ""),
                 (pct(row.get("crp"), 2) if has else "–", "")] for c, row in cdf.head(8).iterrows()]
        country_html = _table(["Country (look-through)", "Exposure", "Moody's", "Country risk premium"], rows)
        cs = r["country_summary"]
        if cs:
            country_html += (f"<p style='font-size:12px;color:{INK2}'>Exposure-weighted country risk premium "
                             f"<b>{pct(cs['weighted_crp'], 2)}</b> · equity risk premium <b>{pct(cs['weighted_erp'], 2)}</b> · "
                             f"sub-investment-grade countries {pct(cs['below_inv_grade'])}</p>")
        ec = r["econ_currency"].head(5)
        country_html += (f"<p style='font-size:12px;color:{INK2}'>Currency exposure: " +
                         " · ".join(f"{esc(k)} {pct(v, 0)}" for k, v in ec.items()) + "</p>")

    savings_html = ""
    sp = r.get("spending") or {}
    if sp:
        mm = sp["monthly"]
        done = mm[mm.index < r["generated"].strftime("%Y-%m")]
        if len(done):
            last3 = done.tail(3)
            rows = [[(m, ""), (money(x["money_in"], base), ""), (money(x["spending"], base), ""),
                     (money(x["net_saving"], base, sign=True), _c(x["net_saving"]))] for m, x in last3[::-1].iterrows()]
            y = done.tail(12)
            rows.append([("12-month average", "font-weight:600"), (money(y["money_in"].mean(), base), ""),
                         (money(y["spending"].mean(), base), ""), (money(y["net_saving"].mean(), base, sign=True), _c(y["net_saving"].mean()))])
            savings_html = _table(["Month", "Money in", "Card spending", "Net saving"], rows)
            card = sp["card"]; cutoff = card["date"].max() - pd.Timedelta(days=30)
            top = card[card["date"] > cutoff].groupby("bucket")["spend"].sum().sort_values(ascending=False).head(4)
            cfd_net = -sp["cfd"]["amount"].sum() if len(sp["cfd"]) else 0.0
            savings_html += (f"<p style='font-size:12px;color:{INK2}'>Last 30 days: " + " · ".join(f"{esc(k)} {money(v, base)}" for k, v in top.items())
                             + (f" · Net sent to CFD account (all time): {money(cfd_net, base)}" if len(sp["cfd"]) else "") + "</p>")

    stress_html = _table(["Stress scenario", f"P/L ({base})", "% invested"],
                         [[(esc(n), ""), (money(v, base, sign=True), _c(v)), (pct(v / inv if inv else None, 1, True), _c(v))]
                          for n, v in r["stress"]])

    notes = "".join(f"<li>{esc(n)}</li>" for n in r["notes"] if not n.startswith("Rebalance:"))
    pb = lambda v: pct(v, 0 if abs(v * 100 - round(v * 100)) < 1e-6 else 1)  # band edges: 4%, 3.5%
    fin = lambda v: isinstance(v, (int, float)) and math.isfinite(v)
    rebal_html = "".join(
        f"<div style='background:#fdecec;border-left:4px solid #d03b3b;padding:10px 12px;border-radius:6px;margin-bottom:12px;font-size:13px'>"
        f"<b>Rebalance {esc(x['name'])}</b>: {pct(x['weight'])} is outside its {pb(x['low'])}–{pb(x['high'])} band. "
        f"<b>{x['action']} {money(abs(x['trade_value']), base)}</b>"
        + (f" (≈{abs(x['trade_shares']):,.1f} shares at ~{x['price']:,.3f} {esc(x['currency'])})" if fin(x.get('trade_shares')) and fin(x.get('price')) else "")
        + (f" this month, the limit of your sleeve budget ({money(x['uncapped_trade'], base)} short of target)." if x.get("capped") else f" to return to {pb(x['target'])}.")
        + "</div>" for x in (r.get("rebalance") or []) if x["status"] != "in band")
    html = f"""<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;background:#f9f9f7">
<div style="max-width:760px;margin:0 auto;padding:20px 16px;font:14px/1.45 -apple-system,'Segoe UI',Arial,sans-serif;color:{INK}">
{"<div style='background:#fab219;padding:8px 12px;border-radius:6px;font-weight:600;margin-bottom:12px'>Demo mode: sample portfolio</div>" if r['demo'] else ''}
<h1 style="font-size:20px;margin:0 0 4px">Portfolio update · {r['generated']:%A %d %B %Y}</h1>
<div style="font-size:12px;color:{MUT};margin-bottom:14px">Trading 212 · {base} · prices to {r['price_date']:%d %b %Y} · generated {r['generated']:%H:%M}</div>
{rebal_html}<table cellpadding="0" cellspacing="0" style="border-collapse:separate;width:100%"><tr>{tile_html}</tr></table>
{_h2("Performance")}{perf}
<img src="cid:perfchart" alt="12-month performance chart" width="720" style="width:100%;max-width:720px;margin-top:10px">
{_h2("Biggest moves, latest session")}{movers_html}
{_h2("Holdings")}{holdings}
{_h2("Risk")}{risk_html}
{_h2("Fama-French factor loadings")}{factor_html}
{_h2("Country exposure and risk")}{country_html}
{_h2("Savings") + savings_html if savings_html else ""}
{_h2("Stress tests")}{stress_html}
{"<ul style='font-size:12px;color:" + INK2 + "'>" + notes + "</ul>" if notes else ""}
<p style="font-size:12px;color:{MUT};margin-top:24px">The full interactive dashboard is attached as dashboard.html (open it in a browser): holdings drill-down, real account history, VaR settings, scenario builder, factor and country views. For a live version with a Refresh button, double-click “Open Dashboard.bat” in the Investments folder. Risk figures use current holdings at today's weights over historical prices; not investment advice.</p>
</div></body></html>"""
    return subject, html
