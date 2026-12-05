<#
    kayan-relay-client.ps1 - put a KAYAN server behind the relay.

    Run as administrator on the Windows machine that holds the company's KAYAN
    data, with the tunnel file produced by `relay-ctl add <name>` on the relay:

        .\kayan-relay-client.ps1 -ConfigFile .\acme.conf -ServerAddress https://acme.relay.example.com

    It installs the tunnel as a Windows service (starts at boot, no one has to
    open anything), opens one firewall rule for the relay's tunnel address
    only, and points KAYAN at the relay (HOST, KAYAN_TRUST_PROXY,
    KAYAN_TLS_TERMINATED, CORS_ORIGINS) with a backup of kayan.env first.

    Undo everything with:  .\kayan-relay-client.ps1 -Uninstall -ConfigFile .\acme.conf
#>

[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$ConfigFile,
    [string]$ServerAddress,
    [string]$KayanEnvPath,
    [switch]$KeepLan,
    [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'
$CandidatePorts = @(3000, 3001, 3002, 3003, 3010, 3020)

function Write-Step($text) { Write-Host "`n== $text" -ForegroundColor Cyan }
function Write-Ok($text)   { Write-Host "   [ok] $text" }
function Write-Warn2($text){ Write-Host "   [!] $text" -ForegroundColor Yellow }
function Stop-Here($text)  { Write-Host "`n[stopped] $text" -ForegroundColor Red; exit 1 }

# --- 0. preconditions
$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Stop-Here 'This must run in an elevated PowerShell (Run as administrator).'
}
if (-not (Test-Path -LiteralPath $ConfigFile)) {
    Stop-Here "Tunnel file not found: $ConfigFile"
}

$confLines = Get-Content -LiteralPath $ConfigFile
function ConfValue([string]$key) {
    $line = $confLines | Where-Object { $_ -match "^\s*$key\s*=" } | Select-Object -First 1
    if (-not $line) { return $null }
    return ($line -split '=', 2)[1].Trim()
}

if (-not (ConfValue 'PrivateKey')) { Stop-Here 'The tunnel file has no PrivateKey; it is not a relay tunnel file.' }
$tunnelCidr = ConfValue 'Address'
$relayCidr  = ConfValue 'AllowedIPs'
if (-not $tunnelCidr) { Stop-Here 'The tunnel file has no Address line.' }
if (-not $relayCidr)  { Stop-Here 'The tunnel file has no AllowedIPs line.' }
$tunnelIp = ($tunnelCidr -split '/')[0]
$relayIp  = ($relayCidr  -split '/')[0]
if ($relayIp -ne '10.77.0.1') {
    Write-Warn2 "AllowedIPs is $relayCidr, which is not the relay address this script expects (10.77.0.1). Continuing."
}
$tunnelName = [IO.Path]::GetFileNameWithoutExtension($ConfigFile) -replace '[^A-Za-z0-9_-]', '-'
$serviceName = "WireGuardTunnel`$$tunnelName"
$storeDir = Join-Path $env:ProgramData 'KAYAN-Relay'
$storedConf = Join-Path $storeDir "$tunnelName.conf"
$wgExe = Join-Path ${env:ProgramFiles} 'WireGuard\wireguard.exe'
$ruleName = "KAYAN relay ($tunnelName)"

# --- 1. kayan.env
function Find-KayanEnv {
    if ($KayanEnvPath) {
        if (-not (Test-Path -LiteralPath $KayanEnvPath)) { Stop-Here "No settings file at $KayanEnvPath" }
        return @((Resolve-Path -LiteralPath $KayanEnvPath).Path)
    }
    $found = @()
    $own = Join-Path $env:APPDATA 'KAYAN-ERP\kayan.env'
    if (Test-Path -LiteralPath $own) { $found += $own }
    Get-ChildItem -Path (Join-Path $env:SystemDrive 'Users') -Directory -ErrorAction SilentlyContinue | ForEach-Object {
        $p = Join-Path $_.FullName 'AppData\Roaming\KAYAN-ERP\kayan.env'
        if (Test-Path -LiteralPath $p) { $found += $p }
    }
    return @($found | Select-Object -Unique)
}

function Set-EnvLine([string]$path, [string]$key, [string]$value) {
    $lines = New-Object System.Collections.Generic.List[string]
    foreach ($l in (Get-Content -LiteralPath $path)) { $lines.Add($l) }
    $found = $false
    for ($i = 0; $i -lt $lines.Count; $i++) {
        if ($lines[$i] -match "^\s*$key\s*=") { $lines[$i] = "$key=$value"; $found = $true }
    }
    if (-not $found) { $lines.Add("$key=$value") }
    [System.IO.File]::WriteAllLines($path, $lines, (New-Object System.Text.UTF8Encoding($false)))
}

# --- uninstall
if ($Uninstall) {
    Write-Step 'Removing the tunnel'
    if (Get-Service -Name $serviceName -ErrorAction SilentlyContinue) {
        if (Test-Path -LiteralPath $wgExe) { & $wgExe /uninstalltunnelservice $tunnelName | Out-Null }
        Start-Sleep -Seconds 2
        Write-Ok "service $serviceName removed"
    } else { Write-Warn2 'no tunnel service was installed' }

    if (Test-Path -LiteralPath $storedConf) { Remove-Item -LiteralPath $storedConf -Force; Write-Ok "removed $storedConf" }
    Remove-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue
    Write-Ok 'firewall rule removed'

    foreach ($envFile in @(Find-KayanEnv)) {
        $backups = @(Get-ChildItem -Path ($envFile + '.bak-*') -ErrorAction SilentlyContinue | Sort-Object Name -Descending)
        if ($backups.Count -gt 0) {
            Copy-Item -LiteralPath $backups[0].FullName -Destination $envFile -Force
            Write-Ok "settings restored from $($backups[0].Name)"
        } else {
            Write-Warn2 "no backup of $envFile to restore; set HOST back by hand if needed"
        }
    }
    Write-Host "`nDone. Start KAYAN again so it listens on the local network once more." -ForegroundColor Green
    exit 0
}

if (-not $ServerAddress) { Stop-Here '-ServerAddress is required, for example https://acme.relay.example.com' }
if ($ServerAddress -notmatch '^https://[^/]+$') { Stop-Here "-ServerAddress must be https:// and a host only, got: $ServerAddress" }
$fqdn = $ServerAddress -replace '^https://', ''

Write-Step "Relay: $fqdn - tunnel $tunnelIp to $relayIp"

# --- 2. WireGuard
Write-Step 'WireGuard'
if (-not (Test-Path -LiteralPath $wgExe)) {
    Write-Warn2 'WireGuard is not installed; trying winget'
    $winget = Get-Command winget -ErrorAction SilentlyContinue
    if ($winget) {
        try {
            & winget install --id WireGuard.WireGuard -e --silent --accept-package-agreements --accept-source-agreements | Out-Null
        } catch { Write-Warn2 "winget failed: $($_.Exception.Message)" }
        Start-Sleep -Seconds 3
    }
    if (-not (Test-Path -LiteralPath $wgExe)) {
        Stop-Here "WireGuard is not installed. Install it from https://www.wireguard.com/install/ and run this script again."
    }
}
Write-Ok "found $wgExe"

# --- 3. tunnel service
Write-Step 'Tunnel service'
if (-not (Test-Path -LiteralPath $storeDir)) { New-Item -ItemType Directory -Path $storeDir -Force | Out-Null }
Copy-Item -LiteralPath $ConfigFile -Destination $storedConf -Force
& icacls.exe $storedConf /inheritance:r /grant:r '*S-1-5-18:(F)' '*S-1-5-32-544:(F)' | Out-Null
Write-Ok "tunnel file stored at $storedConf (SYSTEM and Administrators only)"

if (Get-Service -Name $serviceName -ErrorAction SilentlyContinue) {
    Write-Warn2 "service $serviceName already exists; reinstalling it"
    & $wgExe /uninstalltunnelservice $tunnelName | Out-Null
    Start-Sleep -Seconds 2
}
& $wgExe /installtunnelservice $storedConf
Start-Sleep -Seconds 3
$svc = Get-Service -Name $serviceName -ErrorAction SilentlyContinue
if (-not $svc) { Stop-Here "the tunnel service did not install. Run by hand: `"$wgExe`" /installtunnelservice `"$storedConf`"" }
if ($svc.Status -ne 'Running') { Write-Warn2 "service state is $($svc.Status); it starts at boot regardless" } else { Write-Ok 'tunnel service running, starts at boot' }

$reach = Test-NetConnection -ComputerName $relayIp -Port 443 -InformationLevel Quiet -WarningAction SilentlyContinue
if ($reach) { Write-Ok "the relay answers at $relayIp" } else { Write-Warn2 "no answer from $relayIp yet; check the endpoint and outbound UDP on port 51820" }

# --- 4. firewall
Write-Step 'Firewall'
Remove-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue
New-NetFirewallRule -DisplayName $ruleName -Direction Inbound -Action Allow -Protocol TCP `
    -LocalPort $CandidatePorts -RemoteAddress $relayIp -Profile Any | Out-Null
Write-Ok "inbound TCP $($CandidatePorts -join ',') allowed from $relayIp only"

# --- 5. kayan.env
Write-Step 'KAYAN settings'
$envFiles = @(Find-KayanEnv)
if ($envFiles.Count -eq 0) {
    Stop-Here "kayan.env was not found. Open the KAYAN program once on this machine (it writes the file on first start), then run this script again."
}
if ($envFiles.Count -gt 1) {
    Write-Host '   Several settings files found; pick the account that runs the company data and pass it with -KayanEnvPath:'
    $envFiles | ForEach-Object { Write-Host "     $_" }
    Stop-Here 'more than one kayan.env'
}
$envFile = $envFiles[0]
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
Copy-Item -LiteralPath $envFile -Destination "$envFile.bak-$stamp" -Force
Write-Ok "backup: $envFile.bak-$stamp"

$listenOn = if ($KeepLan) { '0.0.0.0' } else { $tunnelIp }
Set-EnvLine $envFile 'HOST' $listenOn
Set-EnvLine $envFile 'KAYAN_TRUST_PROXY' "`"$relayIp`""
Set-EnvLine $envFile 'KAYAN_TLS_TERMINATED' '1'
Set-EnvLine $envFile 'CORS_ORIGINS' $ServerAddress
Write-Ok "HOST=$listenOn  KAYAN_TRUST_PROXY=`"$relayIp`"  KAYAN_TLS_TERMINATED=1  CORS_ORIGINS=$ServerAddress"
if ($KeepLan) { Write-Warn2 'HOST=0.0.0.0: the LAN keeps working, and the tunnel works too' }

# --- 6. verify
Write-Step 'Check through the relay'
try {
    $health = Invoke-WebRequest -Uri "$ServerAddress/api/v1/health" -UseBasicParsing -TimeoutSec 25
    Write-Ok "GET $ServerAddress/api/v1/health -> $($health.StatusCode)"
} catch {
    Write-Warn2 "health through the relay failed: $($_.Exception.Message)"
    Write-Warn2 'Most often: KAYAN is not running on this machine yet, or the app is still open with the old settings.'
}

Write-Host @"

Next:
  1. Close KAYAN completely on this machine and open it again, so the server
     starts with the new settings. The health line above must then answer 200.
  2. KAYAN must stay open: the server is part of the program, not a service.
     If the program is closed, the relay answers 502.
  3. From any computer open:  $ServerAddress
     Desktop app: choose "Connect to the main computer" and type the address.

Undo everything with:
  .\kayan-relay-client.ps1 -Uninstall -ConfigFile .\$tunnelName.conf
"@ -ForegroundColor Green
