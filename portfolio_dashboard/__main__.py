"""Command line entry point.

    python -m portfolio_dashboard serve          # live dashboard with refresh button (http://127.0.0.1:8050)
    python -m portfolio_dashboard                # build dashboard + send the daily email (once per day)
    python -m portfolio_dashboard saxo           # sign in to Saxo and check the connection
    python -m portfolio_dashboard bank           # link and read bank accounts (setup, link, status, unlink)
    python -m portfolio_dashboard phone          # open the dashboard on your iPhone, over your private network
    python -m portfolio_dashboard cloud          # keep a locked copy at Supabase, for when this computer is off
    python -m portfolio_dashboard --no-email     # just rebuild the dashboard files
    python -m portfolio_dashboard --open         # also open the saved dashboard file
    python -m portfolio_dashboard --demo         # sample portfolio, no Trading 212 credentials needed
    python -m portfolio_dashboard --force        # send even if today's email already went out
    python -m portfolio_dashboard --to me@x.com  # send only to this address (testing)
"""
from __future__ import annotations

import argparse
import faulthandler
import logging
import sys
import threading
import traceback
import webbrowser
from datetime import date

from .config import DATA_DIR, LOG_DIR, OUTPUT_DIR, ensure_local_files, load_settings, set_demo


def _log_crashes(log) -> None:
    """Without a console window a crash leaves no trace. Python errors go to run.log, a crash of Python itself to crash.log."""
    sys.excepthook = lambda kind, exc, tb: log.critical("The dashboard stopped with an error", exc_info=(kind, exc, tb))
    threading.excepthook = lambda a: a.exc_type is SystemExit or log.error("A background task stopped with an error", exc_info=(a.exc_type, a.exc_value, a.exc_traceback))
    try:
        faulthandler.enable(open(LOG_DIR / "crash.log", "a", encoding="utf-8"))
    except (OSError, ValueError):
        pass


def main() -> int:
    ap = argparse.ArgumentParser(description="Trading 212 portfolio dashboard and daily email")
    ap.add_argument("command", nargs="?", default="run", choices=["run", "serve", "saxo", "bank", "phone", "cloud"])
    ap.add_argument("args", nargs="*", help="for bank, phone and cloud")
    ap.add_argument("--no-email", action="store_true")
    ap.add_argument("--open", action="store_true")
    ap.add_argument("--demo", action="store_true")
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--to", action="append")
    ap.add_argument("--port", type=int, default=8050)
    ap.add_argument("--no-browser", action="store_true")
    ap.add_argument("--progress", action="store_true", help=argparse.SUPPRESS)
    args = ap.parse_args()

    set_demo(args.demo)
    ensure_local_files()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s",
                        handlers=[logging.FileHandler(LOG_DIR / "run.log", encoding="utf-8"), logging.StreamHandler()])
    log = logging.getLogger("dashboard")
    _log_crashes(log)

    if args.command == "saxo":
        from . import saxo
        try:
            return saxo.check(load_settings(), DATA_DIR / "live")
        except Exception as exc:
            print(f"Saxo: {exc}")
            return 1

    if args.command in ("bank", "phone", "cloud"):
        try:
            if args.command == "bank":
                from . import bank
                return bank.command(args.args, load_settings())
            if args.command == "cloud":
                from . import cloud
                return cloud.command(args.args)
            from . import phone
            return phone.command(args.args)
        except Exception as exc:
            print(f"{args.command.title()}: {exc}")
            return 1

    if args.command == "serve":
        from .server import serve
        serve(port=args.port, open_browser=not args.no_browser, demo=args.demo)
        return 0

    settings = load_settings()
    sent_marker = DATA_DIR / ("demo" if args.demo else "live") / "last_email.txt"
    try:
        from .render_email import perf_chart_png, render_email
        from .server import build_and_save

        log.info("Building report (demo=%s)", args.demo)
        def progress(msg):
            log.info("  %s", msg)
            if args.progress:  # read by the live server to show progress in the page
                print("PROGRESS:" + msg, flush=True)
        report = build_and_save(args.demo, progress=progress)
        out = OUTPUT_DIR / ("dashboard_demo.html" if args.demo else "dashboard.html")
        log.info("Dashboard written to %s", out)
        if not args.demo and not args.progress:     # the live server does this itself
            from . import bank, cloud
            try:
                bank.refresh()
            except Exception as exc:
                log.warning("Bank accounts not read: %s", exc)
            cloud.publish_quietly()
        if args.open:
            webbrowser.open(out.as_uri())

        if args.no_email:
            return 0
        today = date.today().isoformat()
        if not args.force and not args.to and sent_marker.exists() and sent_marker.read_text().strip() == today:
            log.info("Email already sent today; skipping (use --force to resend).")
            return 0
        from .mailer import send_email
        subject, html = render_email(report)
        attach = {"dashboard.html": out.read_bytes()} if settings.attach_dashboard else {}
        send_email(settings, subject, html, images={"perfchart": perf_chart_png(report)},
                   attachments=attach, recipients=args.to)
        if not args.to:
            sent_marker.parent.mkdir(parents=True, exist_ok=True)
            sent_marker.write_text(today)
        log.info("Email sent to %s", ", ".join(args.to or settings.recipients))
        return 0
    except Exception as exc:
        log.error("Run failed: %s\n%s", exc, traceback.format_exc())
        if not args.no_email and settings.smtp_password:
            try:
                from .mailer import send_email
                send_email(settings, "Portfolio dashboard: daily run failed",
                           f"<p>The daily portfolio run failed:</p><pre>{exc}</pre>"
                           f"<p>See logs/run.log in the project folder.</p>",
                           recipients=[settings.sender])
            except Exception as mail_exc:
                log.error("Could not send failure email: %s", mail_exc)
        return 1


if __name__ == "__main__":
    sys.exit(main())
