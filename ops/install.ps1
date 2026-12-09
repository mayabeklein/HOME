# Installs / updates the home hub on this PC (no admin needed).
#   - copies hub/, app/, config/home.json, config/spaces.json to %USERPROFILE%\HomeHub  (data\ and config\secrets.local.json are never overwritten)
#   - registers a Scheduled Task "HomeHub" that starts at logon, hidden; ops\run-hub.ps1 restarts the hub if it ever exits
#   - registers a nightly backup task "HomeHub-Backup" (03:30)
#   - on AC power: never sleep, closing the lid does nothing (the PC is the house hub)
# Run from the repo root:  powershell -ExecutionPolicy Bypass -File ops\install.ps1
param([switch]$NoPower)
$ErrorActionPreference = 'Stop'
$src = Split-Path -Parent $PSScriptRoot
# Not under AppData: packaged (MSIX) apps get AppData writes virtualized, and Task Scheduler would not see them.
$dst = Join-Path $env:USERPROFILE 'HomeHub'
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { $node = 'C:\Program Files\nodejs\node.exe' }
if (-not (Test-Path $node)) { throw 'Node.js not found' }

Write-Host "Installing to $dst"
New-Item -ItemType Directory -Force "$dst\config", "$dst\data", "$dst\backups", "$dst\ops" | Out-Null
foreach ($d in 'hub', 'app') {
  if (Test-Path "$dst\$d") { Remove-Item "$dst\$d" -Recurse -Force }
  Copy-Item "$src\$d" "$dst\$d" -Recurse
}
Copy-Item "$src\config\home.json" "$dst\config\home.json" -Force
Copy-Item "$src\config\spaces.json" "$dst\config\spaces.json" -Force
Copy-Item "$src\config\secrets.example.json" "$dst\config\secrets.example.json" -Force
Copy-Item "$src\ops\backup.ps1", "$src\ops\backup-db.mjs", "$src\ops\run-hub.ps1" "$dst\ops\" -Force
if (-not (Test-Path "$dst\config\secrets.local.json")) {
  Copy-Item "$src\config\secrets.example.json" "$dst\config\secrets.local.json"
  Write-Host 'Created config\secrets.local.json (empty) - fill it in, then restart the task.'
}

# --- hub task: hidden PowerShell running ops\run-hub.ps1 (which restarts the hub if it exits) ---
# Once ops\boot-setup.ps1 has run (as admin), both tasks run from boot without sign-in ("S4U").
# Re-registering them here, without admin, would turn that back into "only while signed in", so then they are
# left alone: stopping node is enough, ops\run-hub.ps1 starts the new code 10 seconds later.
$fromBoot = (Get-ScheduledTask -TaskName 'HomeHub' -ErrorAction SilentlyContinue).Principal.LogonType -eq 'S4U'
if (-not $fromBoot) { Stop-ScheduledTask -TaskName 'HomeHub' -ErrorAction SilentlyContinue }
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*main.ts*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
if (-not $fromBoot) {
$act = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$dst\ops\run-hub.ps1`"" -WorkingDirectory $dst
$trg = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$set = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
  -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName 'HomeHub' -Action $act -Trigger $trg -Settings $set -Description 'Home hub server (http://127.0.0.1:8787)' -Force | Out-Null

# --- nightly backup ---
$bact = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$dst\ops\backup.ps1`"" -WorkingDirectory $dst
$btrg = New-ScheduledTaskTrigger -Daily -At 03:30
$bset = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
Register-ScheduledTask -TaskName 'HomeHub-Backup' -Action $bact -Trigger $btrg -Settings $bset -Description 'Nightly backup of the home hub database and config (keeps 14)' -Force | Out-Null
Write-Host 'The hub runs only while someone is signed in. To run it from boot: ops\boot-setup.ps1 (asks for admin).'
}

# --- power: the hub must stay awake on AC ---
if (-not $NoPower) {
  powercfg /change standby-timeout-ac 0
  powercfg /change hibernate-timeout-ac 0
  powercfg /setacvalueindex SCHEME_CURRENT SUB_BUTTONS LIDACTION 0
  powercfg /setactive SCHEME_CURRENT
}

if (-not $fromBoot) { Start-ScheduledTask -TaskName 'HomeHub' }
Write-Host 'Done. Open http://127.0.0.1:8787'
