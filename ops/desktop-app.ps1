# Puts KLEIN on this PC's desktop as an app of its own: a window without browser bars, with the house icon.
# It runs ops/klein-open.ps1, which reaches the hub on the closet server through a private SSH tunnel, so this PC
# keeps full management (the server trusts only requests made on itself).
# Uses Microsoft Edge, which is part of Windows, in its own separate profile. Run again any time to rebuild.
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$png  = Join-Path $root 'app\icon-512.png'
$ico  = Join-Path $root 'app\klein.ico'

# ---- icon file: several sizes, each stored as PNG inside the .ico ----
Add-Type -AssemblyName System.Drawing
$src = [System.Drawing.Image]::FromFile($png)
$sizes = 16, 24, 32, 48, 64, 128, 256
$images = foreach ($s in $sizes) {
  $bmp = New-Object System.Drawing.Bitmap $s, $s
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.InterpolationMode = 'HighQualityBicubic'; $g.SmoothingMode = 'HighQuality'; $g.PixelOffsetMode = 'HighQuality'
  $g.DrawImage($src, 0, 0, $s, $s); $g.Dispose()
  $ms = New-Object System.IO.MemoryStream
  $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
  , $ms.ToArray()
}
$src.Dispose()
$out = New-Object System.IO.MemoryStream
$w = New-Object System.IO.BinaryWriter $out
$w.Write([uint16]0); $w.Write([uint16]1); $w.Write([uint16]$sizes.Count)
$offset = 6 + 16 * $sizes.Count
for ($i = 0; $i -lt $sizes.Count; $i++) {
  $s = $sizes[$i]; $b = [byte]($s % 256)
  $w.Write($b); $w.Write($b); $w.Write([byte]0); $w.Write([byte]0)
  $w.Write([uint16]1); $w.Write([uint16]32)
  $w.Write([uint32]$images[$i].Length); $w.Write([uint32]$offset)
  $offset += $images[$i].Length
}
foreach ($img in $images) { $w.Write($img) }
$w.Flush()
[System.IO.File]::WriteAllBytes($ico, $out.ToArray())

# ---- shortcuts: desktop and Start (from Start it can also be pinned to the taskbar) ----
# the icon is kept next to the installed hub, so the shortcut does not depend on this repo folder
$hub = Join-Path $env:USERPROFILE 'HomeHub\app'
if (Test-Path $hub) { Copy-Item $ico $hub -Force; $ico = Join-Path $hub 'klein.ico' }
$edge = @("${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $edge) { throw 'Microsoft Edge was not found on this PC' }
$profile = Join-Path $env:LOCALAPPDATA 'KLEIN\desktop-app'
New-Item -ItemType Directory -Force $profile | Out-Null
$sh = New-Object -ComObject WScript.Shell
$places = @([Environment]::GetFolderPath('Desktop'), (Join-Path ([Environment]::GetFolderPath('StartMenu')) 'Programs'))
foreach ($dir in $places) {
  $lnk = Join-Path $dir 'KLEIN.lnk'
  $sc = $sh.CreateShortcut($lnk)
  $sc.TargetPath = "$env:WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe"
  $sc.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$(Join-Path $PSScriptRoot 'klein-open.ps1')`""
  $sc.IconLocation = "$ico,0"
  $sc.Description = 'KLEIN'
  $sc.WorkingDirectory = Split-Path $ico
  $sc.Save()
  "shortcut: $lnk"
}
"icon: $ico"
