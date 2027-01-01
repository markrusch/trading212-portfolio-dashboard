@echo off
rem Double-click to open the dashboard on your iPhone, over your own Tailscale network.
setlocal
cd /d "%~dp0.."
if not exist ".venv\Scripts\python.exe" (
    echo The Python environment in .venv is missing. See the README for the installation.
    goto end
)
".venv\Scripts\python.exe" -c "import cryptography, webauthn" 2>nul || ".venv\Scripts\python.exe" -m pip install -q -r requirements.txt
if errorlevel 1 goto end
".venv\Scripts\python.exe" -m portfolio_dashboard phone
:end
echo.
pause
