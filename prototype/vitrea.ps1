# Vitrea VBox - READ-ONLY client, mobile-app protocol (TCP 11503, "VTP" framing)
# Frame: 56 54 50 3E|3C, opcode, len(=payload+2), msgId, payload..., checksum(sum of all previous bytes & 0xFF)
# Based on the community client codecrumb/vitrea-ha (_mobile_client.py). Framing verified live on 6.12.2026.
# Only opcodes in $VtpReadOps can be sent. Write opcodes (0x32 set key, 0x3E run scenario) are blocked on purpose.

$VtpReadOps = @(0x01,0x02,0x03,0x04,0x05,0x14,0x15,0x1E,0x1F,0x28,0x33,0x34,0x3C,0x3D,0x42)

function New-VtpFrame([int]$op, [int]$id, [byte[]]$payload = @()) {
    $f = [byte[]](@(0x56,0x54,0x50,0x3E,$op,($payload.Length + 2),$id) + $payload)
    $sum = 0; foreach ($b in $f) { $sum = ($sum + $b) -band 0xFF }
    return [byte[]]($f + [byte]$sum)
}

function ConvertTo-VtpString([string]$s) {
    $e = [Text.Encoding]::Unicode.GetBytes($s)
    if ($e.Length -gt 255) { throw 'string too long' }
    return [byte[]](@($e.Length) + $e)
}

function Read-VtpFrame($sess, [int]$ms) {
    $b = $sess.buf; $sw = [Diagnostics.Stopwatch]::StartNew()
    while ($true) {
        while ($b.Count -ge 4 -and -not ($b[0] -eq 0x56 -and $b[1] -eq 0x54 -and $b[2] -eq 0x50 -and $b[3] -eq 0x3C)) { $b.RemoveAt(0) }
        if ($b.Count -ge 6) {
            $total = 6 + $b[5]
            if ($b.Count -ge $total) {
                $f = $b.GetRange(0, $total).ToArray(); $b.RemoveRange(0, $total)
                $sum = 0; for ($i = 0; $i -lt $total - 1; $i++) { $sum = ($sum + $f[$i]) -band 0xFF }
                if ($sum -ne $f[$total - 1]) { continue }   # bad checksum - drop frame
                $data = if ($total -gt 8) { [byte[]]$f[7..($total - 2)] } else { [byte[]]@() }
                return @{ op = [int]$f[4]; id = [int]$f[6]; data = $data }
            }
        }
        $left = $ms - $sw.ElapsedMilliseconds
        if ($left -le 0) { return $null }
        $sess.stream.ReadTimeout = [Math]::Max(50, [int]$left)
        try { $n = $sess.stream.Read($sess.tmp, 0, $sess.tmp.Length) } catch { return $null }
        if ($n -le 0) { throw 'vitrea connection closed' }
        $b.AddRange([byte[]]$sess.tmp[0..($n - 1)])
    }
}

function Invoke-Vtp($sess, [int]$op, [byte[]]$payload = @(), [int]$ms = 2500) {
    if ($VtpReadOps -notcontains $op) { throw ("vitrea opcode 0x{0:X2} not allowed (read-only)" -f $op) }
    $sess.id = ($sess.id % 255) + 1
    $f = New-VtpFrame $op $sess.id $payload
    $sess.stream.Write($f, 0, $f.Length)
    $sw = [Diagnostics.Stopwatch]::StartNew()
    while ($sw.ElapsedMilliseconds -lt $ms) {
        $r = Read-VtpFrame $sess ($ms - [int]$sw.ElapsedMilliseconds)
        if (-not $r) { break }
        if ($r.op -eq $op -or $r.op -eq 0) { return $r }   # other frames are unsolicited pushes
    }
    throw ("vitrea timeout on 0x{0:X2}" -f $op)
}

function Connect-Vitrea([string]$ip, [int]$port, [string]$user, [string]$pass) {
    $c = [System.Net.Sockets.TcpClient]::new()
    if (-not $c.ConnectAsync($ip, $port).Wait(2000)) { $c.Dispose(); throw 'vitrea: no connection' }
    $sess = @{ client = $c; stream = $c.GetStream(); buf = [Collections.Generic.List[byte]]::new(); tmp = New-Object byte[] 4096; id = 0 }
    $r = Invoke-Vtp $sess 0x01 ([byte[]]((ConvertTo-VtpString $user) + (ConvertTo-VtpString $pass)))
    if ($r.op -ne 0x01) {
        $code = if ($r.data.Length) { $r.data[0] } else { -1 }
        $c.Dispose()
        if ($code -eq 2) { throw 'vitrea: wrong username or password' }
        throw "vitrea: login rejected (code $code) - the user may already be connected from another device"
    }
    return $sess
}

function Close-Vitrea($sess) {
    if (-not $sess) { return }
    try { $f = New-VtpFrame 0x02 (($sess.id % 255) + 1); $sess.stream.Write($f, 0, $f.Length); Start-Sleep -Milliseconds 200 } catch {}
    $sess.client.Dispose()
}

function Get-Utf16Name([byte[]]$d) {
    # Names are sent as [byteLength][UTF-16LE bytes]. Find the longest plausible one.
    $best = ''
    for ($i = 0; $i -lt $d.Length; $i++) {
        $L = $d[$i]
        if ($L -ge 2 -and ($L % 2) -eq 0 -and ($i + 1 + $L) -le $d.Length) {
            $s = [Text.Encoding]::Unicode.GetString($d, $i + 1, $L)
            if ($s -match "^[\p{L}\p{N} .\-_/()'`"+]+$" -and $s.Length -gt $best.Length) { $best = $s.Trim() }
        }
    }
    return $best
}

function ConvertTo-Hex([byte[]]$d) { ($d | ForEach-Object { $_.ToString('X2') }) -join ' ' }

function Get-VitreaMap($sess) {
    $rooms = @()
    $r = Invoke-Vtp $sess 0x14
    if ($r.op -eq 0x14 -and $r.data.Length -ge 2 -and $r.data[0] -gt 0) {
        foreach ($rid in $r.data[1..$r.data[0]]) {
            $p = Invoke-Vtp $sess 0x15 ([byte[]]@($rid))
            $name = ''
            if ($p.op -eq 0x15 -and $p.data.Length -ge 3) { $L = $p.data[2]; if ($L -gt 0 -and 3 + $L -le $p.data.Length) { $name = [Text.Encoding]::Unicode.GetString($p.data, 3, $L) } }
            $rooms += [ordered]@{ id = [int]$rid; name = $name; raw = (ConvertTo-Hex $p.data) }
        }
    }
    $nodes = @()
    $n = Invoke-Vtp $sess 0x1E
    if ($n.op -eq 0x1E -and $n.data.Length -ge 2 -and $n.data[0] -gt 0) {
        foreach ($nid in $n.data[1..$n.data[0]]) {
            $p = Invoke-Vtp $sess 0x1F ([byte[]]@($nid))
            $type = $null; $nk = 0; $room = $null
            if ($p.op -eq 0x1F -and $p.data.Length -ge 6) { $type = [int]$p.data[1]; $nk = [int]$p.data[2]; $room = [int]$p.data[5] }
            $keys = @()
            for ($k = 0; $k -lt $nk; $k++) {
                $kp = Invoke-Vtp $sess 0x28 ([byte[]]@($nid, ($k + 1)))
                $keys += [ordered]@{ key = $k; name = (Get-Utf16Name $kp.data); raw = (ConvertTo-Hex $kp.data) }
            }
            $nodes += [ordered]@{ id = [int]$nid; type = $type; room = $room; keys = $keys; raw = (ConvertTo-Hex $p.data) }
        }
    }
    return [ordered]@{ built = (Get-Date).ToString('s'); rooms = $rooms; nodes = $nodes }
}

function Get-VitreaStates($sess, $map) {
    $out = @()
    foreach ($node in $map.nodes) {
        $r = Invoke-Vtp $sess 0x34 ([byte[]]@($node.id))
        if ($r.op -ne 0x34 -or $r.data.Length -lt 2) { continue }
        $count = $r.data[1]
        for ($k = 0; $k -lt $count; $k++) {
            $o = 2 + 4 * $k
            if ($o + 3 -ge $r.data.Length + 1) { break }
            $out += @{ node = $node.id; key = $k; on = ($r.data[$o] -eq 0x4F); level = [int]$r.data[$o + 1] }
        }
    }
    return $out
}
