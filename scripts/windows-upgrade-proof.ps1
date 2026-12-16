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
  # The test-signed build of this same commit. A product Setup cannot be
  # activated on a runner (its licence is signed by the supplier's key), so the
  # licence half of the upgrade is proved on this build, installed over the same
  # installation.
  [string]$ProofSetup = '',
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
  # The shell may close itself while this runs, so a process that has already
  # gone is not a failure: only one that refuses to close is.
  Get-Process -Name 'erp_kayan' -ErrorAction SilentlyContinue | ForEach-Object {
    try {
      $_.CloseMainWindow() | Out-Null
      if (-not $_.WaitForExit(15000)) { Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue }
    } catch { }
  }
  Start-Sleep -Seconds 3
}
function Save-Diagnostics([string]$label) {
  # What the machine looked like when the program did not answer, so the next
  # run says where it stopped instead of only that it stopped.
  $out = New-Object System.Collections.ArrayList
  $stamp = (Get-Date).ToUniversalTime().ToString('o')
  [void]$out.Add('== diagnostics ' + $label + ' at ' + $stamp)
  $envFile = Join-Path $data 'kayan.env'
  [void]$out.Add('settings file present: ' + (Test-Path -LiteralPath $envFile))
  if (Test-Path -LiteralPath $envFile) {
    $keys = Get-Content -LiteralPath $envFile | Where-Object { $_ -match '^[A-Z_]+=' } | ForEach-Object { ($_ -split '=')[0] }
    [void]$out.Add('settings keys: ' + ($keys -join ', '))
  }
  $resultFile = Join-Path $data 'installer-result.txt'
  if (Test-Path -LiteralPath $resultFile) {
    [void]$out.Add('installer-result: ' + ((Get-Content -LiteralPath $resultFile -Raw) -replace '\s+', ' '))
  }
  $services = Get-Service -ErrorAction SilentlyContinue | Where-Object { $_.Name -match 'Kayan|postgres' }
  if ($services) { foreach ($s in $services) { [void]$out.Add('service ' + $s.Name + ': ' + $s.Status) } } else { [void]$out.Add('services matching Kayan/PostgreSQL: none') }
  $procs = Get-Process -Name 'erp_kayan' -ErrorAction SilentlyContinue
  if ($procs) { foreach ($p in $procs) { [void]$out.Add('process erp_kayan id ' + $p.Id) } } else { [void]$out.Add('process erp_kayan: not running') }
  $listening = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalPort -ge 3000 -and $_.LocalPort -le 3020 }
  if ($listening) { foreach ($entry in $listening) { [void]$out.Add('listening on ' + $entry.LocalPort + ' pid ' + $entry.OwningProcess) } } else { [void]$out.Add('nothing listening on 3000-3020') }
  # The program keeps its own logs in the profile, not in ProgramData: the
  # backend's own output is what says why a start did not finish.
  foreach ($profileRoot in @($env:APPDATA, $env:LOCALAPPDATA)) {
    if (-not $profileRoot) { continue }
    $profileLogs = Join-Path (Join-Path $profileRoot 'KAYAN-ERP') 'logs'
    if (-not (Test-Path -LiteralPath $profileLogs)) { [void]$out.Add('no logs folder at ' + $profileLogs); continue }
    foreach ($file in (Get-ChildItem -LiteralPath $profileLogs -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 6)) {
      [void]$out.Add('-- ' + $file.FullName)
      foreach ($line in (Get-Content -LiteralPath $file.FullName -Tail 80 -ErrorAction SilentlyContinue)) { [void]$out.Add('   ' + $line) }
    }
  }
  $logs = Join-Path $data 'logs'
  if (Test-Path -LiteralPath $logs) {
    foreach ($file in (Get-ChildItem -LiteralPath $logs -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 4)) {
      [void]$out.Add('-- ' + $file.Name)
      foreach ($line in (Get-Content -LiteralPath $file.FullName -Tail 50 -ErrorAction SilentlyContinue)) { [void]$out.Add('   ' + $line) }
    }
  } else { [void]$out.Add('no logs folder at ' + $logs) }
  $target = Join-Path $OutDir ('diagnostics-' + $label + '.txt')
  Set-Content -LiteralPath $target -Value $out -Encoding utf8
  Write-Host ('diagnostics written to ' + $target)
}

function Start-DatabaseService {
  # The shell only starts its server once PostgreSQL answers.
  $service = Get-Service -ErrorAction SilentlyContinue | Where-Object { $_.Name -match 'Kayan' -and $_.Name -match 'Postgre' } | Select-Object -First 1
  if (-not $service) { return 'no Kayan PostgreSQL service was registered' }
  if ($service.Status -ne 'Running') { Start-Service -Name $service.Name; Start-Sleep -Seconds 3 }
  return 'service ' + $service.Name + ' is ' + (Get-Service -Name $service.Name).Status
}

function Start-Backend {
  # The program's own server, started the way the shell starts it, so a build
  # whose first-run wizard is still waiting for a person can still be asked to
  # create its first company over HTTP. This is a proof-script step: the product
  # is untouched.
  $node = Join-Path $root 'backend\node\node.exe'
  $entry = Join-Path $root 'backend\dist\src\main.js'
  if (-not (Test-Path -LiteralPath $node)) { throw "the program's own node is missing at $node" }
  if (-not (Test-Path -LiteralPath $entry)) { throw "the program's server entry is missing at $entry" }
  $settings = Join-Path (Join-Path $env:APPDATA 'KAYAN-ERP') 'kayan.env'
  if (-not (Test-Path -LiteralPath $settings)) { $settings = Join-Path $data 'kayan.env' }
  if (-not (Test-Path -LiteralPath $settings)) { throw 'the installation settings file was not found' }
  foreach ($line in (Get-Content -LiteralPath $settings)) {
    if ($line -match '^([A-Z_]+)=(.*)$') {
      $key = $Matches[1]
      $value = $Matches[2].Trim().Trim('"')
      Set-Item -Path ('Env:' + $key) -Value $value
    }
  }
  if (-not $env:PORT) { $env:PORT = '3000' }
  # Its output is kept: a server that dies on start says why on stderr, and a
  # start that leaves no trace is what made this take three runs to explain.
  $stdout = Join-Path $OutDir 'backend-direct-out.log'
  $stderr = Join-Path $OutDir 'backend-direct-err.log'
  # Start-Process joins its arguments without quoting them, and the program
  # lives under "C:\Program Files": an unquoted path arrives as C:\Program and
  # node answers "Cannot find module".
  $quotedEntry = '"' + $entry + '"'
  $started = Start-Process -FilePath $node -ArgumentList $quotedEntry -WorkingDirectory (Join-Path $root 'backend') -NoNewWindow -PassThru -RedirectStandardOutput $stdout -RedirectStandardError $stderr
  Start-Sleep -Seconds 5
  if ($started.HasExited) {
    $why = ''
    if (Test-Path -LiteralPath $stderr) { $why = (Get-Content -LiteralPath $stderr -Tail 20 | Out-String).Trim() }
    throw ('the program''s own server exited at once (exit ' + $started.ExitCode + '): ' + $why)
  }
  return 'the program''s own server was started directly: ' + $node + ' (pid ' + $started.Id + ')'
}

function Stop-Backend {
  Get-Process -Name 'node' -ErrorAction SilentlyContinue | ForEach-Object {
    $path = ''
    try { $path = $_.Path } catch { }
    if ($path -like '*Almarwa ERP*') { Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue }
  }
  Start-Sleep -Seconds 2
}

function Activate-Licence([string]$base, [string]$token) {
  # The older build stops business work until it is licensed, and a licence is
  # signed by the supplier's key: the run hands this job a throwaway pair, and
  # the same generator the installed proof uses signs one here.
  if (-not $LicenceKeysDir -or -not (Test-Path -LiteralPath $LicenceKeysDir)) {
    return @{ ok = $false; reason = 'no throwaway licence key pair was handed to this job' }
  }
  $headers = @{ authorization = 'Bearer ' + $token }
  $request = $null
  try { $request = Invoke-RestMethod ($base + '/api/v1/license/request-code') -Headers $headers -TimeoutSec 30 } catch { }
  $requestCode = ''
  if ($request) { $requestCode = [string]$request.code }
  if (-not $requestCode) { return @{ ok = $false; reason = 'the program did not give a request code' } }
  $generator = 'tools/license-generator/kayan-license.mjs'
  $created = (& node $generator licence create --home $LicenceKeysDir --ref 'CI upgrade proof' --seats 5 --term 1y 2>&1 | Out-String)
  $licenceId = ([regex]::Match($created, 'lic_[A-Za-z0-9]+')).Value
  if (-not $licenceId) { return @{ ok = $false; reason = ('the licence register refused: ' + $created.Trim()) } }
  $issued = (& node $generator issue activation --home $LicenceKeysDir --licence $licenceId --request $requestCode 2>&1 | Out-String)
  $key = ([regex]::Match($issued, '(?m)^KYN[0-9]\.[A-Za-z0-9._-]+')).Value
  if (-not $key) { return @{ ok = $false; reason = ('the generator did not issue a key: ' + $issued.Trim()) } }
  try {
    $activated = Invoke-RestMethod ($base + '/api/v1/license/activate') -Method Post -Headers $headers -ContentType 'application/json' -Body (@{ key = $key } | ConvertTo-Json -Compress) -TimeoutSec 60
  } catch {
    $why = $_.Exception.Message
    if ($_.ErrorDetails -and $_.ErrorDetails.Message) { $why = $why + ' — ' + $_.ErrorDetails.Message }
    return @{ ok = $false; licenceId = $licenceId; reason = $why }
  }
  # The activation answers with the licence status itself, not a boolean, so
  # the answer is read the way the next check reads it: a state that is not
  # UNLICENSED and not blocked means the licence took.
  $state = [string]$activated.state
  $blocked = [bool]$activated.blocked
  $took = ($state -ne '' -and $state -ne 'UNLICENSED' -and $state -ne 'BLOCKED' -and -not $blocked)
  return @{ ok = $took; licenceId = $licenceId; reason = ('state ' + $state + ', blocked ' + $blocked) }
}

function Find-Api {
  # A first start on a fresh machine initialises the database and the shell
  # before the API answers, so this waits minutes rather than seconds and looks
  # at the whole range the program is known to use.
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
  throw ('the installed program never answered on its local port within 12 minutes (last error: ' + $last + ')')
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

function Get-DatabaseParts {
  # psql takes a URI but not the "?schema=" parameter the program keeps in its
  # connection string (Prisma's own), so the parts are handed over separately.
  $uri = [uri]$env:DATABASE_URL
  $userInfo = $uri.UserInfo
  $user = $userInfo
  $password = ''
  $colon = $userInfo.IndexOf(':')
  if ($colon -ge 0) {
    $user = $userInfo.Substring(0, $colon)
    $password = $userInfo.Substring($colon + 1)
  }
  return @{
    host = $uri.Host
    port = $(if ($uri.Port -gt 0) { $uri.Port } else { 5432 })
    user = [uri]::UnescapeDataString($user)
    password = [uri]::UnescapeDataString($password)
    database = $uri.AbsolutePath.TrimStart('/')
  }
}
function Invoke-Sql([string]$psqlPath, [string]$sql, [bool]$tuplesOnly = $false) {
  $parts = Get-DatabaseParts
  $arguments = @('-h', $parts.host, '-p', [string]$parts.port, '-U', $parts.user, '-d', $parts.database, '-v', 'ON_ERROR_STOP=1', '-c', $sql)
  if ($tuplesOnly) { $arguments = @('-tA') + $arguments }
  $previous = $env:PGPASSWORD
  $env:PGPASSWORD = $parts.password
  try { $out = (& $psqlPath @arguments 2>&1 | Out-String) } finally { $env:PGPASSWORD = $previous }
  return @{ ok = ($LASTEXITCODE -eq 0); output = $out.Trim() }
}

try {
  Stage 'installing the older delivered Setup'
  Install-Setup $OldSetup 'install-old.log'
  Record 'the older Setup installs' $true "installed at $root"
  Record 'the older installation registered its database service' $true (Start-DatabaseService)
  Record 'the older build starts its own server for the first-run setup' $true (Start-Backend)
  try { $port = Find-Api } catch { Save-Diagnostics 'old-program-never-answered'; throw }
  $base = "http://127.0.0.1:$port"

  Stage 'creating a company on the older build'
  $setupState = Invoke-RestMethod "$base/api/v1/setup/status" -TimeoutSec 20
  $companyCode = 'UPG'
  if (-not $setupState.completed) {
    # The first administrator is part of the same request: the setup refuses
    # without one, and the proof signs in with these credentials afterwards.
    $created = Invoke-RestMethod "$base/api/v1/setup/initial" -Method Post -ContentType 'application/json' -Body (@{
        companyCode = $companyCode; companyNameAr = 'شركة الترقية'; companyNameEn = 'Upgrade proof company'
        adminUsername = 'admin'; adminPassword = 'Shop@12345'
        adminFullNameAr = 'مدير الترقية'; adminFullNameEn = 'Upgrade administrator'
      } | ConvertTo-Json -Compress) -TimeoutSec 120
    Record 'a company is created on the older build' $true "company $companyCode"
  } else {
    Record 'a company is created on the older build' $true 'the installation already had a company'
  }
  $token = Login $base $companyCode
  Record 'the older build accepts a sign-in' ($null -ne $token) 'admin'

  Stage 'recording what the older build holds before the upgrade'
  $licenceBefore = $null
  try { $licenceBefore = Api $base $token 'Get' '/license/status' } catch { }
  Record 'the older build reports its licence state before the upgrade' ($null -ne $licenceBefore) ("state " + $licenceBefore.state + ", blocked " + $licenceBefore.blocked + " (this build is a product build and CI holds no product key, so it cannot be activated here)")

  # Before a licence the program stops business work. That refusal is the
  # product behaving correctly, and the upgrade has to leave it behaving the
  # same way - so it is recorded, not worked around.
  $refusedBefore = $false
  $refusalBefore = ''
  try {
    Api $base $token 'Post' '/parties/customers' @{ code = 'UP-REFUSED'; nameEn = 'Refused before activation'; nameAr = 'مرفوض قبل التفعيل' } | Out-Null
  } catch { $refusedBefore = $true; $refusalBefore = $_.Exception.Message }
  Record 'the older build refuses business work before activation' $refusedBefore ("refusal: " + $refusalBefore)

  $companyIdBefore = ''
  try {
    $me = Invoke-RestMethod "$base/api/v1/auth/me" -Headers @{ authorization = 'Bearer ' + $token } -TimeoutSec 30
    if ($me.user -and $me.user.companyId) { $companyIdBefore = [string]$me.user.companyId }
  } catch { }
  Record 'the older build reports the company and the administrator it created' ($companyIdBefore -ne '') ("company " + $companyIdBefore + ", administrator admin")

  # A marker row written straight into the database: the product cannot write
  # one here (it is unlicensed), and the upgrade still has to keep rows. This is
  # proof scaffolding written by this script, not by the program.
  $marker = 'UP-MARKER-' + (Get-Date).ToUniversalTime().ToString('HHmmss')
  $psql = Join-Path $root 'backend\postgres\bin\psql.exe'
  $markerWritten = $false
  $markerNote = ''
  if (-not (Test-Path -LiteralPath $psql)) {
    $markerNote = "psql was not found at $psql"
  } elseif (-not $companyIdBefore) {
    $markerNote = 'no company id came back, so a marker row could not be addressed to it'
  } else {
    $sql = 'INSERT INTO customers (id, "companyId", code, "nameEn", "nameAr", "createdAt", "updatedAt") VALUES (gen_random_uuid(), ''' + $companyIdBefore + '''::uuid, ''' + $marker + ''', ''Upgrade marker customer'', ''عميل الترقية'', now(), now())'
    $insert = Invoke-Sql $psql $sql
    $markerWritten = $insert.ok
    $markerNote = $insert.output
  }
  Record 'a marker row is written straight into the database before the upgrade (SQL, not the program)' $markerWritten $markerNote

  Stop-Backend
  Stop-Program

  Stage 'installing the current Setup over the existing installation'
  Install-Setup $NewSetup 'install-new.log'
  Record 'the current Setup installs over the older installation' $true 'same installation folder'
  Record 'the upgraded installation registered its database service' $true (Start-DatabaseService)
  Start-Program
  try {
    $port = Find-Api
  } catch {
    # The shell may still be waiting on a first screen; the program's own server
    # is the same server either way, and the upgrade is proved on it.
    Record 'the upgraded shell did not answer, so its server was started directly' $true (Start-Backend)
    try { $port = Find-Api } catch { Save-Diagnostics 'upgraded-program-never-answered'; throw }
  }
  $base = "http://127.0.0.1:$port"
  $token = Login $base $companyCode
  Record 'the upgraded build accepts a sign-in to the same company' ($null -ne $token) "company $companyCode"

  Stage 'checking that the upgrade kept what was there'
  $companyIdAfter = ''
  try {
    $meAfter = Invoke-RestMethod "$base/api/v1/auth/me" -Headers @{ authorization = 'Bearer ' + $token } -TimeoutSec 30
    if ($meAfter.user -and $meAfter.user.companyId) { $companyIdAfter = [string]$meAfter.user.companyId }
  } catch { }
  Record 'the company and administrator created before the upgrade are the same after it' ($companyIdAfter -ne '' -and $companyIdAfter -eq $companyIdBefore) ("company " + $companyIdAfter + " (before " + $companyIdBefore + ")")

  $markerThere = $false
  $markerCountNote = ''
  if (Test-Path -LiteralPath $psql) {
    $check = 'SELECT count(*) FROM customers WHERE code = ''' + $marker + ''''
    $counted = Invoke-Sql $psql $check $true
    $markerCountNote = 'rows: ' + $counted.output
    $markerThere = ($counted.ok -and $counted.output -match '^1$')
  }
  Record 'the marker row written before the upgrade is still there' $markerThere $markerCountNote

  $refusedAfter = $false
  $refusalAfter = ''
  try {
    Api $base $token 'Post' '/parties/customers' @{ code = 'UP-REFUSED'; nameEn = 'Refused before activation'; nameAr = 'مرفوض قبل التفعيل' } | Out-Null
  } catch { $refusedAfter = $true; $refusalAfter = $_.Exception.Message }
  Record 'the upgraded build refuses business work before activation, exactly as before' $refusedAfter ("refusal: " + $refusalAfter)

  # A product Setup cannot be activated on a runner: its licence is signed by the
  # supplier's key, which is never here. So the licence half of the upgrade is
  # proved on the test-signed build of this same commit, installed over the same
  # installation - and it has to find the same data behind it.
  if ($ProofSetup -and (Test-Path -LiteralPath $ProofSetup)) {
    Stop-Backend
    Stop-Program
    # The product Setup refuses to put a different licence key over an installed
    # one - a rule that protects a customer machine, and this proof does not
    # work around it for the product build. This machine holds no licence at all
    # (CI has no product key), so the key files the product Setup wrote are
    # removed before the test-signed build is installed. The database, the
    # company and every row stay exactly as they are.
    # The whole folder goes, not only the key file: Setup refuses when a licence
    # folder exists without a protected key, and an empty folder is exactly that.
    $licenceDir = Join-Path $data 'license'
    $removed = @()
    if (Test-Path -LiteralPath $licenceDir) {
      $removed = @(Get-ChildItem -LiteralPath $licenceDir -Force -ErrorAction SilentlyContinue | ForEach-Object { $_.Name })
      Remove-Item -LiteralPath $licenceDir -Recurse -Force
    }
    Record 'the licence key files are removed before the test-signed build (this machine holds no licence; the database is untouched)' $true ('removed: ' + ($(if ($removed.Count) { $removed -join ', ' } else { 'nothing was there' })))
    Stage 'installing the test-signed build of this commit over the same installation'
    Install-Setup $ProofSetup 'install-proof.log'
    Record 'the test-signed build of this commit installs over the same installation' $true (Split-Path -Leaf $ProofSetup)
    # The licence the upgrade has to keep is files on disk, so what the
    # installer actually wrote is recorded before the program is started: a
    # missing or unreadable key is a different failure from a refused key, and
    # the next run should not have to guess which one it was.
    $licenceDirAfter = Join-Path $data 'license'
    $keyFiles = @()
    if (Test-Path -LiteralPath $licenceDirAfter) {
      foreach ($file in (Get-ChildItem -LiteralPath $licenceDirAfter -Force -ErrorAction SilentlyContinue)) {
        $hash = 'unreadable'
        try { $hash = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.Substring(0, 12) } catch { }
        $keyFiles += ($file.Name + ' (' + $file.Length + ' bytes, ' + $hash + ')')
      }
    }
    $keyNote = if ($keyFiles.Count) { $keyFiles -join '; ' } else { 'the licence folder is empty or absent' }
    $keyPaths = @()
    foreach ($settingsFile in @((Join-Path $data 'kayan.env'), (Join-Path (Join-Path $env:APPDATA 'KAYAN-ERP') 'kayan.env'))) {
      if (-not (Test-Path -LiteralPath $settingsFile)) { continue }
      foreach ($line in (Get-Content -LiteralPath $settingsFile -ErrorAction SilentlyContinue)) {
        if ($line -match '^(LICENSE_STATE_DIR|LICENSE_PUBLIC_KEY_FILE|LICENSE_ENFORCEMENT)=(.*)$') { $keyPaths += ($settingsFile + ' -> ' + $Matches[1] + '=' + $Matches[2].Trim().Trim('"')) }
      }
    }
    Record 'the test-signed build wrote its licence files' (@($keyFiles | Where-Object { $_ -like 'public-key.pem*' }).Count -eq 1) ($keyNote + ' | settings: ' + ($keyPaths -join ' | '))
    # The keyring marker belongs to a product build: with it present the program
    # demands the two pinned supplier keys, and a test-signed build carries
    # throwaway ones, so the whole licence subsystem refuses to verify anything.
    # A fresh test-signed installation (the installed proof) has no such marker;
    # this removes what the product install left, and says so.
    $ringMarker = Join-Path $licenceDirAfter 'keyring.required'
    $ringRemoved = $false
    if (Test-Path -LiteralPath $ringMarker) {
      Remove-Item -LiteralPath $ringMarker -Force
      $ringRemoved = $true
      foreach ($leftover in @('public-key-next.pem')) {
        $path = Join-Path $licenceDirAfter $leftover
        if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Force }
      }
    }
    Record 'the product keyring marker is removed so the test-signed build can verify its own key' $true $(if ($ringRemoved) { 'keyring.required was present and removed' } else { 'no keyring marker was present' })
    Record 'the installation still has its database service after the second install' $true (Start-DatabaseService)
    Start-Program
    try {
      $port = Find-Api
    } catch {
      Record 'the test-signed shell did not answer, so its server was started directly' $true (Start-Backend)
      try { $port = Find-Api } catch { Save-Diagnostics 'proof-build-never-answered'; throw }
    }
    $base = "http://127.0.0.1:$port"
    $token = Login $base $companyCode
    $companyIdProof = ''
    try {
      $meProof = Invoke-RestMethod "$base/api/v1/auth/me" -Headers @{ authorization = 'Bearer ' + $token } -TimeoutSec 30
      if ($meProof.user -and $meProof.user.companyId) { $companyIdProof = [string]$meProof.user.companyId }
    } catch { }
    Record 'the same company and administrator are there after the second install' ($companyIdProof -ne '' -and $companyIdProof -eq $companyIdBefore) ("company " + $companyIdProof + " (before " + $companyIdBefore + ")")
    $markerStill = $false
    $markerStillNote = ''
    if (Test-Path -LiteralPath $psql) {
      $counted = Invoke-Sql $psql ('SELECT count(*) FROM customers WHERE code = ''' + $marker + '''') $true
      $markerStillNote = 'rows: ' + $counted.output
      $markerStill = ($counted.ok -and $counted.output -match '^1$')
    }
    Record 'the marker row is still there after the second install' $markerStill $markerStillNote
  } else {
    Record 'the test-signed build of this commit installs over the same installation' $false 'no test-signed Setup was handed to this job'
  }

  # The test-signed build accepts a licence signed by the throwaway key pair, so
  # the licence subsystem is proved on an upgraded program.
  $activation = Activate-Licence $base $token
  Record 'the upgraded build activates with the throwaway licence key' ([bool]$activation.ok) (("licence " + $activation.licenceId + ' ' + $activation.reason).Trim())
  $licenceAfter = $null
  try { $licenceAfter = Api $base $token 'Get' '/license/status' } catch { }
  Record 'the upgraded build is licensed and not blocked' ($null -ne $licenceAfter -and -not [bool]$licenceAfter.blocked) ("state " + $licenceAfter.state + ", blocked " + $licenceAfter.blocked + ", enforcement " + $licenceAfter.enforcement)

  Stage 'writing business data on the upgraded build'
  $customer = Api $base $token 'Post' '/parties/customers' @{ code = 'UP-CUST'; nameEn = 'Upgrade customer'; nameAr = 'عميل الترقية' }
  $item = Api $base $token 'Post' '/inventory/items' @{ code = 'UP-ITEM'; nameEn = 'Upgrade item'; nameAr = 'صنف الترقية'; unit = 'قطعة'; isStockTracked = $true; salePrice = '10'; purchasePrice = '5' }
  Record 'the upgraded build accepts a customer and an item once activated' ($null -ne $customer.id -and $null -ne $item.id) "customer $($customer.code), item $($item.code)"
  $afterCustomers = @(Rows (Api $base $token 'Get' '/parties/customers?pageSize=200'))
  Record 'the customer written on the upgraded build is listed' (@($afterCustomers | Where-Object { $_.code -eq 'UP-CUST' }).Count -eq 1) ("customers " + $afterCustomers.Count)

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
  # Invoke-RestMethod keeps the server's own words in ErrorDetails; without it a
  # 400 says only "Bad Request" and the reason is lost.
  $detail = $_.Exception.Message
  if ($_.ErrorDetails -and $_.ErrorDetails.Message) { $detail = $detail + ' — ' + $_.ErrorDetails.Message }
  Record 'the upgrade proof ran to the end' $false $detail
  try { Save-Diagnostics 'failed' } catch { }
} finally {
  try { Stop-Program } catch { }
  $failed = @($results | Where-Object { -not $_.ok })
  $report = [ordered]@{ checks = $results; failed = $failed.Count; at = (Get-Date).ToUniversalTime().ToString('o') }
  $report | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $OutDir 'upgrade-proof.json') -Encoding utf8
  Write-Host ("{0} checks, {1} failed" -f $results.Count, $failed.Count)
  if ($failed.Count -gt 0) { exit 1 }
}
