# One-time, after the move to klein-server: stop the hub on this PC, its nightly backup and its tunnel, and keep
# them from coming back after a restart, so only one hub ever talks to the house.
# Undo: Enable-ScheduledTask HomeHub, HomeHub-Backup; Set-Service 'WireGuardTunnel$klein' -StartupType Automatic; Start-Service it.
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) {
  Start-Process powershell.exe -Verb RunAs -Wait -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`""
  exit
}
foreach ($t in 'HomeHub', 'HomeHub-Backup') {
  Disable-ScheduledTask -TaskName $t -ErrorAction SilentlyContinue | Out-Null
  Stop-ScheduledTask -TaskName $t -ErrorAction SilentlyContinue
}
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match 'hub[\\/]src[\\/]main\.ts' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
$svc = 'WireGuardTunnel$klein'
if (Get-Service $svc -ErrorAction SilentlyContinue) { Stop-Service $svc -Force; Set-Service $svc -StartupType Disabled }
Write-Host 'The hub on this PC is stopped.'
Start-Sleep 3
