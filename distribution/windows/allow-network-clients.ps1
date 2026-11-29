<#
    KAYAN ERP - run on the MAIN computer only, when other computers will
    connect to it (client mode). Adds one Windows Firewall rule that allows
    incoming connections to the program port, for PRIVATE networks and the
    local subnet only. Nothing else is changed. Run again with -Remove to take
    the rule away.

    Usage (administrator PowerShell):
      .\allow-network-clients.ps1            # port 3000
      .\allow-network-clients.ps1 -Port 3001
      .\allow-network-clients.ps1 -Remove
#>
[CmdletBinding()]
param(
  [ValidateRange(1, 65535)][int]$Port = 3000,
  [switch]$Remove
)
$ErrorActionPreference = 'Stop'
$ruleName = 'KAYAN ERP clients (TCP in)'
$identity = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if (-not $identity.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'Run this script from an administrator PowerShell window.'
}
Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue | Remove-NetFirewallRule
if ($Remove) { Write-Host "Removed the firewall rule '$ruleName'."; return }
New-NetFirewallRule -DisplayName $ruleName -Direction Inbound -Action Allow -Protocol TCP `
  -LocalPort $Port -Profile Private -RemoteAddress LocalSubnet | Out-Null
Write-Host "Allowed incoming TCP $Port from the local subnet on private networks."
Write-Host "On each other computer open the program, choose 'Connect to the main computer' and type this computer's address."
