# Opens KLEIN on this PC with full management.
# The hub runs on the closet server and fully trusts only requests made on the server itself. This script opens
# a private SSH tunnel (this PC's 127.0.0.1:8787 -> the server's own 127.0.0.1:8787, protected by the server key),
# so the app window reaches the hub "from inside the server". Nothing on the server or the network is opened for it.
# The tunnel listens only on this PC (127.0.0.1) and stays up in the background; a later click reuses it.
param([string]$Server = '10.0.0.25')
$ErrorActionPreference = 'Stop'
$port = 8787

function Test-Port { try { $c = New-Object Net.Sockets.TcpClient; $c.Connect('127.0.0.1', $port); $c.Close(); $true } catch { $false } }

if (-not (Test-Port)) {
  $ssh = @("$env:ProgramFiles\Git\usr\bin\ssh.exe", "$env:WINDIR\System32\OpenSSH\ssh.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
  if (-not $ssh) { throw 'ssh was not found on this PC' }
  $key   = Join-Path $env:USERPROFILE '.ssh\klein_server_ed25519'
  $known = Join-Path $env:USERPROFILE '.ssh\known_hosts_klein_server'
  $sshArgs = @('-N', '-i', "`"$key`"", '-o', 'BatchMode=yes', '-o', "UserKnownHostsFile=`"$known`"",
             '-o', 'ExitOnForwardFailure=yes', '-o', 'ServerAliveInterval=30', '-o', 'ServerAliveCountMax=3',
             '-L', "127.0.0.1:${port}:127.0.0.1:${port}", "klein@$Server")
  Start-Process -FilePath $ssh -ArgumentList $sshArgs -WindowStyle Hidden | Out-Null
  $ok = $false
  for ($i = 0; $i -lt 40; $i++) { Start-Sleep -Milliseconds 250; if (Test-Port) { $ok = $true; break } }
  if (-not $ok) {
    Add-Type -AssemblyName PresentationFramework
    [System.Windows.MessageBox]::Show("אין חיבור לשרת של KLEIN ($Server). בודקים שהשרת דולק ומחובר לרשת.", 'KLEIN') | Out-Null
    exit 1
  }
}

$edge = @("${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
$profile = Join-Path $env:LOCALAPPDATA 'KLEIN\desktop-app'
Start-Process -FilePath $edge -ArgumentList "--app=http://127.0.0.1:$port/", "--user-data-dir=`"$profile`"", '--no-first-run', '--no-default-browser-check', '--window-size=1280,860'
