@echo off
rem Builds the dashboard and emails the daily report (skips if already sent today). Accepts the same flags as the CLI.
cd /d "%~dp0.."
".venv\Scripts\python.exe" -m portfolio_dashboard %*
