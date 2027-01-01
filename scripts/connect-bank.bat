@echo off
rem Double-click to link a bank account (read-only).
setlocal
cd /d "%~dp0.."
if not exist ".venv\Scripts\python.exe" (
    echo The Python environment in .venv is missing. See the README for the installation.
    goto end
)
".venv\Scripts\python.exe" -c "import cryptography, webauthn" 2>nul || ".venv\Scripts\python.exe" -m pip install -q -r requirements.txt
if errorlevel 1 goto end
if not exist "%LOCALAPPDATA%\portfolio-dashboard\live\bank_app.json" ".venv\Scripts\python.exe" -m portfolio_dashboard bank setup
if errorlevel 1 goto end
set "BANK="
set /p "BANK=Bank to link, for example Rabobank or Revolut: "
if not defined BANK goto end
".venv\Scripts\python.exe" -m portfolio_dashboard bank link "%BANK%"
:end
echo.
pause
