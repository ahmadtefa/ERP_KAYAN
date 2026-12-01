# Runs the read-only pre-upgrade data check while the old installation is
# still live, called from the installer's PrepareToInstall before the program
# or PostgreSQL is stopped and before any file is replaced.
#
# Exit codes: 0 = clean (or warnings only), 1 = duplicated stock count lines
# found (the migration chain would halt; the installer must abort), 3 = the
# check could not run and the decision moves to the migration step.
[CmdletBinding()]
param(
  [Parameter(Mandatory=$true)][string]$InstallRoot,
  [Parameter(Mandatory=$true)][string]$MachineEnv,
  [Parameter(Mandatory=$true)][string]$ScriptPath,
  [Parameter(Mandatory=$true)][string]$ReportPath
)
$ErrorActionPreference = 'Stop'
$log = New-Object System.Collections.Generic.List[string]
function Note([string]$line) { $script:log.Add($line) }

$stage = $null
try {
  $node = Join-Path $InstallRoot 'backend\node\node.exe'
  if (-not (Test-Path $MachineEnv)) { Note 'no machine settings: nothing to check'; exit 3 }
  if (-not (Test-Path $node)) { Note 'installed Node runtime not found'; exit 3 }
  $service = Get-Service -Name 'KayanERPPostgreSQL' -ErrorAction SilentlyContinue
  if (-not $service) { Note 'PostgreSQL service not installed'; exit 3 }
  $wasRunning = $service.Status -eq 'Running'
  try {
    # The check reads a live database; the service is started for it when it
    # was stopped, and put back the way it was found on every exit.
    if (-not $wasRunning) {
      Start-Service 'KayanERPPostgreSQL'
      (Get-Service 'KayanERPPostgreSQL').WaitForStatus('Running', [TimeSpan]::FromSeconds(60))
    }
    $line = Select-String -Path $MachineEnv -Pattern '^DATABASE_URL=' | Select-Object -First 1
    if (-not $line) { Note 'DATABASE_URL not found in machine settings'; exit 3 }
    $env:DATABASE_URL = $line.Line.Substring('DATABASE_URL='.Length).Trim().Trim('"')

    # The script resolves its pg module from its own directory tree, so it
    # runs from a staging folder whose node_modules is a junction to the
    # installed backend's. Nothing is written to the installation itself.
    $stage = Join-Path $env:TEMP ('kayan-preupgrade-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $stage | Out-Null
    cmd /c mklink /J "$stage\node_modules" "$InstallRoot\backend\node_modules" | Out-Null
    Copy-Item $ScriptPath (Join-Path $stage 'check-warehouse-upgrade.mjs')
    $output = & $node (Join-Path $stage 'check-warehouse-upgrade.mjs') 2>&1 | Out-String
    $code = $LASTEXITCODE
    foreach ($outputLine in ($output -split "`r?`n")) { if ($outputLine.Trim()) { Note $outputLine } }

    if ($output -match 'duplicated \(session, item, lot, shelf\) count group') { exit 1 }
    if ($code -eq 0 -or $code -eq 1) { exit 0 }
    Note "the check did not answer (exit $code)"
    exit 3
  } finally {
    # rd on the junction removes the link, never the installed files behind
    # it; only then is the rest of the staging folder deleted.
    if ($stage -and (Test-Path -LiteralPath $stage)) {
      cmd /c rd "$stage\node_modules" 2>$null | Out-Null
      Remove-Item -Recurse -Force -LiteralPath $stage -ErrorAction SilentlyContinue
    }
    if (-not $wasRunning) {
      Stop-Service 'KayanERPPostgreSQL' -Force -ErrorAction SilentlyContinue
    }
  }
} catch {
  # Any failure to run the check is 'no answer', never a finding: the
  # migration step decides, exactly as when the check is not wired at all.
  Note ('the check failed to run: ' + $_.Exception.Message)
  exit 3
} finally {
  Set-Content -Path $ReportPath -Value $log -Encoding UTF8 -ErrorAction SilentlyContinue
}
