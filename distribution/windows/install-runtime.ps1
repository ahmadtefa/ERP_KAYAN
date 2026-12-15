<#
    KAYAN ERP - Windows runtime setup.

    Runs from the installer, elevated, and does four things:

      1. writes the protected machine settings (kayan.env) with a random
         database password and random JWT secrets,
      2. initializes the bundled PostgreSQL 17 cluster (once, and never over
         an existing one),
      3. registers and starts the KayanERPPostgreSQL Windows service,
      4. creates the erp_app role and the erp_kayan database, and
      5. prepares that database for the program - a backup first, then the
         same migrations the program would run on its own.

    It never deletes, resets or overwrites an existing database.

    The customer's answer on Setup's company page arrives as -CompanyMode and
    decides which of two very different things this is allowed to do:

      New       an empty database and the first-run screen. If this computer
                already holds company data, the previous database is backed
                up and verified and a database of its own is created beside
                it - never emptied, renamed or reused - and the settings are
                pointed at the new one only after it is migrated and proved
                empty. A "new company" is never a quiet wipe of an old one.
      Existing  this computer's database is kept, checked to be a KAYAN
                database owned by this installation, backed up, and upgraded
                in place. If no database is here, setup stops and says so
                instead of creating an empty one over the customer's data.

    Two Windows details decide how this works, and both of them used to make
    the setup fail on a fresh machine:

    a) PostgreSQL refuses to run with administrative permissions. Its own
       check (src/backend/main/main.c) aborts with "Execution of PostgreSQL
       by a user with administrative permissions is not permitted." before
       the server does anything at all, and that includes the bootstrap
       backend that initdb starts. The installer runs elevated, so initdb
       is started here with a token whose Administrators and Power Users
       groups are marked deny-only - exactly what a normal, non-elevated
       administrator session looks like. The server itself runs as the
       restricted LocalService account, which is not an administrator.

    b) The cluster has to be created inside its final data directory. The
       files PostgreSQL creates inherit the permissions of the directory
       they are created in, and the service account needs to be able to
       write every one of them. A cluster that is built somewhere else and
       moved afterwards keeps the permissions of the place it came from, and
       the server then cannot write its own WAL files.

    Every step records what it is doing in %ProgramData%\KAYAN-ERP\logs\
    installer.log, and the failing step is named in the error the customer
    sees. Connection strings and passwords are redacted everywhere.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory=$true)][string]$UserSettingsPath,
  [string]$ProgramDataRoot = (Join-Path $env:ProgramData 'KAYAN-ERP'),
  # 'Auto' keeps the behaviour of callers that predate the company page: a
  # database on disk is treated as an existing company, nothing on disk as a
  # new one. Setup always passes the answer the customer gave.
  [ValidateSet('New','Existing','Auto')][string]$CompanyMode = 'Auto',
  # Setup passes this on when it was started with /PROOFRUN=1, the switch that
  # already lets a non-product build install at all. It exists for the installed
  # proof on a throwaway CI machine, whose test-signed build cannot use the
  # supplier key. It never turns the refusal off for any other build kind.
  [switch]$ProofRun
)
$ErrorActionPreference = 'Stop'

# Windows PowerShell launched from Inno Setup can lack the module that exports
# Get-FileHash. Compute exactly the same SHA-256 with the built-in .NET crypto
# API, without relying on command auto-loading or printing the file contents.
function Get-KayanFileSha256([string]$Path) {
  $algorithm = [System.Security.Cryptography.SHA256]::Create()
  try {
    $stream = [System.IO.File]::OpenRead($Path)
    try {
      return [System.BitConverter]::ToString($algorithm.ComputeHash($stream)).Replace('-', '')
    } finally {
      $stream.Dispose()
    }
  } finally {
    $algorithm.Dispose()
  }
}

# Refuse unsafe packages before touching services or licence state. When a
# pre-existing protected diagnostic directory is available, record only the
# failed preflight stage; stale success from a prior run must not hide failure.
$preflightStage = 'manifest-validation'
try {
  $manifestPath = Join-Path $PSScriptRoot 'runtime-manifest.json'
  if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) { throw 'Runtime manifest is missing.' }
  $runtimeManifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
  $preflightStage = 'product-build-kind'
  if ($runtimeManifest.licenseBuildKind -ne 'product') {
    # A test-signed build carries throwaway keys and exists only for the installed
    # proof on a machine that is thrown away. Setup refuses to install such a build
    # without /PROOFRUN=1, and passes that answer on as -ProofRun; anything else,
    # including an evaluation build, is still refused here.
    if (-not ($ProofRun -and $runtimeManifest.licenseBuildKind -eq 'test-signed')) {
      throw 'Runtime is not a product build.'
    }
  }
  $incomingKey = Join-Path $PSScriptRoot 'public-key.pem'
  $installedLicenceDir = Join-Path $ProgramDataRoot 'license'
  $installedKey = Join-Path $installedLicenceDir 'public-key.pem'
  $installedMarker = Join-Path $installedLicenceDir 'enforcement.required'
  $installedState = Join-Path $installedLicenceDir 'license-state.json'
  $preflightStage = 'incoming-public-key'
  if (-not (Test-Path -LiteralPath $incomingKey -PathType Leaf)) { throw 'Product public key is missing.' }
  $preflightStage = 'installed-key-presence'
  if (Test-Path -LiteralPath $installedKey -PathType Leaf) {
    $preflightStage = 'incoming-key-hash'
    $incomingKeyHash = Get-KayanFileSha256 $incomingKey
    $preflightStage = 'installed-key-hash'
    $installedKeyHash = Get-KayanFileSha256 $installedKey
    $preflightStage = 'public-key-comparison'
    if (-not $incomingKeyHash -or -not $installedKeyHash -or $incomingKeyHash -ne $installedKeyHash) {
      throw 'The existing licence key differs; refusing setup until a tested transition is approved.'
    }
  } else {
    $preflightStage = 'existing-key-absent'
    if ((Test-Path -LiteralPath $installedLicenceDir) -or (Test-Path -LiteralPath $installedMarker) -or (Test-Path -LiteralPath $installedState)) {
      throw 'Existing licence state has no protected public key; refusing setup.'
    }
  }
} catch {
  # Log only the exception class, never messages, file contents or secrets.
  $failureType = $_.Exception.GetType().Name -replace '[^a-zA-Z0-9_]', ''
  try {
    $diagnostics = Join-Path $ProgramDataRoot 'logs'
    # A fresh machine has no log directory yet; without it the failure would reach
    # the customer as "Failing step: not recorded".
    if (-not (Test-Path -LiteralPath $diagnostics -PathType Container)) {
      New-Item -ItemType Directory -Force -Path $diagnostics | Out-Null
    }
    if (Test-Path -LiteralPath $diagnostics -PathType Container) {
      [IO.File]::WriteAllText((Join-Path $diagnostics 'installer-result.txt'), "Failing step: product preflight $preflightStage ($failureType)", (New-Object Text.UTF8Encoding($false)))
    }
  } catch { }
  $advice = if ($preflightStage -eq 'public-key-comparison') { 'The licence key inside this Setup is not the key of the installed program, so Setup stopped before changing the licence or the company data (program files may already be copied; running Setup again is safe). Use the Setup file that came with your licence, or contact the vendor.' } elseif ($preflightStage -eq 'existing-key-absent') { 'Licence data exists on this computer but its protected key is missing, so Setup stopped before changing the licence or the company data (program files may already be copied; running Setup again is safe). Run Repair KAYAN ERP, or contact the vendor.' } else { 'Setup stopped before changing the licence or the company data. Run Setup again, and send logs\installer-result.txt to the vendor if it repeats.' }
  throw "Product runtime preflight failed at $preflightStage; no licence state was changed. $advice"
}
$bootstrapLog = Join-Path (Join-Path $env:ProgramData 'KAYAN-ERP') 'logs\installer.log'
$resultLog = Join-Path (Join-Path $env:ProgramData 'KAYAN-ERP') 'logs\installer-result.txt'
$script:stage = 'starting'
$script:unprivilegedReady = $false

function Protect-Secret([string]$Text) {
  # Nothing that reaches a log file may contain a password or a connection
  # string. The log is protected, but it is still a file on the machine.
  if ([string]::IsNullOrEmpty($Text)) { return '' }
  $protected = [regex]::Replace($Text, '(?i)postgres(?:ql)?://[^\s"'']+', '[DATABASE URL REDACTED]')
  $protected = [regex]::Replace($protected, '(?i)(password\s*[=:]\s*)[^\s;]+', '$1[REDACTED]')
  $protected = [regex]::Replace($protected, "(?i)(password\s+')[^']+(')", '$1[REDACTED]$2')
  return $protected
}

function Write-Result([string]$Message) {
  # The one line the installer shows the customer when something goes wrong.
  # It is written without a byte order mark, so the installer can read it as
  # it is, and it always stays on a single short line.
  try {
    $single = (Protect-Secret $Message) -replace '[\r\n]+', ' '
    if ($single.Length -gt 400) { $single = $single.Substring(0, 400) }
    [IO.File]::WriteAllText($resultLog, $single, (New-Object Text.UTF8Encoding($false)))
  } catch { }
}

function Write-RuntimeMarker([string]$Message) {
  # A lighthouse for support and CI: whatever happens, the last marker in the
  # protected log says how far the runtime setup got.
  try {
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $bootstrapLog) | Out-Null
    Add-Content -LiteralPath $bootstrapLog -Value ("{0:u} {1}" -f (Get-Date),(Protect-Secret $Message)) -Encoding UTF8
  } catch { }
}

function Set-Stage([string]$Name) {
  # The stage is what the customer is told when something goes wrong, so it
  # has to say which part of the setup actually failed.
  $script:stage = $Name
  Write-RuntimeMarker ("KAYAN-RUNTIME-STAGE " + $Name)
  Write-Result ("Last completed step: " + $Name)
}

Write-RuntimeMarker 'KAYAN-RUNTIME-START'
if ($ProofRun) { Write-RuntimeMarker ('KAYAN-RUNTIME-PROOFRUN ' + $runtimeManifest.licenseBuildKind) }
Write-Result 'Last completed step: starting'
trap {
  try {
    $message = $_.Exception.Message
    Write-RuntimeMarker ("KAYAN-RUNTIME-FAILED stage=" + $script:stage + " " + $message)
    # The line the installer shows the customer: the step that failed and
    # what PostgreSQL said about it.
    Write-Result ("Failing step: " + $script:stage + ": " + $message)
  } catch { }
  Write-Output ("KAYAN runtime setup failed during the '" + $script:stage + "' step. Nothing was deleted; see the protected installer log for a redacted diagnostic.")
  exit 1
}
$serviceName = 'KayanERPPostgreSQL'
# The service account is deliberately a restricted built-in account: the
# PostgreSQL server refuses to run with administrative permissions, and this
# account has none.
$serviceAccount = 'NT AUTHORITY\LocalService'
$pgRoot = Join-Path $PSScriptRoot 'backend\postgres'
$pgBin = Join-Path $pgRoot 'bin'
$pgData = Join-Path $ProgramDataRoot 'PostgreSQL\data'
$pgDataParent = Split-Path -Parent $pgData
$pgLog = Join-Path $ProgramDataRoot 'logs\postgresql.log'
$logDirectory = Split-Path -Parent $pgLog
$bootstrapMarker = Join-Path $ProgramDataRoot 'installer-bootstrap-v1'

# Refuse to claim a foreign PostgreSQL process on the fixed local port.
$probe = [Net.Sockets.TcpClient]::new()
try {
  $connect = $probe.BeginConnect('127.0.0.1',5432,$null,$null)
  if ($connect.AsyncWaitHandle.WaitOne(500)) {
    $connected = $false
    try { $probe.EndConnect($connect); $connected = $true } catch [System.Net.Sockets.SocketException] { }
    if ($connected) {
      $occupant = Get-Service -Name $serviceName -ErrorAction SilentlyContinue
      if (-not $occupant -or $occupant.Status -eq 'Stopped') {
        throw 'Port 5432 is already in use by another service. Stop that service or choose an isolated machine before installing bundled KAYAN PostgreSQL; nothing was changed.'
      }
    }
  }
} finally { $probe.Dispose() }

Set-Stage 'installing the Microsoft Visual C++ runtime'
$vcRuntime = Join-Path $PSScriptRoot 'prerequisites\vc_redist.x64.exe'
if (Test-Path $vcRuntime) {
  $vc = Start-Process -FilePath $vcRuntime -ArgumentList '/install','/quiet','/norestart' -Wait -PassThru -WindowStyle Hidden
  if ($vc.ExitCode -notin @(0,1638,3010)) { throw "Microsoft Visual C++ runtime installation failed ($($vc.ExitCode))." }
}

Set-Stage 'checking the bundled PostgreSQL runtime'
foreach ($required in @('initdb.exe','pg_ctl.exe','pg_isready.exe','psql.exe')) {
  if (-not (Test-Path (Join-Path $pgBin $required))) {
    throw "The bundled PostgreSQL runtime is incomplete: $required is missing."
  }
}
if (-not (Test-Path (Join-Path $PSScriptRoot 'backend\node\node.exe'))) { throw 'Bundled Node runtime is missing.' }

Set-Stage 'preparing the PostgreSQL bootstrap helper'
try {
  $helperPath = Join-Path $PSScriptRoot 'UnelevatedProcess.cs'
  if (-not (Test-Path -LiteralPath $helperPath)) { throw "The PostgreSQL bootstrap helper is missing: $helperPath" }
  if (-not ('Kayan.UnelevatedProcess' -as [type])) { Add-Type -Path $helperPath }
  $script:unprivilegedReady = $true
} catch {
  # Not fatal by itself: PostgreSQL's own initdb narrows its token when it
  # can. If it cannot, the failure below says so in plain words.
  Write-RuntimeMarker ("KAYAN-RUNTIME-HELPER-UNAVAILABLE " + (Protect-Secret $_.Exception.Message))
}

function Test-CurrentTokenIsAdministrator {
  # PostgreSQL rejects either of these groups when enabled in its process
  # token. The restricted bootstrap helper disables both.
  try {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($identity)
    return ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) -or
      $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::PowerUser))
  } catch { return $false }
}

function Invoke-Pg([string]$Exe, [string[]]$Arguments) {
  # Preserve PostgreSQL's actual diagnostic output in the protected installer
  # log. First-run failures otherwise look identical to users and CI even when
  # the underlying causes differ.
  # Windows PowerShell 5.1 turns native stderr lines into error records when
  # they are redirected; with ErrorActionPreference=Stop that would abort a
  # perfectly healthy command that only wrote a note to stderr.
  $previousEap = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $commandOutput = @(& $Exe @Arguments 2>&1)
    $exitCode = $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $previousEap
  }
  if ($exitCode -ne 0) {
    $details = ($commandOutput | Out-String).Trim()
    if ($details.Length -gt 4000) { $details = $details.Substring(0,4000) }
    throw "PostgreSQL command failed ($exitCode): $([IO.Path]::GetFileName($Exe)). Output: $details"
  }
  if ($commandOutput.Count -gt 0) { $commandOutput | ForEach-Object { Write-Output $_ } }
}

function Get-DatabaseScalar([string]$Database, [string]$User, [string]$Sql) {
  # One value out of the bundled psql, through the same error handling the
  # rest of this script uses. -tA prints the value and nothing else, and
  # ON_ERROR_STOP turns a bad query into a non-zero exit instead of an empty
  # line that would read like a legitimate answer.
  $psql = Join-Path $pgBin 'psql.exe'
  $lines = Invoke-Pg -Exe $psql -Arguments @('-h','127.0.0.1','-p','5432','-U',$User,'-d',$Database,'-tA','-v','ON_ERROR_STOP=1','-c',$Sql)
  $value = @($lines | Where-Object { $null -ne $_ -and ("$_").Trim() -ne '' } | Select-Object -Last 1)
  if ($value.Count -eq 0) { return '' }
  return ("$($value[0])").Trim()
}

function Invoke-DatabasePrepare([hashtable]$Settings, [int]$CompanyCount) {
  # The program already prepares its database on every launch: the migrations
  # and the KAYAN-DB-STATE line below come from that same script. Running it
  # here means Setup can tell the customer whether the upgrade worked, and it
  # happens only after the previous schema is safely in a verified backup.
  $prepare = Join-Path $PSScriptRoot 'backend\scripts\prepare-database.mjs'
  if (-not (Test-Path -LiteralPath $prepare)) {
    Write-RuntimeMarker 'KAYAN-DB-PREPARE-UNAVAILABLE (script missing from the package)'
    throw 'The database step is missing from this Setup package, so the backup and the upgrade of the company data cannot run. Nothing was changed. Download the Setup again, or contact the vendor.'
  }
  if (-not $Settings['ADMIN_DATABASE_URL']) {
    Write-RuntimeMarker 'KAYAN-DB-PREPARE-UNAVAILABLE (no administrator connection in settings)'
    throw 'The settings of this computer have no database administrator connection, so the backup and the upgrade of the company data cannot run. Nothing was changed. Run Repair KAYAN ERP, or contact the vendor.'
  }
  # Which database this is, from the connection string itself. It used to be
  # the literal 'erp_kayan' here, which was wrong the moment a new company got
  # a database of its own: the backup would have been taken from the previous
  # company, and the upgrade would have been announced for the wrong one.
  $targetDatabase = Get-DatabaseNameFromUrl $Settings['DATABASE_URL']
  if (-not $targetDatabase) {
    throw 'The settings do not name a database, so the database step cannot run. Nothing was changed.'
  }
  if ($CompanyCount -gt 0) {
    Set-Stage 'backing up the company database before the upgrade'
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $backupDir = Join-Path $ProgramDataRoot ('backups\before-upgrade-' + $stamp)
    New-Item -ItemType Directory -Force -Path $backupDir | Out-Null
    Set-PrivateAcl $backupDir @('BUILTIN\Administrators')
    $dumpFile = Join-Path $backupDir 'before-upgrade.dump'
    # pg_dump is not given a prompt; the password comes from the same
    # connection string the program uses.
    $dumpPassword = ''
    if ($Settings['DATABASE_URL'] -match '^postgresql://[^:]+:([^@]+)@') { $dumpPassword = $matches[1] }
    if (-not $dumpPassword) { throw 'The settings do not carry a database password, so no backup could be taken before the upgrade. Nothing was changed.' }
    $env:PGPASSWORD = $dumpPassword
    try {
      Invoke-Pg -Exe (Join-Path $pgBin 'pg_dump.exe') -Arguments @('-h','127.0.0.1','-p','5432','-U','erp_app','-d',$targetDatabase,'-Fc','--no-password','-f',$dumpFile) | Out-Null
      if (-not (Test-Path -LiteralPath $dumpFile)) {
        throw 'The backup taken before the upgrade was not written, so the upgrade stopped before changing the database.'
      }
      $file = Get-Item -LiteralPath $dumpFile
      if ($file.Length -le 0) {
        throw 'The backup taken before the upgrade is empty, so the upgrade stopped before changing the database.'
      }
      $toc = @(Invoke-Pg -Exe (Join-Path $pgBin 'pg_restore.exe') -Arguments @('--list',$dumpFile) | Where-Object { "$_" -match '^\d+;' })
    } finally {
      Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
    }
    if ($toc.Count -eq 0) {
      throw 'The backup taken before the upgrade cannot be read back, so the upgrade stopped before changing the database.'
    }
    Write-RuntimeMarker ("KAYAN-UPGRADE-BACKUP-OK " + $dumpFile + " database=" + $targetDatabase + " (" + $file.Length + " bytes, " + $toc.Count + " objects)")
  }

  Set-Stage 'applying the database upgrade'
  $node = Join-Path $PSScriptRoot 'backend\node\node.exe'
  if (-not (Test-Path -LiteralPath $node)) { throw 'The bundled Node runtime is missing, so the database upgrade could not run.' }
  $env:DATABASE_URL = $Settings['DATABASE_URL']
  $env:ADMIN_DATABASE_URL = $Settings['ADMIN_DATABASE_URL']
  try {
    $output = Invoke-Pg -Exe $node -Arguments @($prepare)
  } finally {
    Remove-Item Env:DATABASE_URL,Env:ADMIN_DATABASE_URL -ErrorAction SilentlyContinue
  }
  $state = ''
  foreach ($line in @($output)) {
    if ("$line" -match 'KAYAN-DB-STATE=(\w+)') { $state = $matches[1] }
  }
  if (-not $state) { $state = 'unknown' }
  Write-RuntimeMarker ("KAYAN-UPGRADE-MIGRATIONS-OK database=" + $targetDatabase + " state=" + $state)
  return $state
}

function Get-DatabaseNameFromUrl([string]$Url) {
  # postgresql://user:password@host:port/database?schema=public -> database
  if (-not $Url) { return '' }
  $match = [regex]::Match($Url, '^postgresql://[^/]+/([^?]+)')
  if (-not $match.Success) { return '' }
  return [Uri]::UnescapeDataString($match.Groups[1].Value)
}

function New-CompanyDatabase([hashtable]$Settings, [string]$FromDatabase, [string]$DbPassword) {
  # A new company means a database of its own, never the previous company's
  # database emptied. The previous database is backed up and verified, then
  # left exactly as it is, and the new one is created beside it - the same
  # arrangement, so the customer can always get the old company back.
  $stamp = Get-Date -Format 'yyyyMMddHHmmss'
  $newDatabase = 'erp_kayan_' + $stamp
  $backupDir = Join-Path $ProgramDataRoot ('backups\before-new-company-' + $stamp)
  New-Item -ItemType Directory -Force -Path $backupDir | Out-Null
  Set-PrivateAcl $backupDir @('BUILTIN\Administrators', $serviceAccount)
  $backupFile = Join-Path $backupDir 'before-new-company.dump'

  if ($FromDatabase) {
    Set-Stage 'backing up the company database before starting a new company'
    $dumpPassword = ''
    if ($Settings['DATABASE_URL'] -match '^postgresql://[^:]+:([^@]+)@') { $dumpPassword = $matches[1] }
    if (-not $dumpPassword) {
      throw 'The settings do not carry a database password, so the previous company could not be backed up. Nothing was changed.'
    }
    $env:PGPASSWORD = $dumpPassword
    try {
      Invoke-Pg -Exe (Join-Path $pgBin 'pg_dump.exe') -Arguments @('-h','127.0.0.1','-p','5432','-U','erp_app','-d',$FromDatabase,'-Fc','--no-password','-f',$backupFile) | Out-Null
      if (-not (Test-Path -LiteralPath $backupFile)) {
        throw 'The backup of the previous company was not written, so no new database was created. Nothing was changed.'
      }
      $backupInfo = Get-Item -LiteralPath $backupFile
      if ($backupInfo.Length -le 0) {
        throw 'The backup of the previous company is empty, so no new database was created. Nothing was changed.'
      }
      $toc = @(Invoke-Pg -Exe (Join-Path $pgBin 'pg_restore.exe') -Arguments @('--list',$backupFile) | Where-Object { "$_" -match '^\d+;' })
    } finally {
      Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
    }
    if ($toc.Count -eq 0) {
      throw 'The backup of the previous company cannot be read back, so no new database was created. Nothing was changed.'
    }
    Write-RuntimeMarker ("KAYAN-COMPANY-NEW-BACKUP-OK " + $backupFile + " database=" + $FromDatabase + " (" + $backupInfo.Length + " bytes, " + $toc.Count + " objects)")
  }

  Set-Stage 'creating the new company database'
  $env:PGPASSWORD = $DbPassword
  try {
    # The name is generated here, never taken from the customer's typing, so it
    # is safe to use as an identifier between double quotes.
    Invoke-PsqlInput (Join-Path $pgBin 'psql.exe') @('-h','127.0.0.1','-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1') ('CREATE DATABASE "' + $newDatabase + '" OWNER erp_app')
  } finally {
    Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
  }
  Write-RuntimeMarker ('KAYAN-COMPANY-NEW-DATABASE-CREATED ' + $newDatabase)
  return $newDatabase
}

function Invoke-PgBootstrap([string]$Exe, [string[]]$Arguments, [string]$WorkingDirectory) {
  # initdb starts postgres in bootstrap mode, and PostgreSQL rejects a process
  # whose token has enabled Administrators/Power Users membership. Its own
  # restricted-token re-exec can be blocked by endpoint security policy. Start
  # it with PostgreSQL-compatible restricted credentials ourselves and set
  # PG_RESTRICT_EXEC so initdb does not need a second re-exec.
  $outputFile = Join-Path $logDirectory ('initdb-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + [guid]::NewGuid().ToString('N').Substring(0,8) + '.log')
  $isPrivileged = Test-CurrentTokenIsAdministrator
  if ($isPrivileged -and -not $script:unprivilegedReady) {
    throw 'The PostgreSQL restricted-token helper could not be prepared. Refusing to start initdb with administrative permissions.'
  }
  if (-not $isPrivileged) {
    Write-RuntimeMarker 'KAYAN-RUNTIME-BOOTSTRAP-DIRECT-NONADMIN'
    Invoke-Pg -Exe $Exe -Arguments $Arguments
    return
  }

  # The helper starts the program itself, so quote the paths with spaces.
  $quoted = @($Arguments | ForEach-Object { if ($_ -match '[\s"]') { '"' + ($_ -replace '"','\"') + '"' } else { $_ } })
  $oldRestrictExec = $env:PG_RESTRICT_EXEC
  try {
    # PostgreSQL initdb otherwise repeats the same CreateProcessAsUser step
    # internally, the Windows security-policy failure this helper avoids.
    $env:PG_RESTRICT_EXEC = '1'
    Write-RuntimeMarker 'KAYAN-RUNTIME-BOOTSTRAP-RESTRICTED'
    $exitCode = [Kayan.UnelevatedProcess]::Run($Exe, ($quoted -join ' '), $WorkingDirectory, $outputFile, 900000)
  } catch {
    $reason = Protect-Secret $_.Exception.Message
    Write-RuntimeMarker ("KAYAN-RUNTIME-BOOTSTRAP-HELPER-FAILED " + $reason)
    throw "PostgreSQL restricted-token bootstrap could not start: $reason"
  } finally {
    if ($null -eq $oldRestrictExec) { Remove-Item Env:PG_RESTRICT_EXEC -ErrorAction SilentlyContinue }
    else { $env:PG_RESTRICT_EXEC = $oldRestrictExec }
  }

  $output = ''
  if (Test-Path -LiteralPath $outputFile) { $output = Get-Content -LiteralPath $outputFile -Raw -ErrorAction SilentlyContinue }
  if ($output) { Write-Output (Protect-Secret $output) }
  if ($exitCode -ne 0) {
    $details = ($output | Out-String).Trim()
    if ($details.Length -gt 4000) { $details = $details.Substring(0,4000) }
    throw "PostgreSQL initialization failed ($exitCode). Output: $(Protect-Secret $details)"
  }
}

function Invoke-PsqlInput([string]$Exe, [string[]]$Arguments, [string]$Sql) {
  $start = New-Object System.Diagnostics.ProcessStartInfo
  $start.FileName = $Exe
  $start.Arguments = $Arguments -join ' '
  $start.UseShellExecute = $false
  $start.CreateNoWindow = $true
  $start.RedirectStandardInput = $true
  $start.RedirectStandardOutput = $true
  $start.RedirectStandardError = $true
  if ($env:PGPASSWORD) { $start.EnvironmentVariables['PGPASSWORD'] = $env:PGPASSWORD }
  $process = New-Object System.Diagnostics.Process
  $process.StartInfo = $start
  if (-not $process.Start()) { throw 'Could not launch PostgreSQL initialization client.' }
  $process.StandardInput.WriteLine($Sql)
  $process.StandardInput.Close()
  $stdout = $process.StandardOutput.ReadToEnd()
  $stderr = $process.StandardError.ReadToEnd()
  $process.WaitForExit()
  if ($process.ExitCode -ne 0) {
    $details = (($stdout + "`n" + $stderr) | Out-String).Trim()
    if ($details.Length -gt 4000) { $details = $details.Substring(0,4000) }
    throw "PostgreSQL initialization SQL failed ($($process.ExitCode)). Output: $(Protect-Secret $details)"
  }
}
function Test-ExistingPath([string]$Path) {
  if ([string]::IsNullOrWhiteSpace($Path)) { return $false }
  if (Test-Path -LiteralPath $Path) { return $true }
  $parent = Split-Path -Parent $Path
  $leaf = Split-Path -Leaf $Path
  if (-not $parent -or -not $leaf) { return $false }
  if (-not (Test-Path -LiteralPath $parent)) { return $false }
  $found = @(Get-ChildItem -LiteralPath $parent -Filter $leaf -Force -ErrorAction SilentlyContinue)
  return ($found.Count -gt 0)
}

function Recover-RawAcl([string]$Path) {
  if (-not (Test-ExistingPath $Path)) { return }
  if ($script:unprivilegedReady) {
    try { [Kayan.UnelevatedProcess]::RecoverFileAccess($Path) } catch { }
  }
  $previousEap = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    & takeown.exe /F $Path *> $null
    if ($LASTEXITCODE -ne 0) { & takeown.exe /F $Path /A *> $null }
    & icacls.exe $Path /reset *> $null
    & attrib.exe -R -S -H $Path *> $null
  } finally {
    $ErrorActionPreference = $previousEap
  }
}

function Set-PrivateAcl([string]$Path, [string[]]$Principals) {
  # Strict least-privilege: SYSTEM, Administrators, and explicitly authorized
  # user(s). NEVER grant BUILTIN\Users or Everyone access to database passwords
  # or signing secrets. One /grant:r per principal on purpose: icacls rejects
  # multi-token grants on some builds and can leave the object with inheritance
  # removed but no grants at all - invisible even to its creator.
  if (-not (Test-ExistingPath $Path)) { throw "Cannot secure missing path: $Path" }
  if (-not (Test-Path -LiteralPath $Path)) { Recover-RawAcl $Path }
  # Container ACEs carry (OI)(CI); file ACEs must not - icacls refuses the
  # whole grant otherwise and the object ends up with an empty DACL.
  $inherit = if (Test-Path -LiteralPath $Path -PathType Container) { '(OI)(CI)F' } else { 'F' }
  # The caller's own SID always works even when a UAC-filtered token makes
  # BUILTIN\Administrators a deny-only group.
  $mine = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  $grants = @('SYSTEM', 'BUILTIN\Administrators', $mine) + @($Principals | Where-Object { $_ })
  $grants = @($grants | Select-Object -Unique)
  $aclArgs = @($Path, '/inheritance:r')
  foreach ($who in $grants) {
    $spec = if ($who -match '^S-1-') { "*$who`:$inherit" } else { "$who`:$inherit" }
    $aclArgs += '/grant:r'
    $aclArgs += $spec
  }
  & icacls.exe @aclArgs | Out-Null
  if ($LASTEXITCODE -ne 0) {
    Recover-RawAcl $Path
    # Non-English Windows fallback using well-known SIDs:
    # S-1-5-18 = SYSTEM, S-1-5-32-544 = Administrators
    $sidArgs = @($Path, '/inheritance:r')
    foreach ($who in $grants) {
      $sid = if ($who -match '^S-1-') { $who } else {
        try { (New-Object Security.Principal.NTAccount($who)).Translate([Security.Principal.SecurityIdentifier]).Value } catch { $null }
      }
      if ($sid) { $sidArgs += '/grant:r'; $sidArgs += "*$sid`:$inherit" }
    }
    & icacls.exe @sidArgs | Out-Null
    if ($LASTEXITCODE -ne 0) {
      # Never leave an object with inheritance stripped and no grants.
      & icacls.exe $Path /inheritance:e | Out-Null
      throw "Could not secure $Path with icacls."
    }
  }
}

function Repair-ProtectedFileAccess([string]$Path, [string[]]$Principals) {
  if (-not (Test-ExistingPath $Path)) { return $false }
  $needsRecovery = $false
  try {
    [void][IO.File]::ReadAllBytes($Path)
  } catch {
    $needsRecovery = $true
  }
  if (-not $needsRecovery) {
    try {
      $aclText = (@(& icacls.exe $Path 2>$null) -join ' ')
      if ($aclText -notmatch ':\((?:[^)]*F|[^)]*M|[^)]*W)') { $needsRecovery = $true }
    } catch { $needsRecovery = $true }
  }
  if ($needsRecovery) {
    Write-RuntimeMarker ("KAYAN-RUNTIME-ACL-RECOVERING " + $Path)
    Recover-RawAcl $Path
    Write-RuntimeMarker ("KAYAN-RUNTIME-ACL-RECOVERED " + $Path)
  }
  Set-PrivateAcl $Path $Principals
  return $true
}

function Read-SettingsFile([string]$Path, [string[]]$Principals) {
  $map = @{}
  if (-not (Test-ExistingPath $Path)) { return $map }
  [void](Repair-ProtectedFileAccess $Path $Principals)
  foreach ($line in Get-Content -LiteralPath $Path) {
    $clean = $line.TrimStart([char]0xFEFF)
    if ($clean -match '^\s*([A-Z_]+)="?(.*?)"?\s*$') {
      $map[$matches[1]] = $matches[2].Trim('"')
    }
  }
  return $map
}

function Secure-PgDataDirectory([switch]$Recurse) {
  # The service account has to be able to read and write every file of the
  # cluster, and no other local user may read them.
  #
  # The container carries the wanted principals with inheritable rights, and
  # every file inside inherits them again.
  Set-PrivateAcl $pgData @($serviceAccount)
  if (-not $Recurse) { return }
  # A cluster that was created somewhere else - by an older installer, or by
  # a different tool - may retain explicit grants from its former directory.
  # Merely enabling inheritance would leave those grants in place. Reset the
  # ACLs on the data tree so every object inherits only the protected grants
  # on this directory; this changes file permissions, never database content.
  $previousEap = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    & icacls.exe $pgData /reset /T /C | Out-Null
    $aclExit = $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $previousEap
  }
  if ($aclExit -ne 0) { throw "Could not reset inherited PostgreSQL data-directory permissions (icacls exit $aclExit). Database files were not changed." }
  # Reapply a protected ACL at the cluster root. Its inheritable grants flow
  # to every existing and future file and directory below it.
  Set-PrivateAcl $pgData @($serviceAccount)
}

function Get-ActiveDesktopUserContext {
  $userName = $null
  try {
    $cs = Get-CimInstance Win32_ComputerSystem -ErrorAction SilentlyContinue
    if ($cs -and $cs.UserName) { $userName = $cs.UserName }
  } catch { }

  if (-not $userName) {
    try {
      $explorer = Get-CimInstance Win32_Process -Filter "Name = 'explorer.exe'" -ErrorAction SilentlyContinue | Select-Object -First 1
      if ($explorer) {
        $owner = Invoke-CimMethod -InputObject $explorer -MethodName GetOwner -ErrorAction SilentlyContinue
        if ($owner -and $owner.User) {
          $userName = if ($owner.Domain) { "$($owner.Domain)\$($owner.User)" } else { $owner.User }
        }
      }
    } catch { }
  }

  if (-not $userName) {
    $userName = [Security.Principal.WindowsIdentity]::GetCurrent().Name
  }

  $sid = $null
  $profilePath = $null
  try {
    $account = New-Object Security.Principal.NTAccount($userName)
    $sidObj = $account.Translate([Security.Principal.SecurityIdentifier])
    $sid = $sidObj.Value
    $profileRecord = Get-CimInstance Win32_UserProfile -ErrorAction SilentlyContinue | Where-Object { $_.SID -eq $sid } | Select-Object -First 1
    if ($profileRecord) { $profilePath = $profileRecord.LocalPath }
  } catch { }

  return [PSCustomObject]@{
    UserName = $userName
    Sid = $sid
    ProfilePath = $profilePath
  }
}
# A running Windows service is not the same thing as a PostgreSQL that accepts
# connections. Ask the server itself before anything (Prisma included) touches
# the database, so a slow start is waited out and a real failure is reported.
function Get-PgLogTail {
  # The newest PostgreSQL log lines, for the error a person will actually see.
  try {
    $newest = Get-ChildItem -Path $logDirectory -Filter 'postgresql-*.log' -ErrorAction SilentlyContinue |
      Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if ($newest) {
      $tail = (Get-Content -LiteralPath $newest.FullName -Tail 20 -ErrorAction SilentlyContinue) -join [Environment]::NewLine
      if ($tail) { return "[postgresql log $($newest.Name)]$([Environment]::NewLine)$tail" }
    }
    if (Test-Path -LiteralPath $pgLog) {
      $tail = (Get-Content -LiteralPath $pgLog -Tail 20 -ErrorAction SilentlyContinue) -join [Environment]::NewLine
      if ($tail) { return "[postgresql log]$([Environment]::NewLine)$tail" }
    }
  } catch { }
  return '(no PostgreSQL log output was found)'
}
function Get-ServiceEventTail {
  # The Windows event log is where a service that dies immediately leaves its
  # own last words. Best effort only.
  try {
    $events = Get-WinEvent -FilterHashtable @{ LogName = 'Application'; StartTime = (Get-Date).AddMinutes(-15) } -MaxEvents 40 -ErrorAction SilentlyContinue |
      Where-Object { $_.ProviderName -match 'postgres|Service Control Manager' -or $_.Message -match 'postgres' } |
      Select-Object -First 6
    if ($events) {
      $lines = foreach ($event in $events) {
        '{0:u} {1}: {2}' -f $event.TimeCreated, $event.ProviderName, (($event.Message -replace '\s+',' ').Trim())
      }
      return ($lines -join [Environment]::NewLine)
    }
  } catch { }
  return ''
}
function Wait-PgReady {
  $ready = Join-Path $pgBin 'pg_isready.exe'
  if (-not (Test-Path $ready)) { throw 'Bundled PostgreSQL readiness tool is missing.' }
  $deadline = (Get-Date).AddSeconds(90)
  $previousEap = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    while ((Get-Date) -lt $deadline) {
      & $ready -h 127.0.0.1 -p 5432 -U postgres *> $null
      if ($LASTEXITCODE -eq 0) { return }
      Start-Sleep -Seconds 1
    }
  } finally {
    $ErrorActionPreference = $previousEap
  }
  $events = Get-ServiceEventTail
  $message = 'PostgreSQL did not accept connections before the 90 second deadline. Existing data was not changed. ' + (Get-PgLogTail)
  if ($events) { $message += [Environment]::NewLine + $events }
  throw $message
}
function Start-PgService {
  $current = Get-Service -Name $serviceName -ErrorAction SilentlyContinue
  if (-not $current) { throw "The PostgreSQL service '$serviceName' is not registered. " + (Get-PgLogTail) }
  if ($current.Status -ne 'Running') {
    try {
      Start-Service -Name $serviceName
      (Get-Service -Name $serviceName).WaitForStatus('Running',[TimeSpan]::FromSeconds(60))
    } catch {
      throw ("The PostgreSQL service '$serviceName' did not start. " + (Get-PgLogTail))
    }
  }
  Wait-PgReady
}
function New-Secret {
  $bytes = New-Object byte[] 32
  $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
  try {
    $rng.GetBytes($bytes)
    return [BitConverter]::ToString($bytes).Replace('-','').ToLowerInvariant()
  } finally { $rng.Dispose() }
}

Set-Stage 'creating the protected installation folders'
New-Item -ItemType Directory -Force -Path $ProgramDataRoot, $pgDataParent, $logDirectory | Out-Null
if ($UserSettingsPath) {
  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $UserSettingsPath) | Out-Null
}
Set-PrivateAcl $ProgramDataRoot @('BUILTIN\Administrators', $serviceAccount)
Set-PrivateAcl $pgDataParent @('BUILTIN\Administrators', $serviceAccount)
Set-PrivateAcl $logDirectory @('BUILTIN\Administrators', $serviceAccount)

function Get-AuthorizedSettingsPrincipals {
  $activeContext = Get-ActiveDesktopUserContext
  $authorizedPrincipals = @()
  if ($activeContext.Sid) { $authorizedPrincipals += $activeContext.Sid }
  if ($activeContext.UserName) { $authorizedPrincipals += $activeContext.UserName }
  return [PSCustomObject]@{
    Context = $activeContext
    Principals = $authorizedPrincipals
  }
}

function Add-LicenceSettings([hashtable]$Values) {
  # Offline licensing.
  #
  # The product holds only the operator's PUBLIC key. If the build ships one
  # beside this script, it is installed here and enforcement is switched on;
  # a build without a key stays in "warn" mode, so a development or test
  # installation is never locked out by a missing key.
  #
  # No private key ever travels with an installation. There is nothing in this
  # script, and nothing in the program, that could issue a licence.
  $licenceDirectory = Join-Path $ProgramDataRoot 'license'
  New-Item -ItemType Directory -Force -Path $licenceDirectory | Out-Null
  Set-PrivateAcl $licenceDirectory @('BUILTIN\Administrators', $serviceAccount)
  $Values['LICENSE_STATE_DIR'] = $licenceDirectory

  $candidates = @(
    (Join-Path $PSScriptRoot 'public-key.pem'),
    (Join-Path $PSScriptRoot 'licensing\public-key.pem')
  )
  $source = $candidates | Where-Object { Test-ExistingPath $_ } | Select-Object -First 1
  $target = Join-Path $licenceDirectory 'public-key.pem'
  # A file that the backend reads as "this installation must hold a licence".
  # It is written only when the build really carries a verification key, and it
  # is what makes enforcement survive a build that forgot the key, a missing
  # key file, or somebody setting LICENSE_ENFORCEMENT=warn in their own
  # environment. Without it, an installation with no key is an evaluation
  # build, and says so.
  $enforcementMarker = Join-Path $licenceDirectory 'enforcement.required'
  if ($source) {
    # Recheck immediately before the write, and never replace an existing key.
    if (Test-Path -LiteralPath $target -PathType Leaf) {
      if ((Get-KayanFileSha256 $source) -ne (Get-KayanFileSha256 $target)) {
        throw 'The installed licence key changed during setup; refusing replacement.'
      }
    } elseif ((Test-Path -LiteralPath $enforcementMarker) -or (Test-Path -LiteralPath (Join-Path $licenceDirectory 'license-state.json'))) {
      throw 'Existing licence state has no protected public key; refusing replacement.'
    } else {
      Copy-Item -LiteralPath $source -Destination $target
    }
    Set-PrivateAcl $target @('BUILTIN\Administrators', $serviceAccount)
    $nextSource = Join-Path $PSScriptRoot 'public-key-next.pem'
    $nextTarget = Join-Path $licenceDirectory 'public-key-next.pem'
    $ringMarkerSource = Join-Path $PSScriptRoot 'keyring.required'
    $ringMarkerTarget = Join-Path $licenceDirectory 'keyring.required'
    if (Test-Path -LiteralPath $ringMarkerSource -PathType Leaf) {
      if (-not (Test-Path -LiteralPath $nextSource -PathType Leaf)) { throw 'The transition verification key is missing from Setup.' }
      if (Test-Path -LiteralPath $nextTarget -PathType Leaf) {
        if ((Get-KayanFileSha256 $nextSource) -ne (Get-KayanFileSha256 $nextTarget)) { throw 'The installed transition key differs from Setup.' }
      } else {
        Copy-Item -LiteralPath $nextSource -Destination $nextTarget
      }
      Set-PrivateAcl $nextTarget @('BUILTIN\Administrators', $serviceAccount)
      if (-not (Test-Path -LiteralPath $ringMarkerTarget -PathType Leaf)) { Copy-Item -LiteralPath $ringMarkerSource -Destination $ringMarkerTarget }
      Set-PrivateAcl $ringMarkerTarget @('BUILTIN\Administrators', $serviceAccount)
    }
    if (-not (Test-Path -LiteralPath $enforcementMarker)) {
      Set-Content -LiteralPath $enforcementMarker -Value ('KAYAN ERP enforces offline licences on this installation since ' + (Get-Date).ToString('u')) -Encoding ASCII
    }
    Set-PrivateAcl $enforcementMarker @('BUILTIN\Administrators', $serviceAccount)
    $Values['LICENSE_PUBLIC_KEY_FILE'] = $target
    $Values['LICENSE_ENFORCEMENT'] = 'enforce'
    Write-RuntimeMarker 'KAYAN-LICENCE-KEY-INSTALLED'
  } elseif (Test-Path -LiteralPath $enforcementMarker) {
    # An earlier installation of this copy was enforcing. Keeping the key and
    # the marker is the safe direction: an evaluation build installed over a
    # licensed one must not quietly unlock it.
    $Values['LICENSE_PUBLIC_KEY_FILE'] = $target
    $Values['LICENSE_ENFORCEMENT'] = 'enforce'
    Write-RuntimeMarker 'KAYAN-LICENCE-KEY-RETAINED'
  } else {
    $Values['LICENSE_ENFORCEMENT'] = 'warn'
    Write-RuntimeMarker 'KAYAN-LICENCE-KEY-ABSENT (this build carries no verification key; licences are not enforced)'
  }
}

function Save-UserSettings([hashtable]$Values) {
  $authInfo = Get-AuthorizedSettingsPrincipals
  $activeContext = $authInfo.Context
  $authorizedPrincipals = $authInfo.Principals

  # Every write of the settings carries a generation stamp that only ever
  # grows. Two copies of this file exist (the protected one in ProgramData and
  # a per-user copy), and the program must read the newer statement of which
  # database the company is in - otherwise choosing a new company could leave
  # this profile pointing at the previous company's database, and the program
  # would open showing the previous company's data.
  $previousGeneration = 0
  foreach ($existing in @($UserSettingsPath, (Join-Path $ProgramDataRoot 'kayan.env'))) {
    if (-not $existing -or -not (Test-Path -LiteralPath $existing)) { continue }
    foreach ($line in @(Get-Content -LiteralPath $existing -ErrorAction SilentlyContinue)) {
      if ($line -match '^\s*KAYAN_SETTINGS_GENERATION="?(\d+)"?\s*$') {
        $seen = [int64]$matches[1]
        if ($seen -gt $previousGeneration) { $previousGeneration = $seen }
      }
    }
  }
  $nowSeconds = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
  $Values['KAYAN_SETTINGS_GENERATION'] = [string]([Math]::Max($nowSeconds, $previousGeneration + 1))

  $body = @('# KAYAN ERP machine-local runtime configuration; do not share this file.') + @($Values.GetEnumerator() | Sort-Object Key | ForEach-Object { '{0}="{1}"' -f $_.Key,$_.Value })

  # 1. Save to the designated user settings path (caller profile)
  if ($UserSettingsPath) {
    Set-PrivateAcl (Split-Path -Parent $UserSettingsPath) $authorizedPrincipals
    if (Test-ExistingPath $UserSettingsPath) {
      [void](Repair-ProtectedFileAccess $UserSettingsPath $authorizedPrincipals)
    }
    Set-Content -LiteralPath $UserSettingsPath -Value $body -Encoding ASCII
    Set-PrivateAcl $UserSettingsPath $authorizedPrincipals
  }

  # 2. If the active desktop user is a standard user whose profile differs from caller,
  # securely provision their private AppData settings so they can run the ERP immediately.
  #
  # This copy is a convenience, not the record: the program reads the protected
  # copy in ProgramData when this one is older. A profile that cannot be written
  # (a domain profile the installer cannot reach, a locked file, a roaming
  # profile that is offline) must therefore not fail the whole setup after the
  # database has already been prepared - that is how a successful installation
  # came to end with a PostgreSQL error. It is reported instead, and the program
  # still starts from the protected copy.
  if ($activeContext.ProfilePath) {
    $activeUserKayanDir = Join-Path $activeContext.ProfilePath 'AppData\Roaming\KAYAN-ERP'
    $activeUserKayanEnv = Join-Path $activeUserKayanDir 'kayan.env'
    if ($activeUserKayanEnv -ne $UserSettingsPath) {
      try {
        New-Item -ItemType Directory -Force -Path $activeUserKayanDir | Out-Null
        Set-PrivateAcl $activeUserKayanDir $authorizedPrincipals
        if (Test-ExistingPath $activeUserKayanEnv) {
          [void](Repair-ProtectedFileAccess $activeUserKayanEnv $authorizedPrincipals)
        }
        Set-Content -LiteralPath $activeUserKayanEnv -Value $body -Encoding ASCII
        Set-PrivateAcl $activeUserKayanEnv $authorizedPrincipals
        Write-RuntimeMarker ('KAYAN-SETTINGS-USER-COPY-OK ' + $activeUserKayanEnv)
      } catch {
        Write-RuntimeMarker ('KAYAN-SETTINGS-USER-COPY-SKIPPED ' + $activeUserKayanEnv + ': ' + $_.Exception.Message)
      }
    }
  }

  # 3. Secure machine-level fallback in ProgramData:
  # Strictly restricted to SYSTEM, Administrators, and the active authorized user.
  # BUILTIN\Users has NO ACCESS.
  #
  # This one is mandatory: it is the copy the program can always read, and the
  # one the installer read at the start of the next upgrade.
  $machineConfig = Join-Path $ProgramDataRoot 'kayan.env'
  if (Test-ExistingPath $machineConfig) {
    [void](Repair-ProtectedFileAccess $machineConfig $authorizedPrincipals)
  }
  Set-Content -LiteralPath $machineConfig -Value $body -Encoding ASCII
  Set-PrivateAcl $machineConfig $authorizedPrincipals
}

function Set-RestoreAdministrator([hashtable]$Values, [string]$PostgresPassword) {
  # The application role remains least-privilege. This separate account may
  # create isolated rehearsal databases only; it is never made a superuser,
  # database owner, or granted access to application tables.
  $role = 'kayan_restore_admin'
  $credentialFile = Join-Path $ProgramDataRoot 'restore-admin.url'
  $restorePassword = $null
  if (Test-Path -LiteralPath $credentialFile -PathType Leaf) {
    $savedUrl = (Get-Content -LiteralPath $credentialFile -Raw -ErrorAction Stop).Trim()
    if ($savedUrl -match '^postgresql://kayan_restore_admin:([a-f0-9]{64})@127\.0\.0\.1:5432/postgres$') {
      $restorePassword = $matches[1]
    }
  }
  if (-not $restorePassword) { $restorePassword = New-Secret }

  $env:PGPASSWORD = $PostgresPassword
  try {
    $state = Get-DatabaseScalar 'postgres' 'postgres' ("SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '$role') THEN 'missing' WHEN (SELECT rolsuper OR rolcreaterole OR rolreplication OR rolbypassrls FROM pg_roles WHERE rolname = '$role') THEN 'unsafe' WHEN EXISTS (SELECT 1 FROM pg_auth_members WHERE member = (SELECT oid FROM pg_roles WHERE rolname = '$role')) THEN 'member' ELSE 'safe' END")
    if ($state -eq 'unsafe' -or $state -eq 'member') {
      throw 'The existing restore-administrator role has privileges or memberships beyond KAYAN setup; it was left unchanged.'
    }
    $roleSql = if ($state -eq 'missing') {
      "CREATE ROLE $role WITH LOGIN PASSWORD '$restorePassword' CREATEDB NOSUPERUSER NOCREATEROLE NOREPLICATION NOINHERIT NOBYPASSRLS"
    } else {
      "ALTER ROLE $role WITH LOGIN PASSWORD '$restorePassword' CREATEDB NOSUPERUSER NOCREATEROLE NOREPLICATION NOINHERIT NOBYPASSRLS"
    }
    Invoke-PsqlInput (Join-Path $pgBin 'psql.exe') @('-h','127.0.0.1','-p','5432','-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1') $roleSql
  } finally {
    Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
  }

  $url = "postgresql://$role`:$restorePassword@127.0.0.1:5432/postgres"
  $temporary = "$credentialFile.$([guid]::NewGuid().ToString('N')).tmp"
  try {
    [IO.File]::WriteAllText($temporary, $url, [Text.Encoding]::ASCII)
    $principals = (Get-AuthorizedSettingsPrincipals).Principals
    Set-PrivateAcl $temporary $principals
    Move-Item -LiteralPath $temporary -Destination $credentialFile -Force
    Set-PrivateAcl $credentialFile $principals
  } finally {
    Remove-Item -LiteralPath $temporary -Force -ErrorAction SilentlyContinue
  }

  # Check the saved credential by authenticating as the restricted role and
  # proving it has CREATEDB but not the powers of a PostgreSQL administrator.
  $env:PGPASSWORD = $restorePassword
  try {
    $ready = Get-DatabaseScalar 'postgres' $role "SELECT (current_user = '$role' AND (SELECT rolcreatedb AND NOT rolsuper AND NOT rolcreaterole AND NOT rolreplication AND NOT rolbypassrls FROM pg_roles WHERE rolname = current_user))::text"
  } finally {
    Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
  }
  if ($ready -ne 'true') { throw 'The dedicated restore-administrator could not be verified; Setup will not claim restore rehearsal is ready.' }

  $Values['KAYAN_RESTORE_ADMIN_FILE'] = $credentialFile
}

$authInfo = Get-AuthorizedSettingsPrincipals
$initialPrincipals = $authInfo.Principals
if (Test-ExistingPath $bootstrapMarker) {
  [void](Repair-ProtectedFileAccess $bootstrapMarker @('BUILTIN\Administrators', $serviceAccount))
}
$machineSettingsPath = Join-Path $ProgramDataRoot 'kayan.env'
$machineSettings = Read-SettingsFile $machineSettingsPath $initialPrincipals
$userSettings = Read-SettingsFile $UserSettingsPath $initialPrincipals
$settings = @{}
foreach ($entry in $machineSettings.GetEnumerator()) {
  $settings[$entry.Key] = $entry.Value
}
foreach ($entry in $userSettings.GetEnumerator()) {
  $settings[$entry.Key] = $entry.Value
}
# The company database of this installation is either the original
# 'erp_kayan', or one this product created for "a new company":
# erp_kayan_<yyyyMMddHHmmss> (the shape New-CompanyDatabase
# generates). The name is checked against this before it
# is ever put into SQL. The rest of the connection is fixed too - the
# bundled role, the loopback address and port 5432 - so a database
# somewhere else is refused whatever it is called.
$kayanDatabaseNamePattern = 'erp_kayan(?:_\d{14})?'
$bundledDbUrlPattern = ('^postgresql://erp_app:([a-fA-F0-9]+)@127\.0\.0\.1:5432/(' + $kayanDatabaseNamePattern + ')\?schema=public$')
if ($machineSettings['DATABASE_URL'] -match $bundledDbUrlPattern -and
    $userSettings['DATABASE_URL'] -and
    $userSettings['DATABASE_URL'] -notmatch $bundledDbUrlPattern) {
  $settings['DATABASE_URL'] = $machineSettings['DATABASE_URL']
  if ($machineSettings['ADMIN_DATABASE_URL']) {
    $settings['ADMIN_DATABASE_URL'] = $machineSettings['ADMIN_DATABASE_URL']
  }
}
$settingsExists = $settings.Count -gt 0
$clusterExists = Test-Path -LiteralPath (Join-Path $pgData 'PG_VERSION')

# ── A new company or the one already on this computer ───────────────────────
# The answer decides everything below, so it is resolved before anything is
# written, started or created.
# Repair runs this script without the page's answer; 'Auto' then means "do
# the safe thing", and only a mode the customer actually chose is held to the
# strict refusals below.
$CompanyModeChosen = $CompanyMode -ne 'Auto'
if ($CompanyMode -eq 'Auto') {
  $CompanyMode = if ($clusterExists) { 'Existing' } else { 'New' }
}
Write-RuntimeMarker ("KAYAN-COMPANY-MODE " + $CompanyMode)
if ($CompanyMode -eq 'Existing' -and -not $clusterExists) {
  throw 'Setup was told to keep an existing company, but this computer has no KAYAN database yet. Nothing was installed and nothing was deleted. Run Setup again and choose "A new company" on the company page.'
}

if (-not $clusterExists) {
  # The only mode that makes sense on a machine with no database: a new
  # company. Saying so in the log is what lets support and CI tell the two
  # paths apart afterwards.
  Write-RuntimeMarker 'KAYAN-COMPANY-NEW-CLUSTER'
  Set-Stage 'preparing the PostgreSQL data directory'
  if (Test-Path $pgData) {
    if (Get-ChildItem -LiteralPath $pgData -Force -ErrorAction SilentlyContinue | Select-Object -First 1) {
      throw 'The PostgreSQL data directory exists but is not initialized. Refusing to remove or overwrite it.'
    }
  }
  if (Get-Service -Name $serviceName -ErrorAction SilentlyContinue) {
    throw "A KAYAN PostgreSQL service is registered but its data directory is missing. The service was left untouched and no data was changed. Remove the leftover '$serviceName' service manually, or restore the database directory, before reinstalling."
  }
  if ($settingsExists) {
    $existingDbUrl = $settings['DATABASE_URL']
    if ($existingDbUrl -match $bundledDbUrlPattern) {
      $dbPassword = $matches[1]
    } elseif ($existingDbUrl -eq 'postgresql://erp_app:postgres@127.0.0.1:5433/erp_kayan?schema=public') {
      # Uninitialized first-run placeholder created by the desktop shell before
      # the bundled PostgreSQL runtime was set up; preserve JWT secrets and
      # provision the local 5432 database credential.
      $dbPassword = New-Secret
    } elseif (-not (Test-Path -LiteralPath $bootstrapMarker)) {
      throw 'Existing runtime settings were found without a KAYAN database cluster. They were preserved; refusing to overwrite or repurpose them.'
    } else {
      throw 'An existing user settings file points outside the bundled local database. It was preserved; refusing to replace those settings or initialize an unrelated database.'
    }
  } else { $dbPassword = New-Secret }
  $settings['DATABASE_URL'] = "postgresql://erp_app:$dbPassword@127.0.0.1:5432/erp_kayan?schema=public"
  $settings['ADMIN_DATABASE_URL'] = "postgresql://postgres:$dbPassword@127.0.0.1:5432/postgres?schema=public"
  if (-not $settings['JWT_ACCESS_SECRET']) { $settings['JWT_ACCESS_SECRET'] = New-Secret }
  if (-not $settings['JWT_REFRESH_SECRET']) { $settings['JWT_REFRESH_SECRET'] = New-Secret }
  if (-not $settings['JWT_ACCESS_TTL']) { $settings['JWT_ACCESS_TTL'] = '900' }
  if (-not $settings['JWT_REFRESH_TTL']) { $settings['JWT_REFRESH_TTL'] = '1209600' }
  # The data directory and the log directory are created here, with the
  # service account already able to use them, and with inheritance switched
  # on. Everything PostgreSQL creates inside them inherits these rights, so
  # the service can write its own files.
  Set-PrivateAcl $ProgramDataRoot @('BUILTIN\Administrators', $serviceAccount)
  Set-PrivateAcl $pgDataParent @('BUILTIN\Administrators', $serviceAccount)
  Set-PrivateAcl $logDirectory @('BUILTIN\Administrators', $serviceAccount)
  # Persist recovery information before touching the new cluster. If setup is
  # interrupted, a rerun reuses these values rather than changing user config.
  if (-not (Test-ExistingPath $bootstrapMarker)) {
    Set-Content -LiteralPath $bootstrapMarker -Value 'KAYAN PostgreSQL 17 installer bootstrap v1' -Encoding ASCII
  }
  [void](Repair-ProtectedFileAccess $bootstrapMarker @('BUILTIN\Administrators', $serviceAccount))
  Add-LicenceSettings $settings
  Save-UserSettings $settings
  # The cluster is created inside its final directory. PostgreSQL inherits the
  # permissions of the directory it creates its files in, and the service
  # account has to be able to write every one of them.
  if (-not (Test-Path -LiteralPath $pgData -PathType Container)) {
    [void][IO.Directory]::CreateDirectory($pgData)
  }
  if (-not (Test-Path -LiteralPath $pgData -PathType Container)) {
    throw "The cluster directory could not be created: $pgData"
  }
  Set-PrivateAcl $pgData @('BUILTIN\Administrators', $serviceAccount)
  # Keep the one-time bootstrap password file in the installer process's own
  # temporary directory, not ProgramDataRoot: that directory is deliberately
  # restricted to SYSTEM/Administrators and may exclude the interactive token
  # that launches initdb on Windows.
  $tempPassword = Join-Path $env:TEMP ('kayan-postgres-init-' + [guid]::NewGuid().ToString('N') + '.tmp')
  [IO.File]::WriteAllText($tempPassword, $dbPassword, [Text.Encoding]::ASCII)
  $currentIdentitySid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  Set-PrivateAcl $tempPassword @($currentIdentitySid)

  Set-Stage 'initializing the PostgreSQL cluster'
  try {
    Invoke-PgBootstrap -Exe (Join-Path $pgBin 'initdb.exe') -Arguments @('-D',$pgData,'-U','postgres','-A','scram-sha-256','--pwfile',$tempPassword,'-E','UTF8') -WorkingDirectory $pgBin
  } finally { Remove-Item -LiteralPath $tempPassword -Force -ErrorAction SilentlyContinue }
  if (-not (Test-Path -LiteralPath (Join-Path $pgData 'PG_VERSION'))) {
    throw 'PostgreSQL did not create a usable cluster in the data directory.'
  }

  Set-Stage 'configuring the PostgreSQL cluster'
  $conf = Join-Path $pgData 'postgresql.conf'
  Add-Content -LiteralPath $conf -Value "`n# KAYAN local-only database configuration`nlisten_addresses = '127.0.0.1'`nport = 5432`npassword_encryption = 'scram-sha-256'`nlogging_collector = on`nlog_directory = '$($ProgramDataRoot.Replace('\','/'))/logs'`nlog_filename = 'postgresql-%Y-%m-%d.log'`n"
  $hba = Join-Path $pgData 'pg_hba.conf'
  Set-Content -LiteralPath $hba -Value @('# TYPE  DATABASE        USER            ADDRESS                 METHOD','local   all             all                                     scram-sha-256','host    all             all             127.0.0.1/32            scram-sha-256','host    all             all             ::1/128                 scram-sha-256') -Encoding ASCII

  Set-Stage 'securing the PostgreSQL data directory'
  Secure-PgDataDirectory

  Set-Stage 'registering the KayanERPPostgreSQL service'
  $pgCtl = Join-Path $pgBin 'pg_ctl.exe'
  if (-not (Get-Service -Name $serviceName -ErrorAction SilentlyContinue)) {
    Invoke-Pg -Exe $pgCtl -Arguments @('register','-N',$serviceName,'-U',$serviceAccount,'-D',$pgData,'-S','auto')
  }
  Set-PrivateAcl $pgData @('BUILTIN\Administrators', $serviceAccount)
  Set-PrivateAcl $logDirectory @('BUILTIN\Administrators', $serviceAccount)

  Set-Stage 'starting the KayanERPPostgreSQL service'
  Start-PgService

  Set-Stage 'creating the erp_app role and the erp_kayan database'
  $env:DATABASE_URL = "postgresql://erp_app:$dbPassword@127.0.0.1:5432/erp_kayan?schema=public"
  $env:ADMIN_DATABASE_URL = "postgresql://postgres:$dbPassword@127.0.0.1:5432/postgres?schema=public"
  $env:PGPASSWORD = $dbPassword
  try {
    Invoke-PsqlInput (Join-Path $pgBin 'psql.exe') @('-h','127.0.0.1','-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1') "DO `$`$ BEGIN IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'erp_app') THEN CREATE ROLE erp_app WITH LOGIN PASSWORD '$dbPassword'; ELSE ALTER ROLE erp_app WITH LOGIN PASSWORD '$dbPassword'; END IF; END `$`$;"
    Invoke-PsqlInput (Join-Path $pgBin 'psql.exe') @('-h','127.0.0.1','-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1') "SELECT 'CREATE DATABASE erp_kayan OWNER erp_app' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'erp_kayan')\gexec"
  } finally {
    Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
  }
  Remove-Item Env:DATABASE_URL,Env:ADMIN_DATABASE_URL -ErrorAction SilentlyContinue
  # The database is empty by construction: nothing here imports demo data,
  # and the first-run screen is what asks for the company and the general
  # manager. Preparing it now only creates the schema the program expects.
  Write-RuntimeMarker 'KAYAN-COMPANY-NEW-DATABASE-EMPTY (no company, no demo data)'
  [void](Invoke-DatabasePrepare $settings 0)
} else {
  Set-Stage 'checking the existing PostgreSQL cluster'
  $version = (Get-Content (Join-Path $pgData 'PG_VERSION') -Raw).Trim()
  if ($version -ne '17') { throw "Existing PostgreSQL data version $version is incompatible with bundled PostgreSQL 17. Data was not changed." }
  if (-not $settingsExists) {
    throw 'Company data was found, but the protected settings file that holds its database credentials is missing. Nothing was changed. Restore kayan.env from a backup, or move the database directory aside yourself after taking a backup of the company data.'
  }
  if (-not $settings['JWT_ACCESS_SECRET']) { $settings['JWT_ACCESS_SECRET'] = New-Secret }
  if (-not $settings['JWT_REFRESH_SECRET']) { $settings['JWT_REFRESH_SECRET'] = New-Secret }
  if (-not $settings['JWT_ACCESS_TTL']) { $settings['JWT_ACCESS_TTL'] = '900' }
  if (-not $settings['JWT_REFRESH_TTL']) { $settings['JWT_REFRESH_TTL'] = '1209600' }

  Set-Stage 'securing the PostgreSQL data directory'
  # The same rights the first install gives the cluster, so an upgrade does
  # not leave the service account unable to write its own files.
  Set-PrivateAcl $ProgramDataRoot @('BUILTIN\Administrators', $serviceAccount)
  Set-PrivateAcl $pgDataParent @('BUILTIN\Administrators', $serviceAccount)
  Set-PrivateAcl $logDirectory @('BUILTIN\Administrators', $serviceAccount)
  Secure-PgDataDirectory -Recurse

  Set-Stage 'registering the KayanERPPostgreSQL service'
  $pgCtl = Join-Path $pgBin 'pg_ctl.exe'
  if (-not (Get-Service -Name $serviceName -ErrorAction SilentlyContinue)) {
    Invoke-Pg -Exe $pgCtl -Arguments @('register','-N',$serviceName,'-U',$serviceAccount,'-D',$pgData,'-S','auto')
  }
  Set-PrivateAcl $logDirectory @('BUILTIN\Administrators', $serviceAccount)

  Set-Stage 'starting the KayanERPPostgreSQL service'
  Start-PgService

  # ── Is this really the KAYAN company database of this installation? ───────
  # The settings claim it. This proves it before anything is upgraded or even
  # written back: the connection has to point at the bundled cluster, the
  # database has to exist and be owned by the application role, that role has
  # to be able to sign in, and the KAYAN tables have to be there. A familiar
  # name is never on its own evidence that this is the right data.
  Set-Stage 'verifying the company database'
  if ($settings['DATABASE_URL'] -match $bundledDbUrlPattern) {
    $dbPassword = $matches[1]
    $companyDatabase = $matches[2]
  } else {
    throw 'The settings on this computer point at a database outside the bundled KAYAN PostgreSQL (the local cluster on 127.0.0.1:5432, with a company database this product created). Nothing was changed. Run Setup again and choose "A new company" on the company page, or point the settings back at the local database first.'
  }
  # Belt and braces before the name goes into SQL: the pattern above already
  # proved its shape, and this proves it again on its own.
  if ($companyDatabase -notmatch ('^' + $kayanDatabaseNamePattern + '$')) {
    throw ('The settings name a database this product did not create (' + $companyDatabase + '). Nothing was changed.')
  }
  $env:PGPASSWORD = $dbPassword
  $companyCount = 0
  $needsFreshDatabase = $false
  try {
    $owner = Get-DatabaseScalar 'postgres' 'postgres' ("SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = '" + $companyDatabase + "'")
    if ($owner -eq '') {
      if ($CompanyMode -eq 'Existing' -and $CompanyModeChosen) {
        throw 'Setup was told to keep an existing company, but this computer has no company database to keep. Nothing was changed. Run Setup again and choose "A new company" on the company page.'
      }
      Write-RuntimeMarker 'KAYAN-COMPANY-NEW-DATABASE-EMPTY (database not created yet)'
    } elseif ($owner -ne 'erp_app') {
      throw ("The database '" + $companyDatabase + "' named in the settings belongs to another owner ('" + $owner + "'), so it is not this installation's company database. Nothing was changed. Run Setup again and choose ""A new company"", or restore this installation's own database before installing over it.")
    } else {
      $hasSchema = Get-DatabaseScalar $companyDatabase 'erp_app' "SELECT (to_regclass('public.companies') IS NOT NULL AND to_regclass('public._prisma_migrations') IS NOT NULL)::text"
      if ($hasSchema -ne 'true') {
        if ($CompanyMode -eq 'Existing' -and $CompanyModeChosen) {
          throw 'Setup was told to keep an existing company, but the local KAYAN database holds no company tables yet, so there is no company here to keep. Nothing was changed. Run Setup again and choose "A new company" on the company page.'
        }
        Write-RuntimeMarker 'KAYAN-COMPANY-NEW-DATABASE-EMPTY (schema not created yet)'
      } else {
        $countText = Get-DatabaseScalar $companyDatabase 'erp_app' 'SELECT count(*) FROM companies'
        if ($countText -notmatch '^\d+$') {
          throw 'The company database did not answer a count of its companies. Nothing was changed; see the protected installer log for what PostgreSQL said.'
        }
        $companyCount = [int]$countText
        if ($CompanyMode -eq 'New') {
          # The database on this computer carries the KAYAN schema, so it is the
          # previous company's database whatever its company count says. "A new
          # company" therefore gets a database of its own: the previous one is
          # never emptied, renamed or reused. Refusing here - which is what this
          # did before - left the customer looking at the previous company while
          # Setup reported a PostgreSQL failure at the end.
          $needsFreshDatabase = $true
          Write-RuntimeMarker ("KAYAN-COMPANY-NEW-FRESH-DATABASE-REQUIRED previous=" + (Get-DatabaseNameFromUrl $settings['DATABASE_URL']) + " companies=" + $companyCount)
        } else {
          Write-RuntimeMarker ("KAYAN-COMPANY-EXISTING-VERIFIED companies=" + $companyCount)
        }
      }
    }
    Invoke-PsqlInput (Join-Path $pgBin 'psql.exe') @('-h','127.0.0.1','-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1') "DO `$`$ BEGIN IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'erp_app') THEN CREATE ROLE erp_app WITH LOGIN PASSWORD '$dbPassword'; END IF; END `$`$;"
    Invoke-PsqlInput (Join-Path $pgBin 'psql.exe') @('-h','127.0.0.1','-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1') ("SELECT 'CREATE DATABASE " + $companyDatabase + " OWNER erp_app' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = '" + $companyDatabase + "')\gexec")
  } finally {
    Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
  }

  # "A new company" on a computer that already holds a company: build the new
  # database first, prepare it, prove it is empty, and only then point the
  # settings at it. The previous database is backed up and verified before any
  # of that, and is never touched afterwards.
  $preparedDatabase = ''
  if ($needsFreshDatabase) {
    $previousDatabase = Get-DatabaseNameFromUrl $settings['DATABASE_URL']
    $newDatabase = New-CompanyDatabase $settings $previousDatabase $dbPassword
    $newSettings = @{}
    foreach ($entry in $settings.GetEnumerator()) { $newSettings[$entry.Key] = $entry.Value }
    $newDatabaseUrl = [regex]::Replace($settings['DATABASE_URL'], '(postgres(?:ql)?://[^/]+/)[^?]+', ('$1' + $newDatabase))
    $newSettings['DATABASE_URL'] = $newDatabaseUrl
    [void](Invoke-DatabasePrepare $newSettings 0)

    # The new database has to be empty and migrated before the program is
    # pointed at it: an empty name is not the same thing as an empty database.
    $env:PGPASSWORD = $dbPassword
    try {
      $hasSchema = Get-DatabaseScalar $newDatabase 'erp_app' "SELECT (to_regclass('public.companies') IS NOT NULL AND to_regclass('public._prisma_migrations') IS NOT NULL)::text"
      $counts = Get-DatabaseScalar $newDatabase 'erp_app' 'SELECT (SELECT count(*) FROM companies) || ''/'' || (SELECT count(*) FROM users)'
    } finally {
      Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
    }
    if ($hasSchema -ne 'true') {
      throw ('The new company database ' + $newDatabase + ' was created but its tables are not there, so the program was not pointed at it. The previous database was not changed. See the protected installer log.')
    }
    if ($counts -ne '0/0') {
      throw ('The new company database ' + $newDatabase + ' is not empty (companies/users = ' + $counts + '), so the program was not pointed at it. The previous database was not changed.')
    }
    $settings['DATABASE_URL'] = $newDatabaseUrl
    $preparedDatabase = $newDatabase
    $companyCount = 0
    Write-RuntimeMarker ('KAYAN-COMPANY-NEW-DATABASE-EMPTY database=' + $newDatabase + ' companies=0 users=0 (previous database kept: ' + $previousDatabase + ')')
  }

  # The settings file is written back only after the database has been
  # identified and prepared, and the database itself is touched only after
  # that - with a verified backup first whenever it holds a company.
  Set-Stage 'configuring the isolated restore-rehearsal account'
  Set-RestoreAdministrator -Values $settings -PostgresPassword $dbPassword
  Add-LicenceSettings $settings
  # Size the API to the machine this installer found. Each worker is a Node
  # process and a Node process runs JavaScript on one core, so the count comes
  # from the core count: one core is left to PostgreSQL and the desktop shell,
  # and it never goes past six, because past that the database - not the API -
  # is what limits a shop. The value is written as a setting so the operator
  # can read it and change it; KAYAN_WORKERS in the environment still wins over
  # this file at run time. The pools are divided by the API itself
  # (perWorkerPools) so that workers * (query pool + barrier pool) stays under
  # PostgreSQL's max_connections.
  $machineCores = [Environment]::ProcessorCount
  $apiWorkers = [Math]::Max(1, [Math]::Min(6, $machineCores - 1))
  $settings['KAYAN_WORKERS'] = [string]$apiWorkers
  Write-RuntimeMarker ('KAYAN-WORKERS cores=' + $machineCores + ' workers=' + $apiWorkers)
  Save-UserSettings $settings
  if ($preparedDatabase) {
    Write-RuntimeMarker ('KAYAN-COMPANY-NEW-DATABASE-READY ' + $preparedDatabase)
  } else {
    [void](Invoke-DatabasePrepare $settings $companyCount)
  }
}

# A brand-new installation takes the branch above and never reaches the
# provisioning inside it, so the isolated restore-rehearsal account would be
# missing on exactly the machine a shop gets. It is provisioned here for that
# path: the runtime account keeps its least-privilege login, and this separate
# account is the only one that may create a scratch database for a rehearsal.
if (-not $clusterExists) {
  Set-Stage 'configuring the isolated restore-rehearsal account'
  Set-RestoreAdministrator -Values $settings -PostgresPassword $dbPassword
  Save-UserSettings $settings
  Write-RuntimeMarker 'KAYAN-RESTORE-REHEARSAL-READY'
}

# A computer that already has its database takes the upgrade path above and
# never rewrites the settings, so the worker count is written here as well.
# Only when the file does not already name one: a value the operator set by
# hand outlives every later run of Setup.
if ($clusterExists -and $settings.Count -gt 0 -and -not $settings['KAYAN_WORKERS']) {
  $machineCores = [Environment]::ProcessorCount
  $apiWorkers = [Math]::Max(1, [Math]::Min(6, $machineCores - 1))
  $settings['KAYAN_WORKERS'] = [string]$apiWorkers
  Write-RuntimeMarker ('KAYAN-WORKERS cores=' + $machineCores + ' workers=' + $apiWorkers)
  Save-UserSettings $settings
}

if (-not (Test-Path -LiteralPath $UserSettingsPath)) { throw 'Per-user runtime settings were not created.' }

# ── The last thing Setup does: prove the program can reach the database the
# settings name. Everything above is a claim until this answers.
#
# It is what stops the two failures this whole file is about: an installation
# that reports success while the program is attached to another database, and a
# database step that failed while the program opened anyway. If any line below
# fails, Setup says so and nothing is declared installed.
Set-Stage 'checking that the program can reach its database'
$expectedDatabaseUrl = $settings['DATABASE_URL']
$expectedDatabase = Get-DatabaseNameFromUrl $expectedDatabaseUrl
if (-not $expectedDatabase) {
  throw 'The settings do not name a database, so Setup cannot confirm which database the program will open. Nothing was deleted.'
}
$runningService = Get-Service -Name $serviceName -ErrorAction SilentlyContinue
if (-not $runningService -or $runningService.Status -ne 'Running') {
  throw ('The KAYAN PostgreSQL service is not running after setup (' + $serviceName + '), so the program could not use its database. Nothing was deleted; see the protected installer log.')
}
Wait-PgReady
$env:PGPASSWORD = $dbPassword
try {
  $verifiedDatabase = Get-DatabaseScalar $expectedDatabase 'erp_app' 'SELECT current_database()'
  $verifiedSchema = Get-DatabaseScalar $expectedDatabase 'erp_app' "SELECT (to_regclass('public.companies') IS NOT NULL)::text"
  $verifiedCompanies = Get-DatabaseScalar $expectedDatabase 'erp_app' 'SELECT count(*) FROM companies'
} finally {
  Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
}
if ($verifiedDatabase -ne $expectedDatabase) {
  throw ('The database the program will open is not the one in the settings (settings: ' + $expectedDatabase + ', answer: ' + $verifiedDatabase + '). Nothing was deleted.')
}
if ($verifiedSchema -ne 'true') {
  throw ('The database ' + $expectedDatabase + ' has no KAYAN tables after setup, so the program could not use it. Nothing was deleted; see the protected installer log.')
}
if ($verifiedCompanies -notmatch '^\d+$') {
  throw ('The database ' + $expectedDatabase + ' did not answer how many companies it holds, so Setup cannot confirm its state. Nothing was deleted.')
}
# The files the program reads must name that same database, both of them.
foreach ($settingsFile in @($machineSettingsPath, $UserSettingsPath)) {
  if (-not $settingsFile -or -not (Test-Path -LiteralPath $settingsFile)) { continue }
  $settingsText = Get-Content -LiteralPath $settingsFile -Raw -ErrorAction SilentlyContinue
  if ($settingsText -notmatch [regex]::Escape($expectedDatabaseUrl)) {
    throw ('The settings file ' + $settingsFile + ' does not point at the database Setup verified (' + $expectedDatabase + '). The program would read a different database, so setup stopped instead of opening it on the wrong company.')
  }
}
Write-RuntimeMarker ('KAYAN-RUNTIME-VERIFIED database=' + $expectedDatabase + ' companies=' + $verifiedCompanies)

Set-Stage 'finished'
Write-RuntimeMarker 'KAYAN-RUNTIME-OK'
Write-Output ('KAYAN PostgreSQL is installed and running with database ' + $expectedDatabase + '. Company database files are under ProgramData and will be kept on uninstall.')
