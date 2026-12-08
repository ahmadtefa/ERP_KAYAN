# Builds one add-on's own Windows Setup.
#
# The add-on is packaged exactly as the frame installs it (.kplugin), and that
# package is what the Setup carries: the program reads it from its inbox on the
# next start, so the install itself stays in one place - the program's own
# install path - instead of being re-implemented by an installer.
#
#   powershell -File distribution\windows\build-addon-setup.ps1 -AddonId manufacturing
#
# Produces build\addon-setups\Almarwa-Addon-<id>-<version>.exe and an
# identity.json beside it, the same way the program's own Setup records what it
# is.
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$AddonId,
  [string]$RepoRoot,
  [string]$OutputDir,
  [string]$IsccPath
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

if (-not $RepoRoot) { $RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path }
if (-not $OutputDir) { $OutputDir = Join-Path $RepoRoot 'build\addon-setups' }

$manifestPath = Join-Path $RepoRoot (Join-Path 'addons' (Join-Path $AddonId 'manifest.json'))
if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) {
  throw "No add-on manifest for '$AddonId' at $manifestPath"
}
$manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
$version = [string]$manifest.version
$nameAr = [string]$manifest.nameAr
if (-not $version) { throw "The manifest of '$AddonId' has no version." }
if (-not $nameAr) { throw "The manifest of '$AddonId' has no nameAr: the Setup's own title and its finish message are in Arabic." }
if ([string]$manifest.id -ne $AddonId) { throw "The manifest of '$AddonId' says its id is '$($manifest.id)'." }

# The package the frame installs. Building it here means the Setup can never
# carry a package that differs from what the build machine verified.
$stage = Join-Path $RepoRoot (Join-Path 'build' "addon-package-$AddonId")
New-Item -ItemType Directory -Force -Path $stage | Out-Null
$package = Join-Path $stage "$AddonId-$version.kplugin"
$builder = Join-Path $RepoRoot 'tools\plugin-build\kayan-plugin.mjs'
& node $builder (Join-Path $RepoRoot (Join-Path 'addons' $AddonId)) --out $package
if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $package -PathType Leaf)) {
  throw "The add-on package for '$AddonId' could not be built."
}

# One stable AppId per add-on, derived from its id: a second version of the same
# add-on replaces the first instead of appearing beside it in Apps & features.
$md5 = [System.Security.Cryptography.MD5]::Create()
try {
  $hash = $md5.ComputeHash([System.Text.Encoding]::UTF8.GetBytes("kayan-addon-$AddonId"))
} finally {
  $md5.Dispose()
}
$guid = (New-Object System.Guid (,$hash)).ToString().ToUpperInvariant()

$iscc = $null
if ($IsccPath) {
  if (-not (Test-Path -LiteralPath $IsccPath -PathType Leaf)) { throw "No ISCC.exe at $IsccPath" }
  $iscc = $IsccPath
} else {
  $command = Get-Command 'ISCC.exe' -ErrorAction SilentlyContinue
  if ($command) {
    $iscc = $command.Source
  } else {
    foreach ($candidate in @("${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe", "$env:ProgramFiles\Inno Setup 6\ISCC.exe")) {
      if (Test-Path -LiteralPath $candidate -PathType Leaf) { $iscc = $candidate; break }
    }
  }
}
if (-not $iscc) { throw 'Inno Setup 6 is required to build an add-on Setup. It is a build-machine tool, not something a customer installs.' }

New-Item -ItemType Directory -Force -Path $OutputDir | Out-Null
$arguments = @(
  "/DAddonId=$AddonId",
  "/DAddonNameAr=$nameAr",
  "/DAddonVersion=$version",
  "/DPackageFile=$package",
  "/DPackageName=$([IO.Path]::GetFileName($package))",
  "/DAddonAppId={{$guid}",
  "/DOutputDir=$OutputDir",
  (Join-Path $PSScriptRoot 'addon-setup.iss')
)
$output = @(& $iscc @arguments 2>&1 | ForEach-Object { "$_" })
$output | ForEach-Object { Write-Host $_ }
if ($LASTEXITCODE -ne 0) { throw "ISCC failed for add-on '$AddonId'." }

$setup = Join-Path $OutputDir "Almarwa-Addon-$AddonId-$version.exe"
if (-not (Test-Path -LiteralPath $setup -PathType Leaf)) { throw "The add-on Setup was not produced at $setup" }
$file = Get-Item -LiteralPath $setup
$sha = (Get-FileHash -LiteralPath $setup -Algorithm SHA256).Hash.ToLowerInvariant()
$identity = [ordered]@{
  addonId = $AddonId
  nameAr = $nameAr
  version = $version
  appId = $guid
  packageSha256 = (Get-FileHash -LiteralPath $package -Algorithm SHA256).Hash.ToLowerInvariant()
  packageBytes = (Get-Item -LiteralPath $package).Length
  name = $file.Name
  bytes = $file.Length
  sha256 = $sha
  sourceCommit = (git -C $RepoRoot rev-parse HEAD).Trim()
  createdUtc = $file.CreationTimeUtc.ToString('o')
}
$identityPath = Join-Path $OutputDir "Almarwa-Addon-$AddonId-$version.identity.json"
$identity | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $identityPath -Encoding utf8

Write-Host ("Add-on Setup: {0} ({1} bytes, sha256 {2})" -f $setup, $file.Length, $sha)
Write-Host ("Identity: {0}" -f $identityPath)
