@echo off
rem Starts the live dashboard and opens it in your browser. If it is already running, this just opens it again.
cd /d "%~dp0.."
start "" ".venv\Scripts\pythonw.exe" -m portfolio_dashboard serve
