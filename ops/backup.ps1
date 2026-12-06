# Nightly backup of the home hub: consistent SQLite snapshot (VACUUM INTO) + config. Keeps the newest 14.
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

Get-ChildItem (Join-Path $root 'backups') -Directory | Sort-Object Name -Descending | Select-Object -Skip 14 | Remove-Item -Recurse -Force
