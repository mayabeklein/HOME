# One-time setup of remote access for the KLEIN home hub. Must run as Administrator (asks via UAC).
#   1. installs WireGuard (official signed MSI, already downloaded and verified)
#   2. installs the "klein" tunnel as a Windows service that starts with the PC
#   3. opens the Windows firewall: the tunnel port from anywhere, the hub only from the home network and the tunnel
# Safe to run again. Writes what happened to data\wireguard\setup.log
param([string]$Msi = "$env:USERPROFILE\Downloads\klein-wireguard\wireguard-amd64-1.1.1.msi")

$root = Split-Path -Parent $PSScriptRoot
$log = Join-Path $root 'data\wireguard\setup.log'
function Say($m) { "$(Get-Date -Format s) $m" | Tee-Object -FilePath $log -Append }

$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) {
  Start-Process powershell.exe -Verb RunAs -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Msi `"$Msi`""
  exit
}

try {
  Say '--- setup started ---'
  $wg = 'C:\Program Files\WireGuard\wireguard.exe'
  if (-not (Test-Path $wg)) {
    $sig = Get-AuthenticodeSignature $Msi
    if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notlike 'CN=WireGuard LLC*') { throw "installer signature is not valid: $($sig.Status)" }
    $p = Start-Process msiexec.exe -ArgumentList "/i `"$Msi`" /qn DO_NOT_LAUNCH=1" -Wait -PassThru
    if ($p.ExitCode -ne 0) { throw "msiexec failed with code $($p.ExitCode)" }
    Say 'WireGuard installed'
  } else { Say 'WireGuard already installed' }

  # The service reads its config from WireGuard's own protected folder (administrators only).
  $src = Join-Path $root 'data\wireguard\klein.conf'
  $dstDir = 'C:\Program Files\WireGuard\Data\Configurations'
  New-Item -ItemType Directory -Force $dstDir | Out-Null
  $dst = Join-Path $dstDir 'klein.conf'
  Copy-Item $src $dst -Force
  if (Get-Service 'WireGuardTunnel$klein' -ErrorAction SilentlyContinue) { & $wg /uninstalltunnelservice klein; Start-Sleep 3 }
  & $wg /installtunnelservice $dst
  Start-Sleep 4
  $svc = Get-Service 'WireGuardTunnel$klein' -ErrorAction SilentlyContinue
  Say "tunnel service: $($svc.Status)"

  $port = [int]((Select-String -Path $src -Pattern '^ListenPort\s*=\s*(\d+)').Matches[0].Groups[1].Value)
  Get-NetFirewallRule -DisplayName 'KLEIN*' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  New-NetFirewallRule -DisplayName 'KLEIN tunnel (WireGuard)' -Direction Inbound -Action Allow -Protocol UDP -LocalPort $port -Profile Any | Out-Null
  New-NetFirewallRule -DisplayName 'KLEIN hub (home network and tunnel only)' -Direction Inbound -Action Allow -Protocol TCP -LocalPort 8787 -RemoteAddress '10.0.0.0/24', '10.77.0.0/24' -Profile Any | Out-Null
  Say "firewall: UDP $port open; hub TCP 8787 open to 10.0.0.0/24 and 10.77.0.0/24 only"
  Say '--- setup finished OK ---'
} catch {
  Say "FAILED: $($_.Exception.Message)"
}
