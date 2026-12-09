# Nightly backup of the home hub: consistent SQLite snapshot (VACUUM INTO) + config + the household records in data. Keeps the newest 14.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { $node = 'C:\Program Files\nodejs\node.exe' }
$stamp = Get-Date -Format 'yyyy-MM-dd_HHmm'
$dir = Join-Path $root "backups\$stamp"
New-Item -ItemType Directory -Force $dir | Out-Null

$db = Join-Path $root 'data\home.db'
if (Test-Path $db) {
  & $node --disable-warning=ExperimentalWarning (Join-Path $PSScriptRoot 'backup-db.mjs') $db (Join-Path $dir 'home.db')
  if ($LASTEXITCODE -ne 0) { throw "database backup failed ($LASTEXITCODE)" }
}
Copy-Item (Join-Path $root 'config\*') $dir -Force
$map = Join-Path $root 'data\vitrea-map.json'
if (Test-Path $map) { Copy-Item $map $dir }
# the household's own records: family and permissions, house structure, schedules, equipment register, remote-access setup
New-Item -ItemType Directory -Force (Join-Path $dir 'data') | Out-Null
Get-ChildItem (Join-Path $root 'data') -Filter *.json -File | Copy-Item -Destination (Join-Path $dir 'data')
$wg = Join-Path $root 'data\wireguard'
if (Test-Path $wg) { Copy-Item $wg (Join-Path $dir 'data') -Recurse }

# only the dated nightly folders rotate; named ones (vitrea-image, vitrea-vbkp, ...) are kept for good
Get-ChildItem (Join-Path $root 'backups') -Directory | Where-Object { $_.Name -match '^\d{4}-\d{2}-\d{2}_\d{4}$' } | Sort-Object Name -Descending | Select-Object -Skip 14 | Remove-Item -Recurse -Force
