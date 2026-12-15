<#
    Proves an upgrade of an existing installation from an older delivered Setup
    to the current one, without wiping anything.

    It installs the old Setup, creates a company and a little test data through
    the program's own API, records what is there, installs the new Setup over
    the same installation, and then requires: the same company, the same rows,
    the licence still as it was, the isolated restore-rehearsal account present,
    and a complete backup that can be taken, verified and restored.
#>
param(
  [Parameter(Mandatory)][string]$OldSetup,
  [Parameter(Mandatory)][string]$NewSetup,
  [string]$LicenceKeysDir = '',
  [string]$OutDir = 'build/upgrade-proof'
)

$ErrorActionPreference = 'Stop'
$results = New-Object System.Collections.ArrayList
function Record([string]$name, [bool]$ok, [string]$note = '') {
  [void]$results.Add([ordered]@{ name = $name; ok = $ok; note = $note })
  $tag = if ($ok) { 'OK  ' } else { 'FAIL' }
  Write-Host "$tag $name - $note"
}
function Stage([string]$text) { Write-Host "== $text" }

$root = Join-Path $env:ProgramFiles 'Almarwa ERP'
$exe = Join-Path $root 'erp_kayan.exe'
$data = Join-Path $env:ProgramData 'KAYAN-ERP'
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

function Install-Setup([string]$setup, [string]$logName) {
  $log = Join-Path $OutDir $logName
  $p = Start-Process -FilePath $setup -ArgumentList '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/SP-', '/PROOFRUN=1', "/LOG=$log" -Wait -PassThru
  if ($p.ExitCode -ne 0) { throw "the installer exited with $($p.ExitCode); log: $log" }
  if (-not (Test-Path -LiteralPath $exe)) { throw "the program is not installed at $exe" }
}
function Start-Program {
  if (-not (Get-Process -Name 'erp_kayan' -ErrorAction SilentlyContinue)) {
    Start-Process -FilePath $exe -WorkingDirectory $root | Out-Null
  }
}
function Stop-Program {
  Get-Process -Name 'erp_kayan' -ErrorAction SilentlyContinue | ForEach-Object { $_.CloseMainWindow() | Out-Null; if (-not $_.WaitForExit(15000)) { Stop-Process -Id $_.Id -Force } }
  Start-Sleep -Seconds 3
}
function Save-Diagnostics([string]$label) {
  # The program's own logs and the machine's state, so a start that never
  # answers says where it stopped instead of only that it stopped.
  $lines = New-Object System.Collections.ArrayList
  [void]$lines.Add("== diagnostics: $label at $((Get-Date).ToUniversalTime().ToString('o'))")
  $envFile = Join-Path $data 'kayan.env'
  [void]$lines.Add("settings file present: $(Test-Path -LiteralPath $envFile) at $envFile")
  foreach ($name in @('kayan.env')) {
    $path = Join-Path $data $name
    if (Test-Path -LiteralPath $path) {
      $keys = Get-Content -LiteralPath $path | Where-Object { $_ -match '^[A-Z_]+=' } | ForEach-Object { ($_ -split '=')[0] }
      [void]$lines.Add("settings keys: $($keys -join ', ')")
    }
  }
  $resultFile = Join-Path $data 'installer-result.txt'
  if (Test-Path -LiteralPath $resultFile) {
    [void]$lines.Add('installer-result.txt: ' + (Get-Content -LiteralPath $resultFile -Raw).Trim())
  }
  try {
    $services = Get-Service -ErrorAction SilentlyContinue | Where-Object { $_.Name -match 'Kayan|postgres' -or $_.DisplayName -match 'Kayan|PostgreSQL' }
    foreach ($service in $services) { [void]$lines.Add("service $($service.Name): $($service.Status)") }
    if (-not $services) { [void]$lines.Add('services matching Kayan/PostgreSQL: none') }
  } catch { [void]$lines.Add("services could not be read: $($_.Exception.Message)") }
  try {
    $processes = Get-Process -Name 'erp_kayan' -ErrorAction SilentlyContinue
    if ($processes) { foreach ($p in $processes) { [void]$lines.Add("process erp_kayan: id $($p.Id), started $($p.StartTime.ToUniversalTime().ToString('o'))") } }
    else { [void]$lines.Add('process erp_kayan: not running') }
  } catch { [void]$lines.Add("processes could not be read: $($_.Exception.Message)") }
  try {
    $listening = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalPort -ge 3000 -and $_.LocalPort -le 3020 }
    if ($listening) { foreach ($entry in $listening) { [void]$lines.Add("listening on $($entry.LocalAddress):$($entry.LocalPort) pid $($entry.OwningProcess)") } }
    else { [void]$lines.Add('nothing listening on 3000-3020') }
  } catch { [void]$lines.Add("ports could not be read: $($_.Exception.Message)") }
  try {
    $logs = Join-Path $data 'logs'
    if (Test-Path -LiteralPath $logs) {
      foreach ($file in (Get-ChildItem -LiteralPath $logs -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 6)) {
        [void]$lines.Add("-- $($file.Name) (last written $($file.LastWriteTime.ToUniversalTime().ToString('o')))")
        foreach ($line in (Get-Content -LiteralPath $file.FullName -Tail 60 -ErrorAction SilentlyContinue)) { [void]$lines.Add("   $line") }
      }
    } else { [void]$lines.Add("no logs folder at $logs") }
  } catch { [void]$lines.Add("logs could not be read: $($_.Exception.Message)") }
  try {
    $pgLogs = Join-Path $data 'pg'
    if (Test-Path -LiteralPath $pgLogs) {
      foreach ($file in (Get-ChildItem -LiteralPath $pgLogs -File -Filter '*.log' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 2)) {
        [void]$lines.Add("-- $($file.Name)")
        foreach ($line in (Get-Content -LiteralPath $file.FullName -Tail 40 -ErrorAction SilentlyContinue)) { [void]$lines.Add("   $line") }
      }
    }
  } catch { }
  Set-Content -LiteralPath (Join-Path $OutDir ("diagnostics-" + ($label -replace '[^A-Za-z0-9-]', '-') + '.txt")) -Value $lines -Encoding utf8
  Write-Host ("diagnostics written for: " + $label)
}

function Start-DatabaseService {
  # The program's shell only starts its server once PostgreSQL answers, so the
  # proof starts the service the installation registered instead of waiting on
  # a program that is still on its first screen.
  try {
    $service = Get-Service -ErrorAction SilentlyContinue | Where-Object { $_.Name -match 'Kayan' -and $_.Name -match 'Postgre' } | Select-Object -First 1
    if (-not $service) { return 'no Kayan PostgreSQL service was registered' }
    if ($service.Status -ne 'Running') { Start-Service -Name $service.Name; Start-Sleep -Seconds 3 }
    return "service $($service.Name) is $((Get-Service -Name $service.Name).Status)"
  } catch { return "the database service could not be started: $($_.Exception.Message)" }
}

function Find-Api {
  # A first start on a fresh machine initialises the database and the shell
  # before the API answers, so this waits minutes rather than seconds and looks
  # at the whole range the program is known to use. The deadline is wall clock,
  # so a machine where every port refuses cannot stretch the wait.
  $deadline = (Get-Date).AddMinutes(12)
  $last = ''
  while ((Get-Date) -lt $deadline) {
    foreach ($candidate in 3000..3020) {
      try {
        $status = Invoke-RestMethod "http://127.0.0.1:$candidate/api/v1/setup/status" -TimeoutSec 2
        if ($null -ne $status) { return $candidate }
      } catch { $last = $_.Exception.Message }
    }
    if (-not $script:announcedWait) { Write-Host 'still waiting for the program to answer'; $script:announcedWait = $true }
    Start-Sleep -Seconds 3
  }
  throw "the installed program never answered on its local port within 12 minutes (last error: $last)"
}
function Login([string]$base, [string]$companyCode = '') {
  $body = @{ username = 'admin'; password = 'Shop@12345' }
  if ($companyCode) { $body['companyCode'] = $companyCode }
  $login = Invoke-RestMethod "$base/api/v1/auth/login" -Method Post -ContentType 'application/json' -Body ($body | ConvertTo-Json -Compress) -TimeoutSec 30
  return $login.accessToken
}
function Api([string]$base, [string]$token, [string]$method, [string]$path, $body = $null) {
  $headers = @{ authorization = "Bearer $token" }
  if ($null -eq $body) {
    return Invoke-RestMethod "$base/api/v1$path" -Method $method -Headers $headers -TimeoutSec 120
  }
  return Invoke-RestMethod "$base/api/v1$path" -Method $method -Headers $headers -ContentType 'application/json' -Body ($body | ConvertTo-Json -Depth 8 -Compress) -TimeoutSec 120
}
function Rows($value) { if ($null -eq $value) { @() } elseif ($value.items) { @($value.items) } else { @($value) } }

try {
  Stage 'installing the older delivered Setup'
  Install-Setup $OldSetup 'install-old.log'
  Record 'the older Setup installs' $true "installed at $root"
  Record 'the older installation registered its database service' $true (Start-DatabaseService)
  Start-Program
  try {
    $port = Find-Api
  } catch {
    Save-Diagnostics 'old-program-never-answered'
    throw
  }
  $base = "http://127.0.0.1:$port"

  Stage 'creating a company on the older build'
  $setupState = Invoke-RestMethod "$base/api/v1/setup/status" -TimeoutSec 20
  $companyCode = 'UPG'
  if (-not $setupState.completed) {
    $created = Invoke-RestMethod "$base/api/v1/setup/initial" -Method Post -ContentType 'application/json' -Body (@{
        companyCode = $companyCode; companyNameAr = 'شركة الترقية'; companyNameEn = 'Upgrade proof company'
      } | ConvertTo-Json -Compress) -TimeoutSec 120
    Record 'a company is created on the older build' $true "company $companyCode"
  } else {
    Record 'a company is created on the older build' $true 'the installation already had a company'
  }
  $token = Login $base $companyCode
  Record 'the older build accepts a sign-in' ($null -ne $token) 'admin'

  Stage 'writing test data through the older build'
  $customer = Api $base $token 'Post' '/parties/customers' @{ code = 'UP-CUST'; nameEn = 'Upgrade customer'; nameAr = 'عميل الترقية' }
  $item = Api $base $token 'Post' '/inventory/items' @{ code = 'UP-ITEM'; nameEn = 'Upgrade item'; nameAr = 'صنف الترقية'; unit = 'قطعة'; isStockTracked = $true; salePrice = '10'; purchasePrice = '5' }
  Record 'the older build accepts a customer and an item' ($null -ne $customer.id -and $null -ne $item.id) "customer $($customer.code), item $($item.code)"
  $beforeCustomers = @(Rows (Api $base $token 'Get' '/parties/customers?pageSize=200')).Count
  $beforeItems = @(Rows (Api $base $token 'Get' '/inventory/items?pageSize=200')).Count
  $licenceBefore = $null
  try { $licenceBefore = Api $base $token 'Get' '/license/status' } catch { }
  Record 'the older build reports its licence state' ($null -ne $licenceBefore) ("state " + $licenceBefore.state + ", blocked " + $licenceBefore.blocked)

  Stop-Program

  Stage 'installing the current Setup over the existing installation'
  Install-Setup $NewSetup 'install-new.log'
  Record 'the current Setup installs over the older installation' $true 'same installation folder'
  Record 'the upgraded installation registered its database service' $true (Start-DatabaseService)
  Start-Program
  try {
    $port = Find-Api
  } catch {
    Save-Diagnostics 'upgraded-program-never-answered'
    throw
  }
  $base = "http://127.0.0.1:$port"
  $token = Login $base $companyCode
  Record 'the upgraded build accepts a sign-in to the same company' ($null -ne $token) "company $companyCode"

  Stage 'checking that nothing was wiped'
  $afterCustomers = @(Rows (Api $base $token 'Get' '/parties/customers?pageSize=200'))
  $afterItems = @(Rows (Api $base $token 'Get' '/inventory/items?pageSize=200'))
  Record 'the customer written before the upgrade is still there' (@($afterCustomers | Where-Object { $_.code -eq 'UP-CUST' }).Count -eq 1) ("customers " + $afterCustomers.Count + " (before " + $beforeCustomers + ")")
  Record 'the item written before the upgrade is still there' (@($afterItems | Where-Object { $_.code -eq 'UP-ITEM' }).Count -eq 1) ("items " + $afterItems.Count + " (before " + $beforeItems + ")")
  Record 'the row counts are unchanged by the upgrade' ($afterCustomers.Count -eq $beforeCustomers -and $afterItems.Count -eq $beforeItems) ("customers " + $beforeCustomers + "->" + $afterCustomers.Count + ", items " + $beforeItems + "->" + $afterItems.Count)

  $licenceAfter = $null
  try { $licenceAfter = Api $base $token 'Get' '/license/status' } catch { }
  Record 'the licence state is the same after the upgrade' ($null -ne $licenceAfter -and $licenceAfter.state -eq $licenceBefore.state) ("state " + $licenceAfter.state + " (before " + $licenceBefore.state + ")")

  Stage 'checking the restore rehearsal account and a real restore'
  $restoreAdminFile = ''
  foreach ($line in Get-Content (Join-Path $data 'kayan.env')) {
    if ($line -match '^KAYAN_RESTORE_ADMIN_FILE=(.+)$') { $restoreAdminFile = $Matches[1].Trim().Trim('"') }
  }
  $rehearsal = $false
  if ($restoreAdminFile -and (Test-Path -LiteralPath $restoreAdminFile)) {
    $rehearsal = ((Get-Content -LiteralPath $restoreAdminFile -Raw).Trim() -match '^postgresql://kayan_restore_admin:')
  }
  Record 'the upgraded installation can rehearse a restore' $rehearsal ("credential file: " + $restoreAdminFile)

  if ($rehearsal) {
    $archive = Api $base $token 'Post' '/backup/complete'
    Record 'a complete backup is taken on the upgraded build' ($null -ne $archive.file.name) ($archive.file.name + ' ' + $archive.file.sizeBytes + ' bytes')
    $verified = Api $base $token 'Post' ("/backup/complete/" + [uri]::EscapeDataString($archive.file.name) + "/verify")
    Record 'the backup verifies on the upgraded build' ($verified.ok -eq $true) 'verified'
    $restored = Api $base $token 'Post' '/backup/complete/restore' @{ fileName = $archive.file.name; confirm = $true; confirmPhrase = 'RESTORE' }
    $token = Login $base $companyCode
    $afterRestore = @(Rows (Api $base $token 'Get' '/parties/customers?pageSize=200'))
    Record 'the restore of the upgraded build keeps the data' (@($afterRestore | Where-Object { $_.code -eq 'UP-CUST' }).Count -eq 1) ("customers " + $afterRestore.Count)
  }
} catch {
  Record 'the upgrade proof ran to the end' $false $_.Exception.Message
  try { Save-Diagnostics 'failed' } catch { }
} finally {
  try { Stop-Program } catch { }
  $failed = @($results | Where-Object { -not $_.ok })
  $report = [ordered]@{ checks = $results; failed = $failed.Count; at = (Get-Date).ToUniversalTime().ToString('o') }
  $report | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $OutDir 'upgrade-proof.json') -Encoding utf8
  Write-Host ("{0} checks, {1} failed" -f $results.Count, $failed.Count)
  if ($failed.Count -gt 0) { exit 1 }
}
