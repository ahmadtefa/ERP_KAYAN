<#
  Proves, on the installed program, that a licence row written before the
  stored vendor proof can be proven again with the key it already recorded.

  The security pass of 23 December made status() stop believing a licence row
  unless a stored vendor key proves it, and the same build told the shop to
  paste the key again. It then refused that paste as "already used", so an
  installation whose row predates the stored proof was blocked with no way
  out. Ahmed's licence is exactly that row.

  This puts an activated installation into that state for real - the row keeps
  its key id, licence, type, machine and payload text, and only the vendor
  proof is cleared - reads the status, then re-enters the same activation key
  and reads the status again. Every step is recorded and any failure ends the
  job, so a green run is the proof itself.

  Nothing is signed here and no supplier key is involved: the key comes from
  the throwaway pair the build job made for this proof.
#>
param(
  [Parameter(Mandatory = $true)][string]$Api,
  [Parameter(Mandatory = $true)][string]$Token,
  [Parameter(Mandatory = $true)][string]$LicenceId,
  [Parameter(Mandatory = $true)][string]$Key,
  [string]$OutDir = 'build/native-proof'
)
$ErrorActionPreference = 'Stop'
$steps = New-Object System.Collections.ArrayList
$headers = @{ authorization = "Bearer $Token" }

function Call([string]$method, [string]$path, $body) {
  $uri = "$Api$path"
  try {
    if ($null -ne $body) {
      $r = Invoke-RestMethod -Uri $uri -Method $method -Headers $headers -ContentType 'application/json' -Body ($body | ConvertTo-Json -Compress) -TimeoutSec 60
    } else {
      $r = Invoke-RestMethod -Uri $uri -Method $method -Headers $headers -TimeoutSec 60
    }
    return @{ ok = $true; status = 200; json = $r; body = ($r | ConvertTo-Json -Depth 12 -Compress) }
  } catch {
    $status = 0; $text = ''
    try { $status = [int]$_.Exception.Response.StatusCode } catch { }
    try {
      $resp = $_.Exception.Response
      if ($resp) { $sr = New-Object System.IO.StreamReader($resp.GetResponseStream()); $text = $sr.ReadToEnd() }
    } catch { }
    $code = ''
    try { $code = [string](($text | ConvertFrom-Json).code) } catch { }
    return @{ ok = $false; status = $status; body = $text; code = $code }
  }
}

function Db([string]$sql) {
  $line = Get-Content 'C:\ProgramData\KAYAN-ERP\kayan.env' | Where-Object { $_ -match '^ADMIN_DATABASE_URL=' } | Select-Object -First 1
  if (-not $line) { throw 'No ADMIN_DATABASE_URL in the machine settings.' }
  $url = $line.Substring('ADMIN_DATABASE_URL='.Length).Trim().Trim('"')
  if ($url -notmatch '^postgresql://([^:]+):([^@]+)@([^:/]+):(\d+)/') { throw 'ADMIN_DATABASE_URL has an unexpected shape.' }
  $u = $Matches[1]; $p = $Matches[2]; $h = $Matches[3]; $port = $Matches[4]
  Write-Host "::add-mask::$p"
  $psql = Get-ChildItem -Path $env:ProgramFiles -Recurse -Filter psql.exe -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $psql) { throw 'psql.exe was not found in the installed program.' }
  $env:PGPASSWORD = $p
  $env:PGCLIENTENCODING = 'UTF8'
  $o = & $psql.FullName -h $h -p $port -U $u -d erp_kayan -tA -v ON_ERROR_STOP=1 -c $sql
  if ($LASTEXITCODE -ne 0) { throw "psql failed: $sql" }
  # psql prints command tags (UPDATE 1) beside the result, and the masking line
  # above goes to the same stream: neither of them is an answer.
  $clean = @(($o | Out-String) -split "`n" | ForEach-Object { $_.Trim() } |
    Where-Object { $_ -and ($_ -notmatch '^::') -and ($_ -notmatch '^(UPDATE|INSERT|DELETE|CREATE|DROP|ALTER|SELECT|SET|BEGIN|COMMIT) \d*$') })
  return ($clean -join "`n")
}

function Record([string]$what, [bool]$ok, [string]$note) {
  $null = $steps.Add([ordered]@{ step = $what; ok = $ok; note = $note })
  Write-Host ("{0} {1} - {2}" -f $(if ($ok) { 'OK  ' } else { 'FAIL' }), $what, $note)
  if (-not $ok) { throw "not proven: $what ($note)" }
}

$result = [ordered]@{
  provenAt = (Get-Date).ToString('o')
  licenceId = $LicenceId
  steps = $steps
  before = $null
  legacy = $null
  after = $null
  reproofAnswer = $null
}

try {
  # 1. The installation this proof starts from is activated and not blocked.
  $before = (Call 'Get' '/license/status' $null)
  if (-not $before.ok) { throw "the licence status could not be read: $($before.body)" }
  $b = $before.json
  $result.before = $b
  Record 'the installed program starts activated and not blocked' (($b.state -eq 'ACTIVE') -and (-not [bool]$b.blocked)) ("state $($b.state), blocked $($b.blocked), licence $($b.licenseId), expires $($b.expiresAt), seats $($b.seats.used)/$($b.seats.limit)")

  # 2. Put the row back to the state Ahmed's licence is in: the record keeps
  #    everything it was created from, and loses only the stored vendor proof.
  $null = Db "UPDATE license_keys SET ""signedKey"" = NULL WHERE ""licenseId"" = '$LicenceId'"
  $rowCount = Db "SELECT count(*) FROM license_keys WHERE ""licenseId"" = '$LicenceId'"
  $stillProven = Db "SELECT count(*) FROM license_keys WHERE ""licenseId"" = '$LicenceId' AND ""signedKey"" IS NOT NULL"
  $rowCount = [string]$rowCount
  $stillProven = [string]$stillProven
  Record 'the licence row is put back to a row from before the stored proof' (($rowCount -eq '1') -and ($stillProven -eq '0')) ("$rowCount row(s) for this licence, $stillProven of them still carrying the vendor proof")

  # 3. That state must read as invalid and blocked - this is what Ahmed sees.
  $legacy = (Call 'Get' '/license/status' $null)
  if (-not $legacy.ok) { throw "the licence status could not be read after clearing the proof: $($legacy.body)" }
  $l = $legacy.json
  $result.legacy = $l
  Record 'a row without its stored proof reads INVALID_STATUS and blocks the program' (($l.state -eq 'INVALID_STATUS') -and ([bool]$l.blocked)) ("state $($l.state), blocked $($l.blocked)")

  # 4. The same activation key is accepted instead of refused as already used.
  $again = (Call 'Post' '/license/activate' @{ key = $Key })
  $result.reproofAnswer = $again.body
  Record 're-entering the same activation key is accepted, not refused as already used' ([bool]$again.ok) ("answered $($again.status) $($again.code)")

  # 5. The row is proven again: active, not blocked.
  $after = (Call 'Get' '/license/status' $null)
  if (-not $after.ok) { throw "the licence status could not be read after re-entering the key: $($after.body)" }
  $a = $after.json
  $result.after = $a
  Record 'the licence is ACTIVE again and the program is not blocked' (($a.state -eq 'ACTIVE') -and (-not [bool]$a.blocked)) ("state $($a.state), blocked $($a.blocked)")

  # 6. Nothing about the licence itself moved: same licence, same term, same seats.
  $sameTerm = ([string]$a.licenseId -eq [string]$b.licenseId) -and ([string]$a.expiresAt -eq [string]$b.expiresAt) -and ([bool]$a.perpetual -eq [bool]$b.perpetual)
  $sameSeats = ([int]$a.seats.limit -eq [int]$b.seats.limit) -and ([int]$a.seats.used -eq [int]$b.seats.used)
  Record 'the licence did not move: same licence id, same expiry, same seats' ($sameTerm -and $sameSeats) ("licence $($a.licenseId), expires $($a.expiresAt) (was $($b.expiresAt)), seats $($a.seats.used)/$($a.seats.limit) (was $($b.seats.used)/$($b.seats.limit))")

  # 7. The proof is stored beside the same record, and no second record appeared.
  $rows = [string](Db "SELECT count(*) || ' row(s), ' || count(""signedKey"") || ' with the vendor proof' FROM license_keys WHERE ""licenseId"" = '$LicenceId'")
  $oneProvenRow = ($rows.Trim() -eq '1 row(s), 1 with the vendor proof')
  Record 'the vendor proof sits on the record that was already there' $oneProvenRow $rows
  $result.rowCount = $rows
  $result.ok = $true
} catch {
  $result.ok = $false
  $result.failure = $_.Exception.Message
  Write-Host "::error title=Licence reproof proof::$_"
} finally {
  New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
  ($result | ConvertTo-Json -Depth 12) | Set-Content -LiteralPath (Join-Path $OutDir 'licence-reproof.json') -Encoding utf8
  $lines = New-Object System.Collections.ArrayList
  foreach ($s in $steps) { $null = $lines.Add(("{0} {1} - {2}" -f $(if ($s.ok) { 'OK  ' } else { 'FAIL' }), $s.step, $s.note)) }
  if ($result.failure) { $null = $lines.Add("FAILED: $($result.failure)") }
  $lines -join "`n" | Set-Content -LiteralPath (Join-Path $OutDir 'licence-reproof.log') -Encoding utf8
  Write-Host '---- licence reproof proof'
  Write-Host ($lines -join "`n")
}

if (-not $result.ok) { throw "the licence reproof proof did not hold: $($result.failure)" }
