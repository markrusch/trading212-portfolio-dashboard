# Registers a Windows scheduled task that runs the dashboard and sends the email.
# Usage:  powershell -ExecutionPolicy Bypass -File scripts\install-schedule.ps1 [-Time 18:00] [-Days Monday,Tuesday,...]
param(
    [string]$Time = "18:00",
    [string[]]$Days = @("Monday", "Tuesday", "Wednesday", "Thursday", "Friday")
)
$root = Split-Path -Parent $PSScriptRoot
$python = Join-Path $root ".venv\Scripts\pythonw.exe"
if (-not (Test-Path $python)) { throw "Python environment not found at $python" }

$action = New-ScheduledTaskAction -Execute $python -Argument "-m portfolio_dashboard" -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -Weekly -DaysOfWeek $Days -At $Time
# StartWhenAvailable: if the PC was off or asleep at the set time, run as soon as it is back.
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -RunOnlyIfNetworkAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 30)
Register-ScheduledTask -TaskName "Portfolio Dashboard Email" -Action $action -Trigger $trigger -Settings $settings `
    -Description "Daily Trading 212 portfolio dashboard + email report ($root)" -Force | Out-Null
Write-Host "Scheduled 'Portfolio Dashboard Email' at $Time on $($Days -join ', ')."
