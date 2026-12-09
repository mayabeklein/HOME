# One-time setup, run as administrator (it asks for it itself).
# 1. The hub and its nightly backup run from boot, without anyone signing in to the PC
#    (after a Windows update restart at night the house kept running without KLEIN until someone signed in).
#    "S4U": runs as this Windows user whether signed in or not, no password stored.
# 2. Windows Update does not restart the PC between 02:00 and 20:00 ("active hours"),
#    so the 05:00 and 17:00 boiler schedules and the 03:30 backup are not hit by a restart.
param([string]$User = "$env:USERDOMAIN\$env:USERNAME", [string]$Dst = "$env:USERPROFILE\HomeHub")
$ErrorActionPreference = 'Stop'

$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) {
  Start-Process powershell.exe -Verb RunAs -Wait -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" -User `"$User`" -Dst `"$Dst`""
  exit
}

$ps = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
$who = New-ScheduledTaskPrincipal -UserId $User -LogonType S4U -RunLevel Limited

# hub: at boot, and at sign-in as a second chance (IgnoreNew keeps it to one copy)
$act = New-ScheduledTaskAction -Execute $ps -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$Dst\ops\run-hub.ps1`"" -WorkingDirectory $Dst
$trg = @((New-ScheduledTaskTrigger -AtStartup), (New-ScheduledTaskTrigger -AtLogOn -User $User))
$set = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
  -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName 'HomeHub' -Action $act -Trigger $trg -Settings $set -Principal $who -Description 'Home hub server (http://127.0.0.1:8787). Runs from boot.' -Force | Out-Null

# nightly backup: also without sign-in; a missed run is made up as soon as the PC is on
$bact = New-ScheduledTaskAction -Execute $ps -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$Dst\ops\backup.ps1`"" -WorkingDirectory $Dst
$bset = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
Register-ScheduledTask -TaskName 'HomeHub-Backup' -Action $bact -Trigger (New-ScheduledTaskTrigger -Daily -At 03:30) -Settings $bset -Principal $who -Description 'Nightly backup of the home hub database and config (keeps 14)' -Force | Out-Null

# Windows Update: no automatic restart 02:00-20:00 (the longest window Windows allows is 18 hours)
$wu = 'HKLM:\SOFTWARE\Microsoft\WindowsUpdate\UX\Settings'
if (-not (Test-Path $wu)) { New-Item $wu -Force | Out-Null }
Set-ItemProperty $wu -Name SmartActiveHoursState -Value 0 -Type DWord
Set-ItemProperty $wu -Name ActiveHoursStart -Value 2 -Type DWord
Set-ItemProperty $wu -Name ActiveHoursEnd -Value 20 -Type DWord

"$(Get-Date -Format s) boot-setup done" | Out-File "$Dst\data\boot-setup.log" -Append -Encoding utf8
