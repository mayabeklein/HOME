# Started by the "HomeHub" scheduled task at logon. Supervises the hub: if node exits for any reason,
# it is started again after 10 seconds. Console output is kept in data\hub.log (rotated at 5 MB).
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
[Console]::OutputEncoding = [Text.Encoding]::UTF8   # node writes UTF-8 (Hebrew)
$OutputEncoding = [Text.Encoding]::UTF8
$PSDefaultParameterValues['Out-File:Encoding'] = 'utf8'
$node = 'C:\Program Files\nodejs\node.exe'
$log = Join-Path $root 'data\hub.log'
while ($true) {
  if ((Test-Path $log) -and (Get-Item $log).Length -gt 5MB) { Move-Item $log "$log.old" -Force }
  & $node --disable-warning=ExperimentalWarning hub\src\main.ts *>> $log
  Add-Content $log "[supervisor] $(Get-Date -Format s) hub exited with code $LASTEXITCODE - restarting in 10s" -Encoding utf8
  Start-Sleep 10
}
