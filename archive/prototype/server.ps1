# Home control prototype - local web server (Windows PowerShell 5.1, no installs needed)
# Run:  powershell -ExecutionPolicy Bypass -File server.ps1   then open http://localhost:8787
param([int]$Port = 8787)

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$devices = Get-Content (Join-Path $root 'devices.json') -Raw -Encoding UTF8 | ConvertFrom-Json
. (Join-Path $root 'vitrea.ps1')
$secretsPath = Join-Path $root 'secrets.local.json'   # NOT in the repo. Created by the user from secrets.example.json
$vitreaMapPath = Join-Path $root 'vitrea-map.json'

function Get-Secrets {
    if (-not (Test-Path $secretsPath)) { return $null }
    return Get-Content $secretsPath -Raw -Encoding UTF8 | ConvertFrom-Json
}

function Get-VitreaDetails($d, [switch]$Rebuild) {
    $sec = Get-Secrets
    if (-not $sec -or -not $sec.vitrea -or -not $sec.vitrea.user -or -not $sec.vitrea.password) { return [ordered]@{ note = 'no-credentials' } }
    $sess = Connect-Vitrea $d.ip 11503 $sec.vitrea.user $sec.vitrea.password
    try {
        if ($Rebuild -or -not (Test-Path $vitreaMapPath)) {
            $m = Get-VitreaMap $sess
            [IO.File]::WriteAllText($vitreaMapPath, ($m | ConvertTo-Json -Depth 8), [Text.UTF8Encoding]::new($false))
        }
        $map = Get-Content $vitreaMapPath -Raw -Encoding UTF8 | ConvertFrom-Json
        $states = Get-VitreaStates $sess $map
        $roomName = @{}; foreach ($r in $map.rooms) { $roomName[[int]$r.id] = $r.name }
        $rooms = [ordered]@{}
        foreach ($node in $map.nodes) {
            $rn = if ($roomName.ContainsKey([int]$node.room)) { $roomName[[int]$node.room] } else { '' }
            if (-not $rooms.Contains($rn)) { $rooms[$rn] = @() }
            foreach ($k in $node.keys) {
                $s = $states | Where-Object { $_.node -eq $node.id -and $_.key -eq $k.key } | Select-Object -First 1
                $rooms[$rn] += [ordered]@{ node = $node.id; key = $k.key; name = $k.name; on = [bool]$s.on; level = $s.level }
            }
        }
        return [ordered]@{ rooms = @($rooms.Keys | ForEach-Object { [ordered]@{ name = $_; keys = @($rooms[$_]) } }); mapBuilt = $map.built }
    } finally { Close-Vitrea $sess }
}

# Only these commands may be sent to devices (whitelist)
$MarantzCmds = @('PWON','PWSTANDBY','MVUP','MVDOWN','MUON','MUOFF','Z2ON','Z2OFF','Z2UP','Z2DOWN')
$PioneerCmds = @('PWR01','PWR00','MVLUP','MVLDOWN','AMT01','AMT00')
$PioneerInputs = @{ '00'='VCR/DVR'; '01'='CBL/SAT'; '02'='GAME'; '03'='AUX'; '05'='PC'; '10'='BD/DVD'; '11'='STRM BOX'; '12'='TV'; '22'='PHONO'; '23'='CD'; '24'='FM'; '25'='AM'; '29'='USB'; '2B'='NET'; '2E'='Bluetooth' }

function Test-Port([string]$ip, [int]$port, [int]$ms = 800) {
    $c = [System.Net.Sockets.TcpClient]::new()
    try { return ($c.ConnectAsync($ip, $port).Wait($ms) -and $c.Connected) } catch { return $false } finally { $c.Dispose() }
}

function Get-Http([string]$url, [int]$sec = 3) {
    $r = Invoke-WebRequest $url -UseBasicParsing -TimeoutSec $sec
    return [Text.Encoding]::UTF8.GetString($r.RawContentStream.ToArray())
}

function Get-XmlVal([string]$xml, [string]$tag) {
    if ($xml -match "<$tag><value>([^<]*)</value>") { return $matches[1] } else { return $null }
}

function Send-Iscp([string]$ip, [string]$cmd) {
    $c = [System.Net.Sockets.TcpClient]::new()
    try {
        if (-not $c.ConnectAsync($ip, 60128).Wait(1500)) { throw "no connection" }
        $s = $c.GetStream(); $s.ReadTimeout = 1200
        $data = [Text.Encoding]::ASCII.GetBytes("!1$cmd`r")
        $len = [BitConverter]::GetBytes([int]$data.Length); [Array]::Reverse($len)
        $pkt = [byte[]](0x49,0x53,0x43,0x50,0,0,0,16) + $len + [byte[]](1,0,0,0) + $data
        $s.Write($pkt, 0, $pkt.Length)
        $buf = New-Object byte[] 8192; $out = ''
        $sw = [Diagnostics.Stopwatch]::StartNew()
        $want = $cmd.Substring(0,3)
        while ($sw.ElapsedMilliseconds -lt 1500) {
            try { $n = $s.Read($buf, 0, $buf.Length) } catch { break }
            if ($n -le 0) { break }
            $out += [Text.Encoding]::ASCII.GetString($buf, 0, $n)
            if ($out -match "!1$want([0-9A-Fa-fN/]{2})") { return $matches[1] }
        }
        return $null
    } finally { $c.Dispose() }
}

function Get-DeviceStatus($d) {
    $st = [ordered]@{ id = $d.id; name = $d.name; ip = $d.ip; type = $d.type; online = $false; details = @{} }
    $st.online = Test-Port $d.ip $d.port
    if (-not $st.online) { return $st }
    try {
        switch ($d.type) {
            'marantz' {
                $m = Get-Http "http://$($d.ip)/goform/formMainZone_MainZoneXml.xml"
                $z = Get-Http "http://$($d.ip)/goform/formZone2_Zone2XmlStatusLite.xml"
                $st.details = [ordered]@{
                    power = (Get-XmlVal $m 'ZonePower'); input = (Get-XmlVal $m 'InputFuncSelect')
                    volume = (Get-XmlVal $m 'MasterVolume'); mute = (Get-XmlVal $m 'Mute')
                    z2power = (Get-XmlVal $z 'Power'); z2input = (Get-XmlVal $z 'InputFuncSelect'); z2volume = (Get-XmlVal $z 'MasterVolume')
                }
            }
            'pioneer' {
                $p = Send-Iscp $d.ip 'PWRQSTN'; $v = Send-Iscp $d.ip 'MVLQSTN'; $i = Send-Iscp $d.ip 'SLIQSTN'
                $inName = if ($i -and $PioneerInputs.ContainsKey($i.ToUpper())) { $PioneerInputs[$i.ToUpper()] } else { $i }
                $st.details = [ordered]@{
                    power = $(if ($p -eq '01') { 'ON' } elseif ($p -eq '00') { 'STANDBY' } else { $p })
                    volume = $(if ($v -match '^[0-9A-Fa-f]{2}$') { [Convert]::ToInt32($v,16) / 2 } else { $v })
                    input = $inName
                }
            }
            'samsung' {
                $j = (Get-Http "http://$($d.ip):8001/api/v2/") | ConvertFrom-Json
                $st.details = [ordered]@{ power = $j.device.PowerState; model = $j.device.modelName; network = $j.device.networkType }
            }
            'cast' {
                $j = (Get-Http "http://$($d.ip):8008/setup/eureka_info?params=name,device_info") | ConvertFrom-Json
                $st.details = [ordered]@{ castName = $j.name }
            }
            'rti' {
                $html = Get-Http "http://$($d.ip)/"
                $st.details = [ordered]@{ diagnostics = "http://$($d.ip)/" }
            }
            'vitrea' { $st.details = Get-VitreaDetails $d }
        }
    } catch { $st.details = @{ error = $_.Exception.Message } }
    return $st
}

function Send-Json($ctx, $obj, [int]$code = 200) {
    $bytes = [Text.Encoding]::UTF8.GetBytes(($obj | ConvertTo-Json -Depth 6))
    $ctx.Response.StatusCode = $code
    $ctx.Response.ContentType = 'application/json; charset=utf-8'
    $ctx.Response.OutputStream.Write($bytes, 0, $bytes.Length)
}

$listener = [System.Net.HttpListener]::new()
$listener.Prefixes.Add("http://localhost:$Port/")
$listener.Start()
Write-Host "Home control running at http://localhost:$Port/"

while ($listener.IsListening) {
    $ctx = $listener.GetContext()
    $path = $ctx.Request.Url.AbsolutePath
    $q = $ctx.Request.QueryString
    try {
        if ($path -eq '/' -or $path -eq '/index.html') {
            $bytes = [IO.File]::ReadAllBytes((Join-Path $root 'index.html'))
            $ctx.Response.ContentType = 'text/html; charset=utf-8'
            $ctx.Response.OutputStream.Write($bytes, 0, $bytes.Length)
        }
        elseif ($path -eq '/api/status') {
            Send-Json $ctx @($devices | ForEach-Object { Get-DeviceStatus $_ })
        }
        elseif ($path -eq '/api/vitrea/remap' -and $ctx.Request.HttpMethod -eq 'POST') {
            $d = $devices | Where-Object { $_.type -eq 'vitrea' } | Select-Object -First 1
            Send-Json $ctx (Get-VitreaDetails $d -Rebuild)
        }
        elseif ($path -eq '/api/cmd' -and $ctx.Request.HttpMethod -eq 'POST') {
            $d = $devices | Where-Object { $_.id -eq $q['id'] } | Select-Object -First 1
            $cmd = [string]$q['cmd']
            if (-not $d) { Send-Json $ctx @{ ok = $false; error = 'unknown device' } 400 }
            elseif ($d.type -eq 'marantz' -and $MarantzCmds -contains $cmd) {
                $null = Get-Http "http://$($d.ip)/goform/formiPhoneAppDirect.xml?$cmd"
                Send-Json $ctx @{ ok = $true }
            }
            elseif ($d.type -eq 'pioneer' -and $PioneerCmds -contains $cmd) {
                $null = Send-Iscp $d.ip $cmd
                Send-Json $ctx @{ ok = $true }
            }
            else { Send-Json $ctx @{ ok = $false; error = 'command not allowed' } 400 }
        }
        else { $ctx.Response.StatusCode = 404 }
    } catch {
        try { Send-Json $ctx @{ ok = $false; error = $_.Exception.Message } 500 } catch {}
    } finally { $ctx.Response.Close() }
}
