# Opens KLEIN on this PC with full management.
# The hub runs on the closet server and fully trusts only requests made on the server itself. This script opens
# a private SSH tunnel (this PC's 127.0.0.1:8787 -> the server's own 127.0.0.1:8787, protected by the server key),
# so the app window reaches the hub "from inside the server". Nothing on the server or the network is opened for it.
# The tunnel listens only on this PC (127.0.0.1) and stays up in the background; a later click reuses it.
#
# Finding the server: the router gives it an address by DHCP (no reservation), so the address may change one day.
# The script tries the last address that worked (%LOCALAPPDATA%\KLEIN\server.txt), then the default, and if neither
# answers it scans this PC's home network for SSH. A machine counts as the server only if it proves the server's own
# host key (known_hosts_klein_server, name "klein-server") AND accepts the server key, so it never connects elsewhere.
# A new address is saved, and the repo's "server" git remote is pointed at it.
param([string]$Server = '10.0.0.25')
$ErrorActionPreference = 'Stop'
$port = 8787

function Test-Port { try { $c = New-Object Net.Sockets.TcpClient; $c.Connect('127.0.0.1', $port); $c.Close(); $true } catch { $false } }

function Show-Error([string]$text) {
  Add-Type -AssemblyName PresentationFramework
  [System.Windows.MessageBox]::Show($text, 'KLEIN') | Out-Null
  exit 1
}

if (-not (Test-Port)) {
  $ssh = @("$env:ProgramFiles\Git\usr\bin\ssh.exe", "$env:WINDIR\System32\OpenSSH\ssh.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
  if (-not $ssh) { throw 'ssh was not found on this PC' }
  $key   = Join-Path $env:USERPROFILE '.ssh\klein_server_ed25519'
  $known = Join-Path $env:USERPROFILE '.ssh\known_hosts_klein_server'
  $common = @('-i', "`"$key`"", '-o', 'BatchMode=yes', '-o', "UserKnownHostsFile=`"$known`"",
              '-o', 'HostKeyAlias=klein-server', '-o', 'StrictHostKeyChecking=yes')

  # True only if the machine at $ip is the KLEIN server (its host key matches and it accepts our key).
  function Test-Server([string]$ip) {
    $p = Start-Process -FilePath $ssh -ArgumentList ($common + @('-o', 'ConnectTimeout=4', "klein@$ip", 'true')) -WindowStyle Hidden -PassThru -Wait
    $p.ExitCode -eq 0
  }

  # Addresses on this PC's home network(s) that answer on the SSH port.
  function Find-SshHosts {
    $prefixes = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
      Where-Object { $_.PrefixLength -eq 24 -and $_.IPAddress -match '^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)' } |
      ForEach-Object { $_.IPAddress -replace '\.\d+$', '.' } | Select-Object -Unique)
    if (-not $prefixes) { $prefixes = @('10.0.0.') }
    $probes = foreach ($pre in $prefixes) { foreach ($n in 1..254) {
      $c = New-Object Net.Sockets.TcpClient
      [pscustomobject]@{ ip = "$pre$n"; c = $c; ar = $c.BeginConnect("$pre$n", 22, $null, $null) } } }
    Start-Sleep -Milliseconds 1500
    foreach ($x in $probes) { if ($x.c.Connected) { $x.ip }; $x.c.Close() }
  }

  $stateFile = Join-Path $env:LOCALAPPDATA 'KLEIN\server.txt'
  $saved = if (Test-Path $stateFile) { (Get-Content $stateFile -TotalCount 1).Trim() } else { '' }
  $tries = @(@($saved, $Server) | Where-Object { $_ } | Select-Object -Unique)

  $found = $tries | Where-Object { Test-Server $_ } | Select-Object -First 1
  if (-not $found) { $found = Find-SshHosts | Where-Object { $tries -notcontains $_ } | Where-Object { Test-Server $_ } | Select-Object -First 1 }
  if (-not $found) { Show-Error 'לא מצאתי את השרת של KLEIN ברשת של הבית. בודקים שהשרת דולק ומחובר, ושהמחשב הזה מחובר לרשת של הבית.' }

  if ($found -ne $saved) {
    New-Item -ItemType Directory -Force (Split-Path $stateFile) | Out-Null
    Set-Content -Path $stateFile -Value $found -Encoding ascii
    $git = "$env:ProgramFiles\Git\cmd\git.exe"
    $repo = Split-Path $PSScriptRoot
    if (Test-Path $git) {
      try {
        $url = & $git -C $repo remote get-url server 2>$null
        if ($url -and $url -notmatch "@$([regex]::Escape($found)):") { & $git -C $repo remote set-url server "klein@${found}:HomeHub.git" }
      } catch { }
    }
  }

  $sshArgs = @('-N') + $common + @('-o', 'ExitOnForwardFailure=yes', '-o', 'ServerAliveInterval=30', '-o', 'ServerAliveCountMax=3',
             '-L', "127.0.0.1:${port}:127.0.0.1:${port}", "klein@$found")
  Start-Process -FilePath $ssh -ArgumentList $sshArgs -WindowStyle Hidden | Out-Null
  $ok = $false
  for ($i = 0; $i -lt 40; $i++) { Start-Sleep -Milliseconds 250; if (Test-Port) { $ok = $true; break } }
  if (-not $ok) { Show-Error "אין חיבור לשרת של KLEIN ($found). בודקים שהשרת דולק ומחובר לרשת." }
}

$edge = @("${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
$profile = Join-Path $env:LOCALAPPDATA 'KLEIN\desktop-app'
Start-Process -FilePath $edge -ArgumentList "--app=http://127.0.0.1:$port/", "--user-data-dir=`"$profile`"", '--no-first-run', '--no-default-browser-check', '--window-size=1280,860'
