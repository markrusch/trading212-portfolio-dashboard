@echo off
rem Double-click to connect a Saxo account: prepares Python, asks for the app key and secret, then opens Saxo's sign-in page.
setlocal
cd /d "%~dp0.."
if not exist ".venv\Scripts\python.exe" (
    echo Preparing Python, this takes a few minutes the first time...
    py -3 -m venv .venv 2>nul || python -m venv .venv
)
if not exist ".venv\Scripts\python.exe" (
    echo Python 3.11 or newer was not found. Install it from https://www.python.org and try again.
    goto end
)
".venv\Scripts\python.exe" -c "import dotenv, requests, yfinance, anthropic, plotly, scipy, matplotlib, openpyxl" 2>nul || ".venv\Scripts\python.exe" -m pip install -q -r requirements.txt
if errorlevel 1 goto end
if not exist ".env" copy ".env.example" ".env" >nul
call :haskeys
if errorlevel 1 (
    echo Paste the app key after SAXO_APP_KEY= and the secret after SAXO_APP_SECRET= , and save the file.
    start "" notepad ".env"
    echo Then come back here.
    pause
    call :haskeys
)
if errorlevel 1 (
    echo The Saxo key or secret is still empty in .env.
    goto end
)
".venv\Scripts\python.exe" -m portfolio_dashboard saxo
:end
echo.
pause
exit /b

:haskeys
findstr /r /c:"^SAXO_APP_KEY=..*" ".env" >nul || exit /b 1
findstr /r /c:"^SAXO_APP_SECRET=..*" ".env" >nul || exit /b 1
exit /b 0
