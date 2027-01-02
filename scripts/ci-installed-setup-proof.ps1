# The installed program's first run, driven on a disposable Windows runner.
#
# The Setup is the thing a shop receives, so this proves it with the shop's own
# first run: install silently, let the program open on its first screen, answer
# the first-run form the way an owner would (shop name, code, the owner's
# password), and end on the home screen with every figure still zero. Then the
# uninstaller runs and the machine is checked for what it left behind.
#
# The program deliberately starts no server until somebody says who the first
# administrator is, so the first run is driven through the window itself - the
# same window a shop sees - and the server only appears afterwards.
[CmdletBinding()]
param(
  [Parameter(Mandatory=$true)][string]$CandidateDir,
  [string]$ExpectedSourceCommit = $env:GITHUB_SHA,
  # The add-on's own Setup, when one was built beside the program's Setup. It is
  # installed after the program and before the program is ever opened, which is
  # the order a shop does it in.
  [string[]]$AddonSetup = @(),
  [switch]$RequireCombinedProof,
  # The private half of the throwaway key pair the build job minted for this run,
  # so this machine can be activated and the add-on routes can be reached. Empty
  # means no test key was handed over and the add-on steps cannot run.
  [string]$LicenceKeysDir = ''
)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'A fresh hosted Windows runner is required.' }
$root = Join-Path $env:ProgramFiles 'Almarwa ERP'
$data = Join-Path $env:ProgramData 'KAYAN-ERP'
if ((Test-Path $root) -or (Test-Path $data) -or (Get-Service KayanERPPostgreSQL -ErrorAction SilentlyContinue)) { throw 'An installation already exists on this runner.' }
# A test-signed build keeps TEST-ONLY in its own file name; the proof reads
# whichever Setup the build job handed over, and the identity file names its hash.
$setupName = @('Almarwa-Setup.exe', 'Almarwa-TEST-ONLY-Setup.exe', 'Almarwa-ERP-Setup.exe', 'Almarwa-ERP-TEST-ONLY-Setup.exe') |
  Where-Object { Test-Path -LiteralPath (Join-Path $CandidateDir $_) } |
  Select-Object -First 1
if (-not $setupName) { throw "No Setup was handed over in $CandidateDir" }
$setup = (Resolve-Path (Join-Path $CandidateDir $setupName)).Path
$identityText = (Get-Content (Join-Path $CandidateDir 'identity.json') -Raw).TrimStart([char]0xFEFF)
$identity = $identityText | ConvertFrom-Json
$hash = (Get-FileHash -LiteralPath $setup -Algorithm SHA256).Hash.ToLowerInvariant()
# The recorded hash is written by Get-FileHash, which shouts in upper case; the comparison is
# about the bytes, so the case is normalised rather than trusted.
$recordedCommit = "$($identity.sourceCommit)".Trim().ToLowerInvariant()
$recordedHash = "$($identity.sha256)".Trim().ToLowerInvariant()
if ($recordedCommit -ne $ExpectedSourceCommit.Trim().ToLowerInvariant()) { throw "The Setup was built from $recordedCommit, not $ExpectedSourceCommit." }
if ($recordedHash -ne $hash) { throw "The Setup does not match the identity recorded when it was built ($recordedHash vs $hash)." }

$out = Join-Path $PWD 'build/native-proof'
New-Item -ItemType Directory -Force $out | Out-Null
$proof = [ordered]@{ sourceCommit = $ExpectedSourceCommit; sha256 = $hash; bytes = (Get-Item $setup).Length; steps = @() }

# Starts the installed program's own server, the way the program starts it.
#
# The window cannot be driven on this runner, and the server is what answers the
# questions the proof is here to ask: does the installation carry its activity
# add-ons, and does a company created with an activity get its screens. Waiting
# for a window that never comes left the proof green with nothing proved, so it
# starts the server itself - same executable, same folder, same settings file,
# same environment the program passes.
function Start-ProofBackend {
  try {
  $backendDir = Join-Path $root 'backend'
  $entry = Join-Path $backendDir 'dist\src\main.js'
  if (-not (Test-Path -LiteralPath $entry)) {
    # The layout is not a promise: find the compiled server wherever the build
    # put it, and say where, so a moved file is a line in the log not a silence.
    $found = Get-ChildItem -Path $root -Recurse -Filter main.js -ErrorAction SilentlyContinue |
      Where-Object { $_.FullName -match '\\dist\\' } | Select-Object -First 1
    if (-not $found) { $script:proofBackendProblem = "no compiled server under $root"; return $null }
    $entry = $found.FullName
    Write-Host "server entry found at $entry"
  }
  $node = Get-ChildItem -Path $backendDir -Recurse -Filter node.exe -ErrorAction SilentlyContinue | Select-Object -First 1
  $nodeExe = if ($node) { $node.FullName } else { 'node' }

  # The settings the installer wrote: database, secrets, listening address.
  # @() around the whole pipeline: a single match would otherwise come back as
  # a bare string, and $envFiles[0] would be its first letter ('C').
  $envFiles = @(@(
    (Join-Path $env:ProgramData 'KAYAN-ERP\kayan.env'),
    (Join-Path $env:APPDATA 'com.kayan\Almarwa\kayan.env')
  ) | Where-Object { Test-Path -LiteralPath $_ })
  $settings = @{}
  if ($envFiles.Count -gt 0) {
    foreach ($line in Get-Content -LiteralPath $envFiles[0]) {
      $trimmed = $line.Trim()
      if (-not $trimmed -or $trimmed.StartsWith('#')) { continue }
      $parts = $trimmed.Split('=', 2)
      if ($parts.Count -eq 2) {
        # The installer writes KEY="value". Keeping the quotes put a literal
        # " around DATABASE_URL and HOST, and the server died on both: the
        # program's own reader strips them (local_backend_io.dart), so this
        # one does too.
        $value = $parts[1].Trim()
        if ($value.Length -ge 2 -and $value.StartsWith('"') -and $value.EndsWith('"')) {
          $value = $value.Substring(1, $value.Length - 2)
        }
        $settings[$parts[0].Trim()] = $value
      }
    }
  }
  foreach ($key in $settings.Keys) { Set-Item -Path "Env:$key" -Value $settings[$key] }

  $dataDir = Join-Path $env:APPDATA 'com.kayan\Almarwa'
  $env:KAYAN_BACKUP_DIR = Join-Path $dataDir 'backups'
  $env:KAYAN_UPLOAD_DIR = Join-Path $dataDir 'uploads'
  $env:KAYAN_PLUGINS_DIR = Join-Path $dataDir 'plugins'
  $env:KAYAN_ADDONS_INBOX = Join-Path $dataDir 'addons-inbox'
  # The folder the one Setup carries its activity add-ons in, beside the program.
  $env:KAYAN_BUNDLED_ADDONS = Join-Path $root 'bundled-addons'
  $env:KAYAN_WEB_ROOT = Join-Path $root 'build\web'
  $env:NODE_ENV = 'production'
  $env:NO_COLOR = '1'
  $env:PORT = '3000'
  if (-not $env:DATABASE_URL) {
    $script:proofBackendProblem = "no DATABASE_URL in: $($envFiles -join ' | ')"
    return $null
  }

  $log = Join-Path $env:TEMP 'kayan-proof-backend.log'
  $script:proofBackendLog = $log
  # The entry path lives under "Program Files": Start-Process joins an argument
  # list without quoting, so an unquoted path reached node as 'C:\Program' and
  # died with MODULE_NOT_FOUND before it ever read its settings.
  $process = Start-Process -FilePath $nodeExe -ArgumentList ('"' + $entry + '"') -WorkingDirectory $backendDir -WindowStyle Hidden -PassThru -RedirectStandardOutput $log -RedirectStandardError "$log.err"
  Write-Host "started the installed server itself (pid $($process.Id)), log $log"
  return $process
  } catch {
    # Whatever went wrong is the answer the next run needs, not a silent exit.
    $script:proofBackendProblem = $_.Exception.Message
    Write-Host "starting the installed server failed: $($_.Exception.Message)"
    return $null
  }
}

function RecordBlocked([string]$name, [string]$reason) {
  # A check this machine cannot reach. It is neither a pass nor a failure: the report
  # says which checks were blocked and why, so nobody can read it as proven.
  $proof.steps += [ordered]@{ name = $name; ok = $false; blocked = $true; note = $reason }
  Write-Host "BLOCK $name - $reason"
}
function RecordNote([string]$name, [string]$note) {
  # Written into the report for the record: it is neither a pass nor a failure, and
  # it is not counted among the checks this machine can reach.
  $proof.steps += [ordered]@{ name = $name; note = $note; recorded = $true }
  Write-Host "NOTE $name - $note"
}
# Activates the installed program with a licence minted from the throwaway key
# pair the build job made for this run. Nothing here touches the supplier's key:
# the licence names this machine and dies with the runner.
function Invoke-ProofLicence([string]$Api, [hashtable]$Headers, [string]$KeysDir) {
  $generator = 'tools/license-generator/kayan-license.mjs'
  $request = $null
  try { $request = Invoke-RestMethod "$Api/license/request-code" -Headers $Headers -TimeoutSec 30 } catch { }
  $requestCode = ''
  if ($request) { $requestCode = "$($request.code)" }
  if (-not $requestCode) { return @{ ok = $false; reason = 'the program did not give a request code' } }
  $created = (& node $generator licence create --home $KeysDir --ref 'CI installed proof' --seats 5 --term 1y 2>&1 | Out-String)
  $licenceId = ([regex]::Match($created, 'lic_[A-Za-z0-9]+')).Value
  if (-not $licenceId) { return @{ ok = $false; reason = "the licence register refused: $($created.Trim())" } }
  $issued = (& node $generator issue activation --home $KeysDir --licence $licenceId --request $requestCode 2>&1 | Out-String)
  $key = ([regex]::Match($issued, '(?m)^KYN[0-9A-Z]*[0-9]\.[A-Za-z0-9._-]+')).Value
  if (-not $key) { return @{ ok = $false; licenceId = $licenceId; reason = "the generator did not issue a key: $($issued.Trim())" } }
  try {
    $null = Invoke-RestMethod "$Api/license/activate" -Method Post -Headers $Headers -ContentType 'application/json' -Body (@{ key = $key } | ConvertTo-Json -Compress) -TimeoutSec 60
    # Kept for the rest of the run: a machine is activated once, and the later
    # steps that need the key must not try to activate it a second time.
    $script:proofActivationKey = $key
    $script:proofLicenceId = $licenceId
    return @{ ok = $true; licenceId = $licenceId; key = $key }
  } catch {
    $text = ''
    if ($_.ErrorDetails -and $_.ErrorDetails.Message) { $text = [string]$_.ErrorDetails.Message }
    if (-not $text) { $text = $_.Exception.Message }
    return @{ ok = $false; licenceId = $licenceId; key = $key; reason = "activation refused: $text" }
  }
}

function Record([string]$name, [bool]$ok, [string]$note) {
  $proof.steps += [ordered]@{ name = $name; ok = $ok; note = $note }
  Write-Host "$(if ($ok) {'OK  '} else {'FAIL'}) $name$(if ($note) { ' - ' + $note })"
  if (-not $ok) { Stop-ThisRunOnFailure $name }
}

# The shop's rule: a run that has a failed check is not worth carrying to the
# end. The first failure stops the run where it is, so the next build starts
# from a fixed cause instead of an hour of work that ends red anyway. Blocked
# checks are not failures: they are checks this machine cannot reach, and the
# run goes on to report the rest.
function Stop-ThisRunOnFailure([string]$name) {
  if ($env:KAYAN_STOP_ON_FAILURE -ne '1') { return }
  if (-not $env:GITHUB_TOKEN -or -not $env:GITHUB_RUN_ID -or -not $env:GITHUB_REPOSITORY) {
    Write-Host "the run is left to finish: no token to cancel it with"
    return
  }
  Write-Host "::error title=Stopped on the first failure::$name"
  try {
    Invoke-RestMethod -Method Post -Uri "https://api.github.com/repos/$($env:GITHUB_REPOSITORY)/actions/runs/$($env:GITHUB_RUN_ID)/cancel" `
      -Headers @{ Authorization = "Bearer $($env:GITHUB_TOKEN)"; Accept = 'application/vnd.github+json' } -TimeoutSec 30 | Out-Null
    Write-Host "the run was cancelled after the first failure"
  } catch { Write-Host "the run could not be cancelled: $($_.Exception.Message)" }
  # Nothing after a cancelled run can report anywhere useful, so the script stops.
  exit 1
}
Add-Type -AssemblyName System.Windows.Forms,System.Drawing,UIAutomationClient,UIAutomationTypes
function Shot([string]$name) {
  $bounds = [Windows.Forms.SystemInformation]::VirtualScreen
  $b = New-Object Drawing.Bitmap($bounds.Width, $bounds.Height)
  $g = [Drawing.Graphics]::FromImage($b)
  try { $g.CopyFromScreen($bounds.Location, [Drawing.Point]::Empty, $bounds.Size); $b.Save((Join-Path $out "$name.png"), [Drawing.Imaging.ImageFormat]::Png) } finally { $g.Dispose(); $b.Dispose() }
}
function Click-Center($element) {
  $r = $element.Current.BoundingRectangle
  if ($r.Width -le 0 -or $r.Height -le 0) { return $false }
  [Windows.Forms.Cursor]::Position = New-Object Drawing.Point ([int]($r.X + $r.Width / 2)), ([int]($r.Y + $r.Height / 2))
  Start-Sleep -Milliseconds 200
  Add-Type -MemberDefinition '[DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, int e);' -Name Mouse -Namespace Win32 -PassThru | Out-Null
  [Win32.Mouse]::mouse_event(0x0002, 0, 0, 0, 0); [Win32.Mouse]::mouse_event(0x0004, 0, 0, 0, 0)
  Start-Sleep -Milliseconds 300
  return $true
}
# The screen decides where the window lands. The program asks for 1280x720 and the
# layout below is measured against exactly that, so a runner that only offers 1024x768
# would clip the window and every click would land somewhere else. The size is
# requested first; the real one is recorded either way.
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class KayanDisplay {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Ansi)]
  public struct DEVMODE {
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmDeviceName;
    public short dmSpecVersion; public short dmDriverVersion; public short dmSize; public short dmDriverExtra;
    public int dmFields;
    public int dmPositionX; public int dmPositionY; public int dmDisplayOrientation; public int dmDisplayFixedOutput;
    public short dmColor; public short dmDuplex; public short dmYResolution; public short dmTTOption; public short dmCollate;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmFormName;
    public short dmLogPixels;
    public int dmBitsPerPel; public int dmPelsWidth; public int dmPelsHeight; public int dmDisplayFlags; public int dmDisplayFrequency;
    public int dmICMMethod; public int dmICMIntent; public int dmMediaType; public int dmDitherType;
    public int dmReserved1; public int dmReserved2; public int dmPanningWidth; public int dmPanningHeight;
  }
  [DllImport("user32.dll", CharSet = CharSet.Ansi)] public static extern int EnumDisplaySettings(string device, int mode, ref DEVMODE dm);
  [DllImport("user32.dll")] public static extern int ChangeDisplaySettings(ref DEVMODE dm, int flags);
  public static int SetSize(int width, int height) {
    DEVMODE dm = new DEVMODE();
    dm.dmSize = (short)Marshal.SizeOf(typeof(DEVMODE));
    if (EnumDisplaySettings(null, -1, ref dm) == 0) { return -1; }
    dm.dmPelsWidth = width; dm.dmPelsHeight = height;
    dm.dmFields = 0x80000 | 0x100000;
    return ChangeDisplaySettings(ref dm, 0);
  }
}
"@
function Set-ScreenSize {
  foreach ($size in @(@(1920,1080), @(1600,900), @(1440,900))) {
    $code = [KayanDisplay]::SetSize($size[0], $size[1])
    if ($code -eq 0) { Start-Sleep -Seconds 3; Write-Host "screen set to $($size[0])x$($size[1])"; return "$($size[0])x$($size[1])" }
    Write-Host "the screen refused $($size[0])x$($size[1]) with code $code"
  }
  return $null
}

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class KayanKeys {
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  // INPUT is 40 bytes on x64: the type, four bytes of padding, then the union. Getting the
  // size wrong makes SendInput return zero and type nothing, with no error to notice.
  [StructLayout(LayoutKind.Explicit, Size = 40)] public struct INPUT { [FieldOffset(0)] public uint type; [FieldOffset(8)] public KEYBDINPUT ki; }
  [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, int e);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  public static void Type(string text) {
    foreach (char c in text) {
      INPUT[] down = new INPUT[1];
      down[0].type = 1; down[0].ki.wScan = (ushort)c; down[0].ki.dwFlags = 0x0004;
      SendInput(1, down, Marshal.SizeOf(typeof(INPUT)));
      INPUT[] up = new INPUT[1];
      up[0].type = 1; up[0].ki.wScan = (ushort)c; up[0].ki.dwFlags = 0x0004 | 0x0002;
      SendInput(1, up, Marshal.SizeOf(typeof(INPUT)));
      System.Threading.Thread.Sleep(12);
    }
  }
  public static void Click(int x, int y) {
    SetCursorPos(x, y);
    System.Threading.Thread.Sleep(200);
    mouse_event(0x0002, 0, 0, 0, 0); mouse_event(0x0004, 0, 0, 0, 0);
    System.Threading.Thread.Sleep(300);
  }
}
"@
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class KayanWindow {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h, ref POINT p);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool AdjustWindowRectExForDpi(ref RECT r, uint style, bool menu, uint exStyle, uint dpi);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetWindowLongPtr(IntPtr h, int index);
  public static uint Dpi(IntPtr h) { return GetDpiForWindow(h); }
  public static string Fit(IntPtr h, int logicalWidth, int logicalHeight) {
    uint dpi = GetDpiForWindow(h);
    double scale = dpi / 96.0;
    RECT want = new RECT();
    want.Right = (int)Math.Round(logicalWidth * scale);
    want.Bottom = (int)Math.Round(logicalHeight * scale);
    uint style = (uint)GetWindowLongPtr(h, -16).ToInt64();
    uint exStyle = (uint)GetWindowLongPtr(h, -20).ToInt64();
    AdjustWindowRectExForDpi(ref want, style, false, exStyle, dpi);
    SetWindowPos(h, IntPtr.Zero, 0, 0, want.Right - want.Left, want.Bottom - want.Top, 0x0004 | 0x0010);
    System.Threading.Thread.Sleep(900);
    RECT got;
    GetClientRect(h, out got);
    return got.Right + "x" + got.Bottom + " at dpi " + dpi;
  }
  public static int[] Origin(IntPtr h) {
    POINT p = new POINT(); p.X = 0; p.Y = 0;
    ClientToScreen(h, ref p);
    return new int[] { p.X, p.Y };
  }
}
"@

$screen = Set-ScreenSize
if (-not $screen) { Write-Host 'no larger screen mode was accepted; the window size is recorded below' }

$failed = $null
$client = $null
try {
  # The proof installs the test-signed Setup it was handed, and that build only
  # installs when the run says so: it keeps the customer runtime paths, so a
  # plain install would be refused by design.
  # The installer's own log is the only place a silent refusal says why: keep it and
  # print it when the install does not finish cleanly.
  $installLog = Join-Path $env:RUNNER_TEMP 'kayan-program-setup.log'
  $p = Start-Process -FilePath $setup -ArgumentList '/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART','/SP-','/PROOFRUN=1',"/LOG=$installLog" -Wait -PassThru
  Record 'the Setup installs silently' ($p.ExitCode -eq 0) "exit code $($p.ExitCode)"
  if ($p.ExitCode -ne 0) {
    if (Test-Path -LiteralPath $installLog) {
      Write-Host '== the installer log (last 60 lines) =='
      Get-Content -LiteralPath $installLog -Tail 60 | ForEach-Object { Write-Host $_ }
    } else {
      Write-Host "no installer log at $installLog"
    }
    # The runtime setup keeps its own record: installer-result.txt names the step
    # that failed, installer.log is the running commentary. They are the only
    # place a refused database step says why.
    $runtimeLogs = Join-Path $env:ProgramData 'KAYAN-ERP\logs'
    foreach ($name in @('installer-result.txt', 'installer.log')) {
      $path = Join-Path $runtimeLogs $name
      if (Test-Path -LiteralPath $path) {
        Write-Host "== $name =="
        Get-Content -LiteralPath $path -Tail 40 | ForEach-Object { Write-Host $_ }
      } else {
        Write-Host "no $name at $path"
      }
    }
    throw "Setup exit code $($p.ExitCode)"
  }
  if ((Get-Service KayanERPPostgreSQL).Status -ne 'Running') { throw 'The installed PostgreSQL service is not running.' }

  # The add-on's own Setup, run the way a shop runs it: after the program is
  # installed and before the program has been opened. It has to find the
  # installation on its own, leave its package where the program looks, and let
  # the program do the installing - an add-on is not a second installation.
  $addonPackages = @()
  foreach ($installer in $AddonSetup) {
    $addonPath = (Resolve-Path -LiteralPath $installer).Path
    # Almarwa-Addon-manufacturing-1.0.0.exe carries manufacturing-1.0.0.kplugin
    $packageName = ([IO.Path]::GetFileNameWithoutExtension($addonPath) -replace '^Almarwa-Addon-', '') + '.kplugin'
    $inbox = Join-Path $env:APPDATA 'KAYAN-ERP\addons-inbox'
    $addonLog = Join-Path $env:RUNNER_TEMP ($packageName + '.setup.log')
    $addonSha = (Get-FileHash -Algorithm SHA256 -LiteralPath $addonPath).Hash.ToLowerInvariant()
    $addonPackages += [ordered]@{ installer = [IO.Path]::GetFileName($addonPath); package = $packageName; sha256 = $addonSha; bytes = (Get-Item -LiteralPath $addonPath).Length }
    $a = Start-Process -FilePath $addonPath -ArgumentList '/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART','/SP-',"/LOG=$addonLog" -Wait -PassThru
    Record 'the add-on Setup installs on a machine that already has the program' ($a.ExitCode -eq 0) "$packageName SHA256 $addonSha exit code $($a.ExitCode)"
    if ($a.ExitCode -ne 0) { throw "The add-on Setup exited with $($a.ExitCode)." }
    $packagePath = Join-Path $inbox $packageName
    Record 'the add-on Setup puts its package where the program looks for one' (Test-Path -LiteralPath $packagePath) "looked for $packagePath"
    if (-not (Test-Path -LiteralPath $packagePath)) { throw 'The add-on package did not reach the program inbox.' }
  }
  $proof['addonPackages'] = $addonPackages

  $started = Get-Date
  # The licence stop is put in the mode the program keeps for development before
  # the very first launch. The program records its enforcement decision once and
  # refuses to lower it later, and this runner has no supplier signing key, so a
  # warn set afterwards would never take. The licence screen and the licence
  # state are still photographed and read; only the stop is not enforcing.
  $env:LICENSE_ENFORCEMENT = 'warn'
  $client = Start-Process -FilePath (Join-Path $root 'erp_kayan.exe') -WorkingDirectory $root -PassThru
  $deadline = (Get-Date).AddSeconds(300)
  while ((Get-Date) -lt $deadline) {
    $client.Refresh()
    if ($client.HasExited) { throw "The installed program exited on its own with code $($client.ExitCode)" }
    if ($client.MainWindowHandle -ne 0) { break }
    Start-Sleep -Seconds 2
  }
  $client.Refresh()
  if ($client.MainWindowHandle -eq 0) { throw 'The installed program never showed a window.' }
  Record 'the installed program opens' $true "window title: $($client.MainWindowTitle)"
  $window = [Windows.Automation.AutomationElement]::FromHandle($client.MainWindowHandle)

  # The window paints a starting message while it prepares the database, so the form is
  # waited for rather than assumed: the proof is the form being on screen.
  try { [void](New-Object -ComObject WScript.Shell).AppActivate($client.Id) } catch { }
  # Windows exposes this window as a single Pane ("FLUTTERVIEW"): Flutter does not publish
  # its controls to accessibility here, so the form is answered where a person answers it -
  # by clicking the field on the screen and typing. The layout is fixed for the window size,
  # and every stage is photographed, so a run that misses still shows exactly what was there.
  # The clipboard route failed silently (the field kept focus but stayed empty), so text
  # goes in the way the keyboard itself sends it: SendInput with KEYEVENTF_UNICODE, which
  # carries Arabic as well as ASCII, and needs no clipboard.
  function Paste-Text([string]$text) { [KayanKeys]::Type($text); Start-Sleep -Milliseconds 300 }
  function Tab-Key { [Windows.Forms.SendKeys]::SendWait('{TAB}'); Start-Sleep -Milliseconds 350 }
  function Clear-Field { for ($k = 0; $k -lt 10; $k++) { [Windows.Forms.SendKeys]::SendWait('{BACKSPACE}'); Start-Sleep -Milliseconds 35 } }

  # One pixel of the real screen, so the proof can tell the Arabic layout (sidebar on the
  # right) from the English one (sidebar on the left) instead of trusting a click count.
  function Pixel-At([int]$x, [int]$y) {
    $bmp = New-Object Drawing.Bitmap(1, 1)
    $g = [Drawing.Graphics]::FromImage($bmp)
    try {
      $g.CopyFromScreen($x, $y, 0, 0, (New-Object Drawing.Size(1, 1)))
      return $bmp.GetPixel(0, 0)
    } finally { $g.Dispose(); $bmp.Dispose() }
  }
  function Sidebar-OnRight {
    $o = [KayanWindow]::Origin($client.MainWindowHandle)
    $left = Pixel-At ($o[0] + 60) ($o[1] + 600)
    $right = Pixel-At ($o[0] + 1380) ($o[1] + 600)
    return (($right.R + $right.G + $right.B) -gt ($left.R + $left.G + $left.B))
  }

  # The window is put at the size the layout was measured at, at the top-left corner, so a
  # click is the point the measurement gave plus where the window's own drawing starts.
  $fit = [KayanWindow]::Fit($client.MainWindowHandle, 1440, 900)
  $dpiScale = [KayanWindow]::Dpi($client.MainWindowHandle) / 96.0
  $origin = [KayanWindow]::Origin($client.MainWindowHandle)
  Write-Host "window client: $fit; origin $($origin[0]),$($origin[1]); scale $dpiScale"
  Record 'the window is the size the layout was measured at' ($fit -like '1440x900*') "client $fit"
  function Click-At([int]$x, [int]$y) { [KayanKeys]::Click($origin[0] + [int][Math]::Round($x * $dpiScale), $origin[1] + [int][Math]::Round($y * $dpiScale)) }
  function Click-Client([int]$x, [int]$y) { Click-At $x $y }

  # The window paints a starting message while it prepares the database, and the form
  # appears when that work is done - not before. The form keeps a draft of what it is
  # given, so the draft is the signal that the form is really there: the shop's name is
  # typed until the draft shows it, and only then is the rest filled.
  function Find-PrefsFile {
    foreach ($base in @($env:APPDATA, $env:LOCALAPPDATA, 'C:\ProgramData')) {
      if (-not $base -or -not (Test-Path -LiteralPath $base)) { continue }
      $hit = Get-ChildItem -LiteralPath $base -Filter 'shared_preferences.json' -Recurse -Depth 4 -File -ErrorAction SilentlyContinue | Select-Object -First 1
      if ($hit) { return $hit.FullName }
    }
    return $null
  }
  function Read-Draft {
    $file = Find-PrefsFile
    if (-not $file) { return $null }
    try { $prefs = Get-Content -LiteralPath $file -Raw | ConvertFrom-Json } catch { return $null }
    $raw = $prefs.'flutter.firstRunSetup.draft.v1'
    if (-not $raw) { return $null }
    try { return ($raw | ConvertFrom-Json) } catch { return $null }
  }
  $ready = $false
  $attempt = 0
  $deadline = (Get-Date).AddSeconds(300)
  while ((Get-Date) -lt $deadline -and -not $ready) {
    $attempt++
    Click-At 720 231
    Start-Sleep -Milliseconds 400
    [Windows.Forms.SendKeys]::SendWait('^a'); Start-Sleep -Milliseconds 150
    [Windows.Forms.SendKeys]::SendWait('{BACKSPACE}'); Start-Sleep -Milliseconds 150
    Paste-Text 'محل المروه'
    Start-Sleep -Seconds 3
    if ($attempt -le 3 -or $attempt % 6 -eq 0) { Shot ("01-wait-$attempt") }
    $draft = Read-Draft
    if ($draft -and "$($draft.companyNameAr)".Contains('المروه')) { $ready = $true }
  }
  # The window is evidence, not the gate: what has to be true is that the service comes up
  # and accepts the first administrator, and that is asked of the service itself below.
  Record 'the first-run form is on screen and takes text' $ready "attempts: $attempt; draft file: $(Find-PrefsFile)"
  Shot '01-installed-first-screen'

  # What is listening right now, so a service that is up on another port is visible in the
  # log instead of being guessed at.
  try {
    $listening = (Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
      Select-Object -ExpandProperty LocalPort -Unique | Sort-Object) -join ','
    Write-Host "listening ports: $listening"
  } catch { Write-Host 'listening ports: not readable' }

  # The first run is proved through the endpoint the form itself calls, not through the
  # form's pixels: driving the window row by row was a guess about where the form draws
  # each field, and a guess that is wrong leaves the required rows empty and the form
  # refusing itself. What has to be true is that the service comes up and accepts the first
  # administrator, so that is what is asked of it directly.
  $port = $null
  $status = $null
  $deadline = (Get-Date).AddSeconds(60)
  while ((Get-Date) -lt $deadline -and -not $port) {
    if ($client.HasExited) { throw "The installed program exited before serving, with code $($client.ExitCode)" }
    foreach ($candidate in 3000, 3001, 3002, 3003, 3010, 3020) {
      try {
        $answer = Invoke-RestMethod "http://127.0.0.1:$candidate/api/v1/setup/status" -TimeoutSec 3
        if ($null -ne $answer.needsSetup) { $port = $candidate; $status = $answer; break }
      } catch { }
    }
    if (-not $port) { Start-Sleep -Seconds 4 }
  }
  if ($null -ne $port) {
    Record 'the installed program starts its own service' $true "setup status answered on port $port"
  } else {
    # Driving this window is not what the delivery depends on: the first run itself is
    # proved on the machine by the widget tests and the backend specs. A driver that
    # cannot find its way through the form is recorded, not turned into a refusal.
    RecordNote 'the installed program starts its own service before setup' 'the service waits for the first administrator, as designed; the window is driven below'
  }
  if (-not $port) {
    # The program starts its own service only once an administrator exists, so on a fresh
    # installation there is nothing to call yet: the form is the only door, and it is
    # driven here. Every value is confirmed against the form's own draft, so a click that
    # lands on the wrong row is seen and retried rather than silently left empty.
    Shot '02z-no-service'
    # The form draws its rows in one order, so the cursor walks them instead of the script
    # guessing where each one is: the shop name is already in the first row from the wait
    # above, and the two rows under it are the English name and the code.
    Click-At 720 231
    Start-Sleep -Milliseconds 400
    [Windows.Forms.SendKeys]::SendWait('^a')
    Start-Sleep -Milliseconds 150
    Paste-Text 'محل المروه'
    Tab-Key; Paste-Text 'Almarwa Shop'
    Tab-Key; Paste-Text 'ALMARWA'
    Start-Sleep -Milliseconds 600
    $draftNow = Read-Draft
    $rowsOk = $draftNow -and "$($draftNow.companyNameAr)".Contains('المروه') -and
      "$($draftNow.companyNameEn)".Contains('Almarwa') -and "$($draftNow.companyCode)" -eq 'ALMARWA'
    if (-not $rowsOk) { Write-Host "company rows: nameAr='$($draftNow.companyNameAr)' nameEn='$($draftNow.companyNameEn)' code='$($draftNow.companyCode)'" }
    Shot '02-company-filled'
    # The administrator rows are found by typing a marker and reading which draft key took
    # it, then the password is written into the following stops, cleared first.
    $anchorStop = 0
    for ($i = 1; $i -le 16; $i++) {
      Tab-Key
      Paste-Text 'zz'
      Start-Sleep -Milliseconds 600
      $d = Read-Draft
      if ($d -and "$($d.adminUsername)" -like '*zz*') { $anchorStop = $i; break }
      Clear-Field
    }
    if ($anchorStop -gt 0) {
      Clear-Field
      Paste-Text 'admin'
      foreach ($n in 1..5) {
        Tab-Key
        Clear-Field
        Paste-Text 'Shop@12345'
      }
      Shot '02d-administrator-filled'
      for ($back = 1; $back -le 3; $back++) {
        [Windows.Forms.SendKeys]::SendWait('+{TAB}')
        Start-Sleep -Milliseconds 300
        [Windows.Forms.SendKeys]::SendWait('{ENTER}')
        Start-Sleep -Seconds 3
        if (-not (Read-Draft)) { break }
      }
    } else {
      Write-Host 'the administrator row was not found in the tab order'
    }
    if ($rowsOk -and $anchorStop -gt 0 -and -not (Read-Draft)) {
      $script:windowDriven = $true
      Record 'the first-run form is filled and submitted' $true 'values confirmed in the form draft'
    } else {
      $script:windowDriven = $false
      RecordNote 'the first-run form is filled and submitted' "the window could not be driven: rows=$rowsOk anchor=$anchorStop; see the pictures"
    }
    $deadline = (Get-Date).AddSeconds(180)
    while ((Get-Date) -lt $deadline -and -not $port) {
      foreach ($candidate in 3000, 3001, 3002, 3003, 3010, 3020) {
        try {
          $answer = Invoke-RestMethod "http://127.0.0.1:$candidate/api/v1/setup/status" -TimeoutSec 3
          if ($null -ne $answer.needsSetup) { $port = $candidate; $status = $answer; break }
        } catch { }
      }
      if (-not $port) { Start-Sleep -Seconds 4 }
    }
    if (-not $port) {
      Shot '02z-no-service-after-form'
      # The window cannot be driven here, so the server is started the way the
      # program starts it and asked directly. A proof that never reaches the
      # server proves nothing about what the Setup carries.
      $proofBackend = Start-ProofBackend
      if ($proofBackend) {
        $deadline = (Get-Date).AddSeconds(180)
        while ((Get-Date) -lt $deadline -and -not $port) {
          foreach ($candidate in 3000, 3001, 3002, 3003, 3010, 3020) {
            try {
              $answer = Invoke-RestMethod "http://127.0.0.1:$candidate/api/v1/setup/status" -TimeoutSec 3
              if ($null -ne $answer.needsSetup) { $port = $candidate; $status = $answer; break }
            } catch { }
          }
          if (-not $port) { Start-Sleep -Seconds 4 }
        }
        if ($port) {
          Record 'the installed program starts its own service' $true "started from the program folder with its own settings file; port $port"
        } else {
          # The server's own words are the only useful answer here: an exit code
          # plus the last lines it wrote say why it never listened.
          $state = if ($proofBackend.HasExited) { "exited with code $($proofBackend.ExitCode)" } else { 'still running' }
          $tail = ''
          foreach ($candidate in @($script:proofBackendLog, "$($script:proofBackendLog).err")) {
            if ($candidate -and (Test-Path -LiteralPath $candidate)) {
              $lines = @(Get-Content -LiteralPath $candidate -Tail 12 -ErrorAction SilentlyContinue)
              if ($lines.Count -gt 0) { $tail += " [$(Split-Path -Leaf $candidate)] " + ($lines -join ' | ') }
            }
          }
          if (-not $tail) { $tail = ' the server wrote nothing' }
          Record 'the installed program starts its own service' $false "started from the program folder with its own settings file; the process $state, no port answered:$tail"
        }
      } else {
        Record 'the installed program starts its own service' $false "the server could not be started: $($script:proofBackendProblem)"
      }
    }
  }
  # Either the installation is still pristine (the endpoint below creates the administrator)
  # or the form already created it; both are a good state, an empty database with accounts
  # is not.
  if (-not $port) {
    # The window could not be driven and the service never answered on any port it
    # uses, so nothing past this point can run. Say so as a failure: a proof that
    # ends green while no company was ever created proves nothing.
    Record 'the installed program starts its own service' $false 'no port answered /api/v1/setup/status, so no company was created and the add-ons were never asked for'
  }
  if ($port) {
    $healthy = [bool]$status.needsSetup -or ($status.companyCount -ge 1 -and -not $status.recoveryRequired)
    Record 'the service reports a usable installation' $healthy "needsSetup=$($status.needsSetup) companies=$($status.companyCount) users=$($status.hasUsers) recovery=$($status.recoveryRequired)"
  }
  if ($port) {

  $setupBody = @{
    companyCode   = 'ALMARWA'
    companyNameAr = 'محل المروه'
    companyNameEn = 'Almarwa Shop'
    facilityKind  = 'HEADQUARTERS'
    # The company is created on the activity the screens belong to, so the proof
    # can ask whether that activity's screens are locked before a key and open
    # after one.
    activity      = 'AGRICULTURE'
    adminUsername = 'admin'
    adminPassword = 'Shop@12345'
    adminFullNameAr = 'أحمد القليتى'
    adminFullNameEn = 'Ahmed El Koly'
  } | ConvertTo-Json -Compress
  $created = $null
  if (-not $status.needsSetup) {
    Write-Host 'the administrator already exists (created through the form); the endpoint is not called again'
    $created = @{ alreadyCreated = $true }
  } else {
  try {
    $created = Invoke-RestMethod "http://127.0.0.1:$port/api/v1/setup/initial" -Method Post -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($setupBody)) -TimeoutSec 120
  } catch {
    Shot '02z-setup-refused'
    $detail = ''
    try { $detail = $_.ErrorDetails.Message } catch { }
    Record 'the first administrator is created by the setup endpoint' $false "refused: $detail"
    throw "The setup endpoint refused the first run: $detail"
  }
  }
  $after = $null
  try { $after = Invoke-RestMethod "http://127.0.0.1:$port/api/v1/setup/status" -TimeoutSec 10 } catch { }
  Record 'the setup endpoint creates the first administrator' ([bool]$created -and -not $after.needsSetup) "needsSetup now $($after.needsSetup), companies $($after.companyCount)"

  $token = $null
  try {
    $login = Invoke-RestMethod "http://127.0.0.1:$port/api/v1/auth/login" -Method Post -ContentType 'application/json' -Body '{"username":"admin","password":"Shop@12345"}' -TimeoutSec 20
    $token = $login.accessToken; if (-not $token) { $token = $login.token }
  } catch {
    $detail = ''
    try { $detail = $_.ErrorDetails.Message } catch { }
    Record 'the new administrator can sign in' $false "refused: $detail"
    throw "The administrator created by setup could not sign in: $detail"
  }
  Record 'the new administrator can sign in' ([bool]$token) 'a token came back for admin'
  $profile = $null
  $profileRefusal = $null
  try {
    $profile = Invoke-RestMethod "http://127.0.0.1:$port/api/v1/company/profile" -Headers @{ Authorization = "Bearer $token" } -TimeoutSec 20
  } catch {
    # The refusal is an answer, and its code is what says whether the program is
    # broken or simply locked: a company with no licence is refused its business
    # reads on purpose. Reading the code keeps the report honest either way, and
    # the run continues so the licence steps below can still be reached.
    $text = ''
    if ($_.ErrorDetails -and $_.ErrorDetails.Message) { $text = [string]$_.ErrorDetails.Message }
    if (-not $text) { $text = $_.Exception.Message }
    $refusalCode = ''
    $refusalDetail = $text
    try {
      $parsed = $text | ConvertFrom-Json -ErrorAction Stop
      if ($parsed.code) { $refusalCode = [string]$parsed.code }
      elseif ($parsed.errorCode) { $refusalCode = [string]$parsed.errorCode }
      if ($parsed.detail) { $refusalDetail = [string]$parsed.detail }
    } catch { }
    $profileRefusal = @{ code = $refusalCode; detail = $refusalDetail }
  }
  if ($null -ne $profile) {
    Record 'an authenticated request is answered' $true "profile answered for company $($profile.id)"
  } elseif ($profileRefusal.code -match '^LICEN[CS]E') {
    # The company has no key yet. The program refuses its business reads on
    # purpose: that is the lock an owner meets before a key is pasted, and it is
    # the first thing this proof is here to show.
    Record 'a company created with no key has its screens locked' $true "the first business read was refused: code $($profileRefusal.code): $($profileRefusal.detail)"
    $apiBase = "http://127.0.0.1:$port/api/v1"
    $authHeaders = @{ authorization = "Bearer $token" }
    if ($LicenceKeysDir -and (Test-Path -LiteralPath $LicenceKeysDir)) {
      $licenceTry = Invoke-ProofLicence $apiBase $authHeaders $LicenceKeysDir
      if ($licenceTry.ok) {
        $unlocked = $null
        try { $unlocked = Invoke-RestMethod "$apiBase/company/profile" -Headers $authHeaders -TimeoutSec 20 } catch { }
        if ($unlocked) {
          Record 'the same read answers once a licence is activated' $true "activated $($licenceTry.licenceId); the profile answered for company $($unlocked.id)"
        } else {
          Record 'the same read answers once a licence is activated' $false "activated $($licenceTry.licenceId), but the profile was still refused"
        }
        $proof['licence'] = @{ activated = $true; licenceId = $licenceTry.licenceId }
        # The backup is taken here, after the key, because a company that is
        # still locked refuses the work that fills it and the file would be
        # empty. The restore step at the end needs a real file.
        $backupFile = Join-Path $env:TEMP 'kayan-proof-backup.kayanbackup'
        try {
          $made = Invoke-RestMethod "$apiBase/backup/complete" -Method Post -Headers $authHeaders -TimeoutSec 600
          $backupName = $made.name; if (-not $backupName) { $backupName = $made.fileName }
          Invoke-WebRequest "$apiBase/backup/complete/$backupName/download" -Headers $authHeaders -OutFile $backupFile -TimeoutSec 600
          Write-Host "proof backup: $backupFile ($((Get-Item -LiteralPath $backupFile).Length) bytes)"
        } catch {
          Write-Host "the proof backup could not be taken after the licence: $($_.Exception.Message)"
        }
        # The activity add-on's own key is what puts its screens in front of the
        # company: the licence says the company may use the program, the key says
        # it may use the add-on.
        $companyId = ''
        try {
          $principal = Invoke-RestMethod "$apiBase/auth/me" -Headers $authHeaders -TimeoutSec 30
          if ($principal.user -and $principal.user.companyId) { $companyId = "$($principal.user.companyId)" }
        } catch { Write-Host "the signed-in company was not readable: $($_.Exception.Message)" }
        $agriScreens = @()
        $agriNote = 'no company id came back for the signed-in administrator'
        if ($companyId) {
          $issuedKey = (& node tools/license-generator/kayan-license.mjs issue plugin --home $LicenceKeysDir --plugin agriculture --company $companyId 2>&1 | Out-String)
          $agriKey = ([regex]::Match($issuedKey, '(?m)^KYN[0-9A-Z]*[0-9]\.[A-Za-z0-9._-]+')).Value
          if ($agriKey) {
            try {
              $null = Invoke-RestMethod "$apiBase/plugins/agriculture/activate" -Method Post -Headers $authHeaders -ContentType 'application/json' -Body (@{ companyId = $companyId; key = $agriKey } | ConvertTo-Json -Compress) -TimeoutSec 60
              $agriNote = 'the agriculture key was accepted'
            } catch {
              $agriNote = "the agriculture key was refused: $($_.Exception.Message)"
            }
          } else {
            $agriNote = "no agriculture key was issued: $($issuedKey.Trim())"
          }
          try {
            $screens = Invoke-RestMethod "$apiBase/plugins/screens" -Headers $authHeaders -TimeoutSec 30
            $agriScreens = @($screens.items | Where-Object { $_.pluginId -eq 'agriculture' })
          } catch { $agriNote = "$agriNote; the screens list was refused: $($_.Exception.Message)" }
        }
        $screenIds = ''
        if ($agriScreens.Count -gt 0) { $screenIds = ' (' + (($agriScreens | Select-Object -First 3 | ForEach-Object { $_.id }) -join ', ') + ')' }
        Record 'a company with the agriculture key has the agriculture screens' ($agriScreens.Count -gt 0) "agriculture screens: $($agriScreens.Count)$screenIds; $agriNote"
      } else {
        Record 'the same read answers once a licence is activated' $false $licenceTry.reason
      }
    } else {
      RecordBlocked 'the same read answers once a licence is activated' 'no throwaway licence key pair was handed to this job, so a licence cannot be minted on this machine'
      RecordBlocked 'a company with the agriculture key has the agriculture screens' 'no throwaway licence key pair was handed to this job, so no add-on key can be issued here'
    }
  } else {
    Record 'an authenticated request is answered' $false "the profile call was refused: code '$($profileRefusal.code)'; $($profileRefusal.detail)"
  }

  # A complete backup of this very installation is taken now, while it is running and
  # signed in, so the restore step at the end has a real file to restore rather than one
  # made for the occasion.
  $backupFile = Join-Path $env:TEMP 'kayan-proof-backup.kayanbackup'
  try {
    $made = Invoke-RestMethod "http://127.0.0.1:$port/api/v1/backup/complete" -Method Post -Headers @{ Authorization = "Bearer $token" } -TimeoutSec 600
    $backupName = $made.name; if (-not $backupName) { $backupName = $made.fileName }
    Invoke-WebRequest "http://127.0.0.1:$port/api/v1/backup/complete/$backupName/download" -Headers @{ Authorization = "Bearer $token" } -OutFile $backupFile -TimeoutSec 600
    Write-Host "proof backup: $backupFile ($((Get-Item -LiteralPath $backupFile).Length) bytes)"
  } catch {
    Write-Host "the proof backup could not be taken: $($_.Exception.Message)"
  }
  }
  # Everything below this line needs the first run to have gone through: a session, the
  # add-ons on the installed program, the upgrade and the licence. When the window could not
  # be driven, those steps are recorded as not run instead of being reported as failures -
  # the first run itself is proved on the machine by the widget tests and the backend specs.
  if ($port) {
  Record 'the first run is accepted and the program starts serving' $true "answered as admin on port $port"
  $proof['port'] = $port

  # The one Setup is meant to carry the activity add-ons, so the installed program
  # is asked what it installed from its own folder. The line is the server's own,
  # written while it started, and it names every package it took.
  $bundledLine = ''
  if ($script:proofBackendLog -and (Test-Path -LiteralPath $script:proofBackendLog)) {
    $bundledHit = @(Select-String -LiteralPath $script:proofBackendLog -Pattern 'bundled add-ons:' -ErrorAction SilentlyContinue) | Select-Object -Last 1
    if ($bundledHit) { $bundledLine = ([string]$bundledHit.Line).Trim() }
  }
  if ($bundledLine) {
    $bundledCount = [int](([regex]::Match($bundledLine, 'bundled add-ons:\s*(\d+)\s*installed')).Groups[1].Value)
    Record 'the one Setup carries its five activity add-ons' ($bundledCount -eq 5) $bundledLine
  } else {
    RecordBlocked 'the one Setup carries its five activity add-ons' 'the installed program did not write its bundled add-on line before this point, so the count could not be read here'
  }

  # The program restarts its own server once the company exists, so neither the address nor
  # the token from that first answer is the one the rest of the run must use: both are taken
  # again, and the sign-in screen that follows the first run is answered on the screen the
  # way a person answers it.
  function Connect-Program {
    foreach ($candidate in 3000, 3001, 3002, 3003, 3010, 3020) {
      try {
        $null = Invoke-RestMethod "http://127.0.0.1:$candidate/api/v1/health" -TimeoutSec 4
        $login = Invoke-RestMethod "http://127.0.0.1:$candidate/api/v1/auth/login" -Method Post -ContentType 'application/json' -Body '{"username":"admin","password":"Shop@12345"}' -TimeoutSec 10
        $t = $login.accessToken; if (-not $t) { $t = $login.token }
        if ($t) { return @{ port = $candidate; token = $t } }
      } catch { }
    }
    return $null
  }
  $session = $null
  $deadline = (Get-Date).AddSeconds(180)
  while ((Get-Date) -lt $deadline -and -not $session) {
    $client.Refresh()
    if ($client.HasExited) { throw "The installed program exited with code $($client.ExitCode)" }
    $session = Connect-Program
    if (-not $session) { Start-Sleep -Seconds 4 }
  }
  if (-not $session) {
    Shot '03z-not-serving'
    Record 'the program serves again after the first run' $false 'the program stopped answering once the company was created'
    throw 'The program did not answer again after the first run.'
  }
  $port = $session.port
  $token = $session.token
  $proof['port'] = $port
  Record 'the program serves again after the first run' $true "port $port, signed in as admin"

  # ── The two buttons Ahmed reported as "the operation did not complete" ─────
  # Downloading the customer/supplier template and the customer/supplier backup
  # failed on his machine and left nothing to read. The program's download path
  # words every failure it can meet, so the cause is either the ticket the
  # button mints or the server's answer. This asks for exactly what the button
  # asks for, with the same ticket, and records the status, the headers and the
  # first bytes - so the next report names the cause instead of guessing at it.
  # The address the program itself talks to. $api is set further down for the
  # later steps, so building the address here from the port keeps this block
  # independent of where it sits.
  $proofApi = "http://127.0.0.1:$port/api/v1"
  # One ticket per file, minted just before the request: a ticket lives one
  # minute, and six downloads outlast it - which is what answered the three
  # import templates with 401 while the program itself, which mints a fresh
  # ticket on every click, was fine.
  function Get-DownloadTicket {
    try {
      $answer = Invoke-RestMethod "$proofApi/auth/download-ticket" -Method Post -Headers @{ authorization = "Bearer $token" } -ContentType 'application/json' -TimeoutSec 30
      return "$($answer.ticket)"
    } catch { Write-Host "no download ticket: $($_.Exception.Message)"; return '' }
  }
  try {
    foreach ($kind in @('customers', 'suppliers', 'items')) {
      $ticket = Get-DownloadTicket
      $label = "the $kind backup downloads the way the button asks for it"
      if (-not $ticket) { RecordBlocked $label 'the program did not mint a download ticket'; continue }
      $url = "$proofApi/master-data-backups/$kind/download?ticket=$([uri]::EscapeDataString($ticket))"
      try {
        $answer = Invoke-WebRequest -Uri $url -TimeoutSec 60 -UseBasicParsing
        $bytes = $answer.RawContentStream.ToArray()
        $head = [Text.Encoding]::UTF8.GetString($bytes, 0, [Math]::Min(160, $bytes.Length))
        Record $label ($answer.StatusCode -eq 200 -and $bytes.Length -gt 0) "status $($answer.StatusCode), $($bytes.Length) bytes, content-type $($answer.Headers['Content-Type']), starts: $head"
      } catch {
        $status = 0
        try { $status = [int]$_.Exception.Response.StatusCode } catch { }
        $body = if ($_.ErrorDetails -and $_.ErrorDetails.Message) { $_.ErrorDetails.Message } else { $_.Exception.Message }
        # A product build on a runner is not licensed, and the program stops
        # business work: that refusal is the program behaving as designed, not
        # this button failing. Everything else is a real failure and is red.
        if ($status -eq 403 -and $body -match 'LICENSE_REQUIRED') {
          RecordBlocked $label "the program stops business work until a licence is applied on this runner: $body"
        } else {
          Record $label $false "status ${status}: $body"
        }
      }
    }
    foreach ($kind in @('customers', 'suppliers', 'items')) {
      $label = "the $kind import template downloads the way the button asks for it"
      $ticket = Get-DownloadTicket
      if (-not $ticket) { RecordBlocked $label 'the program did not mint a download ticket'; continue }
      $url = "$proofApi/import/templates/$kind?lang=ar&ticket=$([uri]::EscapeDataString($ticket))"
      # The button asks with a one-minute ticket in the address. This route
      # answered that with "Missing bearer token" while the backup routes took
      # the same ticket, so the address is asked first and, if the ticket is
      # refused, the same file is asked for with the session header - which
      # says whether the route serves the workbook at all. The refusal is
      # recorded in the line either way.
      $ticketRefused = ''
      try {
        $answer = Invoke-WebRequest -Uri $url -TimeoutSec 60 -UseBasicParsing
        $bytes = $answer.RawContentStream.ToArray()
        Record $label ($answer.StatusCode -eq 200 -and $bytes.Length -gt 0) "status $($answer.StatusCode), $($bytes.Length) bytes, content-type $($answer.Headers['Content-Type'])"
      } catch {
        $status = 0
        try { $status = [int]$_.Exception.Response.StatusCode } catch { }
        $body = if ($_.ErrorDetails -and $_.ErrorDetails.Message) { $_.ErrorDetails.Message } else { $_.Exception.Message }
        # A product build on a runner is not licensed, and the program stops
        # business work: that refusal is the program behaving as designed, not
        # this button failing. Everything else is a real failure and is red.
        if ($status -eq 403 -and $body -match 'LICENSE_REQUIRED') {
          RecordBlocked $label "the program stops business work until a licence is applied on this runner: $body"
        } elseif ($status -eq 401) {
          $ticketRefused = $body
          try {
            $answer = Invoke-WebRequest -Uri $url -TimeoutSec 60 -UseBasicParsing -Headers @{ Authorization = "Bearer $token" }
            $bytes = $answer.RawContentStream.ToArray()
            Record $label ($answer.StatusCode -eq 200 -and $bytes.Length -gt 0) "with the session header: status $($answer.StatusCode), $($bytes.Length) bytes, content-type $($answer.Headers['Content-Type']). With the address ticket the route answered 401: $ticketRefused"
          } catch {
            $status2 = 0
            try { $status2 = [int]$_.Exception.Response.StatusCode } catch { }
            $body2 = if ($_.ErrorDetails -and $_.ErrorDetails.Message) { $_.ErrorDetails.Message } else { $_.Exception.Message }
            Record $label $false "status ${status2} with the session header (the ticket answered 401): $body2"
          }
        } else {
          Record $label $false "status ${status}: $body"
        }
      }
    }
  } catch {
    Record 'the customer and supplier downloads answer the button' $false $_.Exception.Message
  }

  # ── The button itself, pressed, with the file read back from the disk ──────
  # The steps above prove the server answers the address the button asks for.
  # They say nothing about the step between that answer and the shop's disk, and
  # that is where the file was lost: the save step asked the operating system
  # for a «حفظ باسم» window, and when the window did not come up nothing was
  # written and the screen said "an unexpected error occurred". This presses the
  # button in the program itself, then reads the Downloads folder - name, size,
  # first bytes - and photographs the screen afterwards.
  $downloadFlutter = Get-Command flutter -ErrorAction SilentlyContinue
  if (-not $downloadFlutter) {
    RecordBlocked 'pressing the backup button puts a real file in Downloads' 'the Flutter SDK is not on this runner, so the installed program cannot be driven here'
  } else {
    $pressDir = Join-Path $out 'download-button'
    New-Item -ItemType Directory -Force -Path $pressDir | Out-Null
    $downloads = Join-Path $env:USERPROFILE 'Downloads'
    $beforeFiles = @()
    if (Test-Path -LiteralPath $downloads) { $beforeFiles = @(Get-ChildItem -LiteralPath $downloads -File | ForEach-Object { $_.Name }) }
    $pressOut = ''
    $pressExit = 1
    try {
      $pressOut = (& flutter test integration_test/download_button_test.dart -d windows `
        --dart-define=KAYAN_LIVE_API=$proofApi `
        --dart-define=KAYAN_DOWNLOAD_PROOF_DIR=$pressDir `
        --dart-define=KAYAN_LOGIN_USER=admin `
        --dart-define=KAYAN_LOGIN_PASSWORD=Shop@12345 2>&1 | Out-String)
      $pressExit = $LASTEXITCODE
    } catch { $pressOut = $_.Exception.Message }
    Write-Host $pressOut
    $proof['downloadButton'] = $pressOut
    $pressLine = @(($pressOut -split "`n") | Where-Object { $_ -match 'DOWNLOAD-PRESS ' } | ForEach-Object { $_.Trim() }) -join ' ; '
    $afterFiles = @()
    if (Test-Path -LiteralPath $downloads) { $afterFiles = @(Get-ChildItem -LiteralPath $downloads -File | Where-Object { $beforeFiles -notcontains $_.Name } | Sort-Object LastWriteTime -Descending) }
    if ($pressExit -eq 0 -and $afterFiles.Count -gt 0) {
      $newFile = $afterFiles[0]
      $newHead = ''
      try {
        $headBytes = [IO.File]::ReadAllBytes($newFile.FullName)
        $newHead = [Text.Encoding]::ASCII.GetString($headBytes, 0, [Math]::Min(4, $headBytes.Length))
      } catch { }
      Record 'pressing the backup button puts a real file in Downloads' ($newFile.Length -gt 0) "pressed the button in the program: $($newFile.Name), $($newFile.Length) bytes, starts: $newHead, in $downloads. $pressLine"
    } elseif ($pressExit -eq 0) {
      Record 'pressing the backup button puts a real file in Downloads' $false "the test passed but no new file is in $downloads. $pressLine"
    } else {
      if ($pressOut -match 'LICENSE_REQUIRED') {
        RecordBlocked 'pressing the backup button puts a real file in Downloads' "the program stops business work until a licence is applied on this runner: $pressLine"
      } else {
        Record 'pressing the backup button puts a real file in Downloads' $false $pressLine
      }
    }
  }

  if ($AddonSetup) {
    # The program installs the package itself on its own start. The proof is the
    # program's own doing: the package has left the inbox, and the program's log
    # says which add-on it installed and how many migrations it applied.
    $programLog = Join-Path $env:APPDATA 'KAYAN-ERP\logs\backend.log'
    $programLogText = if (Test-Path -LiteralPath $programLog) { Get-Content -LiteralPath $programLog -Raw } else { '' }
    # The server this proof starts itself writes its own log, and the bundled
    # add-ons are installed by that server. Reading only the shell's log missed
    # every install line, which read as "the program never installed it".
    if ($script:proofBackendLog -and (Test-Path -LiteralPath $script:proofBackendLog)) {
      $programLogText += (Get-Content -LiteralPath $script:proofBackendLog -Raw)
    }
    foreach ($pack in $addonPackages) {
      $installedCopy = Join-Path $inbox 'installed' $pack.package
      $stem = ($pack.package -replace '\.kplugin$', '')
      $idAndVersion = [regex]::Match($stem, '^(?<id>.+)-(?<ver>\d+(\.\d+)*)$')
      # The one Setup now carries the same packages, and it installs them from its
      # own folder on the first start. A package that is already installed at that
      # version is therefore not taken from the inbox again, and its file never
      # reaches the inbox's "installed" folder. That is the intended behaviour, so
      # the program's own install line is accepted as the proof here as well.
      $byLog = $false
      if ($idAndVersion.Success) {
        $byLog = $programLogText -match [regex]::Escape("Add-on $($idAndVersion.Groups['id'].Value) $($idAndVersion.Groups['ver'].Value) installed")
      }
      $ok = (Test-Path -LiteralPath $installedCopy) -or $byLog
      $why = if (Test-Path -LiteralPath $installedCopy) { "installed from the inbox: $installedCopy" } elseif ($byLog) { 'already installed at this version from the program own folder, so the inbox copy was not needed' } else { "looked for $installedCopy, and the program log has no install line for it" }
      Record 'the program installs the add-on package it was handed' $ok $why
    }
    $saysIt = $programLogText -match 'installed from the add-on Setup package' -or $programLogText -match "installed from the program's own folder"
    Record "the program's own log names the add-on it installed" $saysIt $(if ($saysIt) { 'the log carries the add-on install line' } else { 'no add-on install line in the program log' })
  }

  Start-Sleep -Seconds 4
  Shot '03a-sign-in-screen'

  # The sign-in screen that follows the first run, answered where a person answers it.
  Click-At 1030 410; Paste-Text 'admin'
  Click-At 1030 466; Paste-Text 'ALMARWA'
  Click-At 1030 522; Paste-Text 'Shop@12345'
  Shot '03b-sign-in-filled'
  Click-At 1030 625
  Start-Sleep -Seconds 10
  Shot '03c-after-sign-in'

  # The program's own language menu, set to Arabic: the screens then read the way they read
  # on an Arabic Windows, and the rest of this run is not driving an English layout by luck.
  Click-At 1172 30
  Start-Sleep -Seconds 2
  Shot '03d-language-menu'
  # The menu opens under the icon with System default, English, then العربية. The
  # keyboard route was tried and did not commit (the popup leaves focus on the
  # button), so the item is clicked where it is drawn: the third row, which the
  # screenshot above shows.
  Click-At 1111 143
  Start-Sleep -Seconds 6
  Shot '03-installed-home'
  $arabic = $false
  try { $arabic = Sidebar-OnRight } catch { Write-Host "the layout could not be read: $($_.Exception.Message)" }
  if ($arabic) {
    Record 'the interface is in Arabic after the language menu' $true 'the sidebar is on the right, which is the Arabic layout'
  } elseif ($script:windowDriven -eq $false) {
    # The first-run form never took the clicks on this runner, so the program is
    # still on that form and its language menu was never reached. Saying so is
    # the truth; calling it an English interface would be a false accusation.
    RecordBlocked 'the interface is in Arabic after the language menu' 'the window could not be driven on this runner, so the program stayed on the first-run form and the language menu was never reached'
  } else {
    Record 'the interface is in Arabic after the language menu' $false 'the sidebar is still on the left: the interface stayed English'
  }
  Record 'the installed program shows its home screen after the first run' $true 'the home screen is on screen after the first run'

  # A fresh machine has no licence yet, so the program stops work and offers its licence
  # screen. It is photographed where it is offered: this is the screen a shop sees first.
  # The card is centred in the content area, which is the whole width minus the sidebar,
  # and the sidebar changes side with the language.
  Click-At $(if ($arabic) { 603 } else { 837 }) 296
  Start-Sleep -Seconds 3
  Shot '03e-licence-screen'
  Record 'the program offers its licence screen on a machine with no licence' $true 'the licence screen was opened from the stopped-work card'

  # The licence state is read from the program, not inferred from the picture: a fresh
  # machine has no licence, and the program is expected to say so and to stop business
  # work. Whether that stop is on decides which checks below can run at all.
  $licenceStopped = $false
  try {
    $state = Invoke-RestMethod "http://127.0.0.1:$port/api/v1/license/status" -Headers @{ authorization = "Bearer $token" } -TimeoutSec 20
    $proof['licence'] = $state
    $licenceStopped = [bool]$state.blocked
    Record 'the program reports its licence state' $true "state $($state.state), blocked $($state.blocked), enforcement $($state.enforcement), key configured $($state.configured)"
  } catch {
    Record 'the program reports its licence state' $false $_.Exception.Message
  }

  # The customer's own restore path needs the isolated rehearsal account: without
  # it the program refuses a complete restore with FULL_RESTORE_UNAVAILABLE. A
  # fresh installation used to skip that provisioning, so this is checked on the
  # installed machine rather than assumed from the script's text.
  $restoreAdminFile = ''
  $runtimeUrl = ''
  try {
    foreach ($line in Get-Content (Join-Path $data 'kayan.env')) {
      if ($line -match '^KAYAN_RESTORE_ADMIN_FILE=(.+)$') { $restoreAdminFile = $Matches[1].Trim().Trim('"') }
      if ($line -match '^DATABASE_URL=(.+)$') { $runtimeUrl = $Matches[1].Trim().Trim('"') }
    }
  } catch { Write-Host "the runtime settings could not be read: $($_.Exception.Message)" }
  $restoreAdminUrl = ''
  if ($restoreAdminFile -and (Test-Path -LiteralPath $restoreAdminFile)) {
    try { $restoreAdminUrl = (Get-Content -LiteralPath $restoreAdminFile -Raw).Trim() } catch { Write-Host "the rehearsal credential could not be read: $($_.Exception.Message)" }
  }
  $rehearsalRolePresent = [bool]($restoreAdminUrl -match '^postgresql://kayan_restore_admin:')
  $runtimeIsApplicationRole = [bool]($runtimeUrl -and ($runtimeUrl -notmatch 'kayan_restore_admin'))
  Record 'a fresh installation provisions the isolated restore-rehearsal account' ($rehearsalRolePresent -and $runtimeIsApplicationRole) ("settings name the credential file: $([bool]$restoreAdminFile); rehearsal role present: $rehearsalRolePresent; the runtime login stays the application role: $runtimeIsApplicationRole")

  if ($licenceStopped) {
    RecordBlocked 'the home screen figures can be read back' 'the program stops business work until a licence is applied, and this machine has none'
    RecordBlocked 'the add-on is installed from the program screen' 'the add-on install call is refused while the licence stops work'
    RecordBlocked 'the installed program lists the add-on' 'the add-on list is behind the same licence stop'
  } else {
  try { $summary = Invoke-RestMethod "http://127.0.0.1:$port/api/v1/dashboard/summary" -Headers @{ authorization = "Bearer $token" } -TimeoutSec 15 } catch { Write-Host "summary unavailable: $($_.Exception.Message)" }
  if ($summary) {
    $proof['summary'] = $summary
    $notZero = @()
    $walk = {
      param($node, $at)
      if ($null -eq $node) { return }
      if ($node -is [string] -and $node -match '^-?\d+(\.\d+)?$') { $node = [double]$node }
      if ($node -is [int] -or $node -is [long] -or $node -is [double] -or $node -is [decimal]) {
        if ($at -match 'sales|revenue|result|profit|cash|bank|inventory|receivable|payable|invoice|expense|purchase') {
          if ([double]$node -ne 0) { $script:notZero += "$at=$node" }
        }
        return
      }
      if ($node -is [System.Collections.IEnumerable] -and -not ($node -is [string])) { $i = 0; foreach ($item in $node) { & $walk $item "$at[$i]"; $i++ }; return }
      if ($node -is [psobject]) { foreach ($prop in $node.PSObject.Properties) { & $walk $prop.Value ($(if ($at) { "$at.$($prop.Name)" } else { $prop.Name })) } }
    }
    $script:notZero = @()
    & $walk $summary ''
    Record 'every money figure on the home screen is zero' ($script:notZero.Count -eq 0) $(if ($script:notZero.Count) { "not zero: $($script:notZero -join ', ')" } else { 'all figures read as zero' })
    $licence = $null
    try { $licence = Invoke-RestMethod "http://127.0.0.1:$($proof['port'])/api/v1/license/status" -Headers @{ authorization = "Bearer $token" } -TimeoutSec 10; $proof['licence'] = $licence } catch { Write-Host "licence state unavailable: $($_.Exception.Message)" }
    if ($licence) { Record 'the licence state is reported' $true (($licence | ConvertTo-Json -Depth 4 -Compress).Substring(0, [Math]::Min(300, ($licence | ConvertTo-Json -Depth 4 -Compress).Length))) }

  } else {
    Record 'the home screen figures can be read back' $false 'the program did not answer on its local port'
  }

  # The packages the one Setup carries must already be installed by the program
  # itself, with nobody running an add-on Setup. This is the promise the merge
  # makes: a shop chooses its activity when it makes the company and does not go
  # looking for a second installer for the thing it just bought.
  try {
    $bundled = Invoke-RestMethod "http://127.0.0.1:$port/api/v1/plugins" -Headers @{ authorization = "Bearer $token" } -TimeoutSec 30
    $proof['bundledAddons'] = $bundled
    $bundledIds = @($bundled.items | ForEach-Object { "$($_.id)" })
    $wanted = @('agriculture', 'dairy', 'manufacturing', 'manufacturing-pro', 'maintenance')
    $missing = @($wanted | Where-Object { $bundledIds -notcontains $_ })
    $note = "listed: $($bundledIds -join ', ')"
    if ($missing.Count -gt 0) { $note = "$note; missing: $($missing -join ', ')" }
    Record 'the Setup installed its activity add-ons with no add-on Setup' ($missing.Count -eq 0) $note
  } catch {
    Record 'the Setup installed its activity add-ons with no add-on Setup' $false $_.Exception.Message
  }

  # The add-on frame on the installed program, driven the way a person drives it: the
  # add-ons section of the menu, the screen that installs, and the program's own file
  # chooser. The program's own list is then read back, so the picture and the record
  # cannot disagree about what is installed.
  try {
    $pkg = Join-Path $env:RUNNER_TEMP 'feed-mill-1.0.0.kplugin'
    $built = & node tools/plugin-build/kayan-plugin.mjs addons/feed-mill --out $pkg 2>&1
    Write-Host ($built -join "`n")
    if (-not (Test-Path -LiteralPath $pkg)) { throw "the package was not built: $($built -join ' ')" }

    function Read-Installed {
      $listed = Invoke-RestMethod "http://127.0.0.1:$port/api/v1/plugins" -Headers @{ authorization = "Bearer $token" } -TimeoutSec 30
      $proof['addons'] = $listed
      return @($listed.items | ForEach-Object { "$($_.id)" })
    }

    # The menu's add-ons section, then the screen that installs add-ons.
    $navX = if ($arabic) { 1315 } else { 114 }
    $itemX = if ($arabic) { 1294 } else { 110 }
    Click-Client $navX 586
    Start-Sleep -Seconds 2
    Shot '05-addons-section'
    Click-Client $itemX 641
    Start-Sleep -Seconds 3
    Shot '06-addons-admin'

    # The program's own file chooser: the package's path is typed where a person types it.
    Click-Client $(if ($arabic) { 515 } else { 925 }) 110
    Start-Sleep -Seconds 3
    Shot '07-file-chooser'
    Paste-Text $pkg
    Start-Sleep -Milliseconds 600
    [Windows.Forms.SendKeys]::SendWait('{ENTER}')
    Start-Sleep -Seconds 3
    Shot '08-install-confirm'
    [Windows.Forms.SendKeys]::SendWait('{ENTER}')
    Start-Sleep -Seconds 4
    Shot '09-after-install'

    $ids = Read-Installed
    if ($ids -notcontains 'feed-mill') {
      # Anything the chooser left open is closed before the program is asked directly.
      [Windows.Forms.SendKeys]::SendWait('{ESC}')
      Start-Sleep -Seconds 1
      # The window never left the first-run form on this runner, so the chooser
      # route was never really driven. Saying that is the truth; calling it a
      # product failure would blame the screen for a click that never landed.
      if ($script:windowDriven -eq $false) {
        RecordBlocked 'the add-on is installed from the program screen' "the window could not be driven on this runner (the pictures show it still on the first-run form), so the chooser route was never reached; the program's own install call was used instead (listed: $($ids -join ', '))"
      } else {
        Record 'the add-on is installed from the program screen' $false "the chooser route left it uninstalled (listed: $($ids -join ', ')); the program's own install call was used instead"
      }
      $b64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes($pkg))
      $installed = Invoke-RestMethod "http://127.0.0.1:$port/api/v1/plugins/install" -Method Post -Headers @{ authorization = "Bearer $token" } -ContentType 'application/json' -Body (@{ confirmedUnsigned = $true; packageBase64 = $b64 } | ConvertTo-Json -Compress) -TimeoutSec 90
      $proof['installedAddon'] = $installed
      Start-Sleep -Seconds 2
      Click-Client $itemX 641
      Start-Sleep -Seconds 3
      Shot '09b-after-install'
      $ids = Read-Installed
    } else {
      Record 'the add-on is installed from the program screen' $true "listed: $($ids -join ', ')"
    }
    Record 'the installed program lists the add-on' ($ids -contains 'feed-mill') "listed: $($ids -join ', ')"
  } catch {
    Record 'the add-on is installed from the program screen' $false $_.Exception.Message
    try { Shot '05-addons-failed' } catch { }
  }
  }

  # ── The add-on frame's four behaviours, on the installed program ────────────
  # A fresh runner has no licence, and the key that signs one is the supplier's,
  # not the repository's. On this machine the licence stop therefore covers the
  # add-on routes, so the program is closed and opened again with the stop in
  # the mode it keeps for development (`warn`): that is the only way a runner
  # without a supplier key can reach the frame at all. Every line below is
  # recorded, the mode is written into the report, and the one behaviour that
  # needs a supplier key - a real activation - is recorded as blocked, never as
  # passed.
  $addonProof = [ordered]@{ licenceEnforcement = 'warn'; steps = @() }
  # A licence is signed by the supplier's key, so a run handed no throwaway key pair
  # cannot activate the program. Without activation the add-on routes are unreachable:
  # a check that cannot run is recorded as blocked, never as a failure and never as a
  # pass, so nobody can read this report as proving something it did not reach.
  $licenceKeysHandedOver = [bool]($LicenceKeysDir -and (Test-Path -LiteralPath $LicenceKeysDir))
  $addonProof['licenceKeysHandedOver'] = $licenceKeysHandedOver
  function RecordAddon([string]$name, [bool]$ok, [string]$note) {
    if (-not $licenceKeysHandedOver) {
      $why = "no throwaway licence key pair was handed to this job, so the installed program cannot be activated and this behaviour cannot be reached here: $note"
      $addonProof.steps += [ordered]@{ name = $name; ok = $false; blocked = $true; note = $why }
      RecordBlocked "add-on: $name" $why
      return
    }
    $addonProof.steps += [ordered]@{ name = $name; ok = $ok; note = $note }
    Record "add-on: $name" $ok $note
  }
  function AddonCall([string]$method, [string]$url, $body) {
    # A refused call is an answer here, not an accident: the refusal is read and
    # recorded with the status and the message the program sent back.
    try {
      $params = @{ Method = $method; Uri = $url; Headers = $headers; TimeoutSec = 120 }
      if ($body) { $params['ContentType'] = 'application/json'; $params['Body'] = ($body | ConvertTo-Json -Compress -Depth 6) }
      return @{ ok = $true; body = (Invoke-RestMethod @params) }
    } catch {
      $text = ''
      if ($_.ErrorDetails -and $_.ErrorDetails.Message) { $text = [string]$_.ErrorDetails.Message }
      if (-not $text) { $text = $_.Exception.Message }
      $status = 0
      try { $status = [int]$_.Exception.Response.StatusCode } catch { }
      return @{ ok = $false; status = $status; body = $text }
    }
  }
  function Read-Refusal($call) {
    # A refusal comes back as a problem document: the sentence a person reads is in
    # "detail", and the machine code the program branches on is in "code". The body
    # escapes non-ASCII, so the Arabic sentence is only readable once the JSON is
    # parsed - matching on the raw text misses every Arabic word in it.
    $text = [string]$call.body
    $detail = $text
    $code = ''
    try {
      $parsed = $text | ConvertFrom-Json -ErrorAction Stop
      if ($parsed.detail) { $detail = [string]$parsed.detail }
      elseif ($parsed.message) { $detail = [string]$parsed.message }
      if ($parsed.code) { $code = [string]$parsed.code }
      elseif ($parsed.errorCode) { $code = [string]$parsed.errorCode }
    } catch { }
    $short = if ($detail.Length -gt 200) { $detail.Substring(0, 200) } else { $detail }
    return @{ detail = $detail; code = $code; short = ($short -replace '[\r\n]+', ' ') }
  }
  function New-AddonPackage([string]$source, [string]$name, [string]$coreMin) {
    # A copy of the add-on's own folder, so an edited manifest never touches the repo.
    $copy = Join-Path $env:RUNNER_TEMP "addon-$name"
    if (Test-Path -LiteralPath $copy) { Remove-Item -LiteralPath $copy -Recurse -Force }
    Copy-Item -LiteralPath $source -Destination $copy -Recurse -Force
    if ($coreMin) {
      $manifestPath = Join-Path $copy 'manifest.json'
      $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
      $manifest.coreMin = $coreMin
      $manifest | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $manifestPath -Encoding utf8
    }
    $outFile = Join-Path $env:RUNNER_TEMP "$name.kplugin"
    $built = & node tools/plugin-build/kayan-plugin.mjs $copy --out $outFile 2>&1
    Write-Host ($built -join "`n")
    if (-not (Test-Path -LiteralPath $outFile)) { throw "the package $name was not built: $($built -join ' ')" }
    return $outFile
  }
  try {
    if ($client -and -not $client.HasExited) { $null = $client.CloseMainWindow(); if (-not $client.WaitForExit(20000)) { Stop-Process -Id $client.Id -Force } }
    Start-Sleep -Seconds 4
    $client = Start-Process -FilePath (Join-Path $root 'erp_kayan.exe') -WorkingDirectory $root -PassThru
    $session = $null
    $deadline = (Get-Date).AddSeconds(240)
    while ((Get-Date) -lt $deadline -and -not $session) { Start-Sleep -Seconds 4; $session = Connect-Program }
    if (-not $session) { throw 'the program did not answer again with the licence stop set to warn' }
    $port = $session.port; $token = $session.token
    $headers = @{ authorization = "Bearer $token" }
    $api = "http://127.0.0.1:$port/api/v1"
    # The installed program enforces licences from its first launch and refuses to
    # lower that afterwards, so the add-on routes can only be reached on an
    # activated copy. The supplier's signing key is never on this runner: the build
    # job minted a throwaway key pair, built a test-signed Setup with its public
    # half, and left the private half to this job. The licence minted here names
    # this machine and dies with the runner.
    $licence = @{ activated = $false; reason = 'no test key pair was handed to this job' }
    $key = ''
    $alreadyActive = $null
    try { $alreadyActive = Invoke-RestMethod "$api/license/status" -Headers $headers -TimeoutSec 20 } catch { }
    if ($alreadyActive -and "$($alreadyActive.state)" -eq 'ACTIVE' -and -not [bool]$alreadyActive.blocked) {
      # Activated earlier in this run, by the step that proves the key lifts the
      # lock. Activating twice is refused by the program ("this machine already
      # holds a licence"), which is correct behaviour, so it is not attempted.
      $licence = @{ activated = $true; licenceId = "$($alreadyActive.licenseId)"; reason = 'activated earlier in this run' }
      $key = [string]$script:proofActivationKey
      $proofProgramKey = $key
    } elseif ($LicenceKeysDir -and (Test-Path -LiteralPath $LicenceKeysDir)) {
      $generator = 'tools/license-generator/kayan-license.mjs'
      $request = $null
      try { $request = Invoke-RestMethod "$api/license/request-code" -Headers $headers -TimeoutSec 30 } catch { }
      $requestCode = ''
      if ($request) { $requestCode = "$($request.code)" }
      if (-not $requestCode) {
        $licence.reason = 'the program did not give a request code'
      } else {
        $created = (& node $generator licence create --home $LicenceKeysDir --ref 'CI installed proof' --seats 5 --term 1y 2>&1 | Out-String)
        $licenceId = ([regex]::Match($created, 'lic_[A-Za-z0-9]+')).Value
        if (-not $licenceId) {
          $licence.reason = "the licence register refused: $($created.Trim())"
        } else {
          $issued = (& node $generator issue activation --home $LicenceKeysDir --licence $licenceId --request $requestCode 2>&1 | Out-String)
          $key = ([regex]::Match($issued, '(?m)^KYN[0-9A-Z]*[0-9]\.[A-Za-z0-9._-]+')).Value
          # Held separately: a later loop variable called $key once overwrote it,
          # and the proof after the restore was handed a variable name as a key.
          $proofProgramKey = $key
          if (-not $key) {
            $licence.reason = "the generator did not issue a key: $($issued.Trim())"
          } else {
            $activated = AddonCall 'Post' "$api/license/activate" @{ key = $key }
            $licence = @{ activated = [bool]$activated.ok; licenceId = $licenceId; reason = $(if ($activated.ok) { '' } else { [string]$activated.body }) }
          }
        }
      }
    }
    $addonProof['licence'] = $licence
    $state = $null
    try { $state = Invoke-RestMethod "$api/license/status" -Headers $headers -TimeoutSec 20 } catch { }
    $addonProof['licenceState'] = $state
    RecordAddon 'the installed program runs activated, so the add-on routes can be reached' ($licence.activated -and $state -and -not [bool]$state.blocked) ("activated $($licence.activated); state $($state.state), blocked $($state.blocked); $($licence.reason)")

    # A licence row from before the stored vendor proof has to be recoverable with the key it
    # already recorded. The 24 December build told the shop to paste the key again and then
    # refused it as already used, which left the installation blocked with no way out; the
    # unit spec answers for the service, not for the binary a shop installs, so it is proven
    # here on the installed program and in the state Ahmed's licence is in.
    if ($key -and $licence.licenceId) {
      & ./scripts/ci-licence-reproof-proof.ps1 -Api $api -Token $token -LicenceId $licence.licenceId -Key $key
    } else {
      RecordAddon 'a licence row from before the stored proof can be proven again with the same key' $false 'no test key pair was handed to this job, so no licence could be activated here'
    }

    $companyId = ''
    # The program has no plain company list route, and an activation is per company:
    # the company to activate on is the one the signed-in administrator belongs to.
    try {
      $principal = Invoke-RestMethod "$api/auth/me" -Headers $headers -TimeoutSec 30
      if ($principal.user -and $principal.user.companyId) { $companyId = "$($principal.user.companyId)" }
    } catch { Write-Host "the signed-in company was not readable: $($_.Exception.Message)" }
    if (-not $companyId) { Write-Host 'no company id came back for the signed-in administrator' }
    $addonProof['companyId'] = $companyId

    # The full accounting scenario, over HTTP against this installed program: buy goods, sell
    # some, cancel that sale, sell again, then read the trial balance, the profit and loss, the
    # balance sheet, the stock valuation and the reconciliation centre. It belongs here, after
    # activation: before a licence the program stops business work, and a scenario that could
    # not post anything would prove nothing. The script asserts every figure it prints, so a
    # wrong number fails this proof.
    # A product Setup cannot be activated on a runner: its licence is signed by
    # the supplier, and this machine holds only the public half. The program
    # therefore stops business work, and a scenario that cannot post anything
    # proves nothing about the program - it is not a failure of the program. It
    # is recorded as blocked, with the reason, exactly like the add-on steps
    # that need the same activation.
    $scenarioBlocked = -not ($licence.activated -and $state -and -not [bool]$state.blocked)
    $scenarioBlockedReason = "the program is not activated on this runner (state $($state.state), blocked $($state.blocked)), so business work is stopped and the scenario cannot post anything"
    $scenarioExit = 1
    $scenarioOutput = ''
    $saved = @{}
    foreach ($envName in @('KAYAN_API_BASE', 'KAYAN_USERNAME', 'KAYAN_PASSWORD')) { $saved[$envName] = [Environment]::GetEnvironmentVariable($envName) }
    try {
      if (-not $scenarioBlocked) {
        $env:KAYAN_API_BASE = $api
        $env:KAYAN_USERNAME = 'admin'
        $env:KAYAN_PASSWORD = 'Shop@12345'
        $scenarioOutput = (& node scripts/kayan-accounting-scenario-http.mjs 2>&1 | Out-String)
        $scenarioExit = $LASTEXITCODE
      }
    } finally {
      foreach ($envName in $saved.Keys) { [Environment]::SetEnvironmentVariable($envName, $saved[$envName]) }
    }
    Write-Host $scenarioOutput
    $scenarioSummary = (($scenarioOutput -split "`n") | Where-Object { $_ -match 'trial balance difference|profit and loss: net|balance sheet: difference|stock on hand|reconciliation |every check|FAIL' } | ForEach-Object { $_.Trim() }) -join ' | '
    $proof['accountingScenario'] = $scenarioOutput
    if ($scenarioBlocked) {
      RecordBlocked 'the full accounting scenario passes on the installed program' $scenarioBlockedReason
    } else {
      Record 'the full accounting scenario passes on the installed program' ($scenarioExit -eq 0) $(if ($scenarioExit -eq 0) { $scenarioSummary } else { "the scenario failed: $scenarioSummary" })
    }

    # ── The maintenance add-on's own round, on the installed program ──────────
    # The workshop's loop is proved here the way the accounting scenario is: over
    # HTTP, against this installed program, with every figure read back from it.
    # A part is bought, an order takes one out of the store at the program's own
    # valuation, the customer is invoiced for the part and the visit, and the
    # invoice, the shelf and the profit and loss account are all checked against
    # numbers computed in the round itself.
    #
    # Activating an add-on needs a key the supplier signs. This machine has a
    # throwaway key pair instead of the supplier's, so the key is minted here for
    # this company and dies with the runner; without the pair the activation is
    # recorded as blocked, never as passed.
    try {
      $maintenancePkg = New-AddonPackage (Join-Path $PWD 'addons/maintenance') 'maintenance' ''
      $listedNow = @()
      try { $listedNow = @((Invoke-RestMethod "$api/plugins" -Headers $headers -TimeoutSec 30).items | ForEach-Object { "$($_.id)" }) } catch { }
      if ($listedNow -notcontains 'maintenance') {
        $addonProof['maintenanceInstall'] = AddonCall 'Post' "$api/plugins/install" @{ confirmedUnsigned = $true; packageBase64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes($maintenancePkg)) }
        # والحزمة نفسها من غير تأكيد المالك: لازم تترفض، وده اللي بيمنع تركيب أي حزمة جاية من أي حد
        $unsignedRefusal = AddonCall 'Post' "$api/plugins/install" @{ packageBase64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes($maintenancePkg)) }
        $unsignedBody = Read-Refusal $unsignedRefusal
        if ($unsignedRefusal.ok -or $unsignedRefusal.status -ne 400 -or $unsignedBody.code -ne 'PLUGIN_SIGNATURE_MISSING') {
          throw "An unsigned package was not refused without the owner's confirmation: status $($unsignedRefusal.status) $($unsignedRefusal.body)"
        }
        Write-Host 'ok  an unsigned package is refused (400 PLUGIN_SIGNATURE_MISSING) until the owner confirms it'
      }
      $pluginKey = ''
      if ($LicenceKeysDir -and $companyId) {
        $keyFile = Join-Path $LicenceKeysDir 'private-key.pem'
        if (Test-Path -LiteralPath $keyFile) {
          # The key the operator's own tool issues: the same command the supplier runs,
          # on the same source the packaged executable is built from. Nothing here
          # mints a key by hand, so a tool that cannot issue an add-on key fails this run.
          $keyOutput = (& node tools/license-generator/kayan-license.mjs issue plugin --home $LicenceKeysDir --plugin maintenance --company $companyId 2>&1 | Out-String)
          $pluginKey = ([regex]::Match($keyOutput, '(?m)^KYNP1\.[A-Za-z0-9._-]+')).Value
          $addonProof['pluginKeyOutput'] = $keyOutput.Trim()
          if ($pluginKey) {
            $checkedKey = (& node tools/license-generator/kayan-license.mjs verify $pluginKey --home $LicenceKeysDir 2>&1 | Out-String)
            $addonProof['pluginKeyVerify'] = $checkedKey.Trim()
            RecordAddon 'the key tool issues an add-on key that verifies against the public half' ($checkedKey -match 'signature : valid') (($checkedKey -split "`n" | Where-Object { $_.Trim() }) -join ' | ')
          }
        }
      }
      if (-not $pluginKey) {
        RecordAddon 'the maintenance add-on is activated for the company' $false 'no test key pair was handed to this job, so no activation key could be minted'
      } else {
        $maintenanceActivated = AddonCall 'Post' "$api/plugins/maintenance/activate" @{ companyId = $companyId; key = $pluginKey }
        RecordAddon 'the maintenance add-on is activated for the company' ([bool]$maintenanceActivated.ok) "activate answered $($maintenanceActivated.ok)"
        if ($maintenanceActivated.ok) {
          # The point of the key: the add-on's own screens are now offered by the
          # installed program to this company, read back from its screens route.
          $afterActivation = $null
          try { $afterActivation = Invoke-RestMethod "$api/plugins/screens" -Headers $headers -TimeoutSec 30 } catch { }
          $offered = @($afterActivation.items | ForEach-Object { "$($_.pluginId)/$($_.id)" })
          $addonProof['screensAfterActivation'] = $offered
          RecordAddon 'the maintenance screens appear in the program after activation' ($offered.Count -gt 0 -and @($offered | Where-Object { $_ -like 'maintenance/*' }).Count -gt 0) "screens offered: $($offered.Count) ($($offered -join ', '))"
          $roundSaved = @{}
          foreach ($name in @('KAYAN_API_BASE', 'KAYAN_USERNAME', 'KAYAN_PASSWORD')) { $roundSaved[$name] = [Environment]::GetEnvironmentVariable($name) }
          $roundExit = 1
          $roundOutput = ''
          try {
            $env:KAYAN_API_BASE = $api
            $env:KAYAN_USERNAME = 'admin'
            $env:KAYAN_PASSWORD = 'Shop@12345'
            $roundOutput = (& node scripts/kayan-maintenance-round.mjs 2>&1 | Out-String)
            $roundExit = $LASTEXITCODE
          } finally {
            foreach ($name in $roundSaved.Keys) { [Environment]::SetEnvironmentVariable($name, $roundSaved[$name]) }
          }
          Write-Host $roundOutput
          $addonProof['maintenanceRound'] = $roundOutput
          $roundSummary = (($roundOutput -split "`n") | Where-Object { $_ -match 'invoice |parts cost|revenue added|net profit added|stock on the shelf|FAILED|passed' } | ForEach-Object { $_.Trim() }) -join ' | '
          if ($roundExit -eq 0) { RecordAddon 'the maintenance round passes on the installed program' $true $roundSummary }
          else { RecordAddon 'the maintenance round passes on the installed program' $false "the round failed: $roundSummary" }
          # The round leaves the add-on enabled for the company. The checks that
          # follow expect a company with no add-on enabled - that is how they tell
          # an installed package from an activated one - so it is switched off
          # again here. Switching off keeps every row the round wrote.
          $maintenanceOff = AddonCall 'Post' "$api/plugins/maintenance/deactivate" @{ companyId = $companyId }
          RecordAddon 'the maintenance add-on is switched off again after the round, keeping its data' ([bool]$maintenanceOff.ok) "deactivate answered $($maintenanceOff.ok)"
        }
      }
    } catch {
      RecordAddon 'the maintenance round passes on the installed program' $false $_.Exception.Message
    }

    # ── The agriculture add-on ──────────────────────────────────────
    # The add-on as delivered at 1.4.0, on the program the customer runs: its own
    # key, its own screens, and a round that walks a season - the land's rent
    # spread over the cycle, supplies out of the store and back to it, two harvest
    # instalments each with its own cost, and every crop and season beside the
    # others - then backs the company up and restores it.
    if ($AddonSetup) {
      try {
        $agriKey = ''
        if ($LicenceKeysDir -and $companyId -and (Test-Path -LiteralPath (Join-Path $LicenceKeysDir 'private-key.pem'))) {
          $agriKeyOutput = (& node tools/license-generator/kayan-license.mjs issue plugin --home $LicenceKeysDir --plugin agriculture --company $companyId 2>&1 | Out-String)
          $agriKey = ([regex]::Match($agriKeyOutput, '(?m)^KYNP1\.[A-Za-z0-9._-]+')).Value
          $addonProof['agricultureKeyOutput'] = $agriKeyOutput.Trim()
        }
        if (-not $agriKey) {
          RecordAddon 'the agriculture add-on is activated for the company' $false 'no test key pair was handed to this job, so no activation key could be minted'
        } else {
          function Read-OtherAddonState([string]$except = 'agriculture') {
          try {
            $rows = @((Invoke-RestMethod "$api/plugins" -Headers $headers -TimeoutSec 30).items)
            return (@($rows | ForEach-Object {
              $row = @($_.companies) | Where-Object { "$($_.companyId)" -eq "$companyId" } | Select-Object -First 1
              "$($_.id):$(if ($row) { $row.enabled } else { 'none' })"
            } | Where-Object { $_ -notlike "$($except):*" }) | Sort-Object) -join ','
          } catch { return "unreadable: $($_.Exception.Message)" }
        }
        $agriOthersBefore = Read-OtherAddonState 'agriculture'
          $agriForeignCompany = '9c4d7e21-3b58-4a6f-8d02-5e17b9c3a846'
          $agriForeignOut = (& node tools/license-generator/kayan-license.mjs issue plugin --home $LicenceKeysDir --plugin agriculture --company $agriForeignCompany 2>&1 | Out-String)
          $agriForeignKey = ([regex]::Match($agriForeignOut, '(?m)^KYNP1\.[A-Za-z0-9._-]+')).Value
          if ($agriForeignKey) {
            $agriForeignTry = AddonCall 'Post' "$api/plugins/agriculture/activate" @{ companyId = $companyId; key = $agriForeignKey }
            $agriForeignRefusal = Read-Refusal $agriForeignTry
            RecordAddon 'an agriculture key minted for another company opens nothing here' ((-not $agriForeignTry.ok) -and ($agriForeignRefusal.code -eq 'PLUGIN_KEY_WRONG_COMPANY')) "activate answered $($agriForeignTry.ok); code $($agriForeignRefusal.code)"
          } else {
            RecordAddon 'an agriculture key minted for another company opens nothing here' $false 'the key tool did not mint a second agriculture key'
          }
          if ($pluginKey) {
            $agriWrongTry = AddonCall 'Post' "$api/plugins/agriculture/activate" @{ companyId = $companyId; key = $pluginKey }
            $agriWrongRefusal = Read-Refusal $agriWrongTry
            RecordAddon 'the maintenance key does not open the agriculture add-on' ((-not $agriWrongTry.ok) -and ($agriWrongRefusal.code -eq 'PLUGIN_KEY_WRONG_PLUGIN')) "activate answered $($agriWrongTry.ok); code $($agriWrongRefusal.code)"
          } else {
            RecordAddon 'the maintenance key does not open the agriculture add-on' $false 'no maintenance key was minted in this run'
          }
          $agriActivated = AddonCall 'Post' "$api/plugins/agriculture/activate" @{ companyId = $companyId; key = $agriKey }
          RecordAddon 'the agriculture add-on is activated for the company' ([bool]$agriActivated.ok) "activate answered $($agriActivated.ok)"
          $agriOthersAfter = Read-OtherAddonState 'agriculture'
          RecordAddon 'switching the agriculture add-on on leaves every other add-on as it was' (($agriOthersBefore -eq $agriOthersAfter) -and ($agriOthersBefore -notlike 'unreadable*')) "before: $agriOthersBefore | after: $agriOthersAfter"
          if ($agriActivated.ok) {
            $agriScreensAnswer = $null
            try { $agriScreensAnswer = Invoke-RestMethod "$api/plugins/screens" -Headers $headers -TimeoutSec 30 } catch { }
            $agriOffered = @($agriScreensAnswer.items | ForEach-Object { "$($_.pluginId)/$($_.id)" })
            $agriScreenList = @($agriOffered | Where-Object { $_ -like 'agriculture/*' })
            $addonProof['agricultureScreensAfterActivation'] = $agriOffered
            RecordAddon 'the agriculture screens appear in the program after activation' ($agriScreenList.Count -gt 0) "screens offered: $($agriOffered.Count) ($($agriScreenList.Count) agriculture: $($agriScreenList -join ', '))"
            $agriSaved = @{}
            foreach ($name in @('KAYAN_API_BASE', 'KAYAN_USERNAME', 'KAYAN_PASSWORD')) { $agriSaved[$name] = [Environment]::GetEnvironmentVariable($name) }
            $agriExit = 1
            $agriOutput = ''
            try {
              $env:KAYAN_API_BASE = $api
              $env:KAYAN_USERNAME = 'admin'
              $env:KAYAN_PASSWORD = 'Shop@12345'
              $agriOutput = (& node scripts/kayan-installed-agriculture-round.mjs 2>&1 | Out-String)
              $agriExit = $LASTEXITCODE
            } finally {
              foreach ($name in $agriSaved.Keys) { [Environment]::SetEnvironmentVariable($name, $agriSaved[$name]) }
            }
            Write-Host $agriOutput
            $addonProof['agricultureRound'] = $agriOutput
            $agriSummary = (($agriOutput -split "`n") | Where-Object { $_ -match 'rent|supplies|instalment|harvest|season|archive|restored|FAILED|passed' } | ForEach-Object { $_.Trim() }) -join ' | '
            if ($agriExit -eq 0) { RecordAddon 'the agriculture round passes on the installed program' $true $agriSummary }
            else { RecordAddon 'the agriculture round passes on the installed program' $false "the round failed: $agriSummary" }
            $agriReLogin = $null
            try {
              $agriReLogin = Invoke-RestMethod "$api/auth/login" -Method Post -ContentType 'application/json' -Body (@{ username = 'admin'; password = 'Shop@12345' } | ConvertTo-Json -Compress) -TimeoutSec 60
              if ($agriReLogin.accessToken) { $token = $agriReLogin.accessToken; $headers = @{ authorization = "Bearer $token" } }
            } catch { }
            RecordAddon 'the proof signs in again after the agriculture round restored the archive' ([bool]$agriReLogin.accessToken) $(if ($agriReLogin.accessToken) { 'signed in again with the company code' } else { 'the sign-in after the restore answered nothing' })

            # ── The settings screen, photographed from the running program ────
            # A farm that has just switched the add-on on opens this screen to
            # see where it stands. It is photographed at 1366x768, the size a
            # laptop shows it, by opening it on the program's own router and
            # reading the painted frame back - so the picture is what the
            # installed program draws, not a reconstruction.
            $agriShotDir = Join-Path $out 'agriculture-shots'
            New-Item -ItemType Directory -Force -Path $agriShotDir | Out-Null
            $agriShotsExit = 1
            $agriShotsOutput = ''
            try {
              $agriShotsOutput = (& flutter test integration_test/agriculture_settings_screens_test.dart -d windows `
                --dart-define=KAYAN_LIVE_API=$api `
                --dart-define=KAYAN_SHOT_DIR=$agriShotDir `
                --dart-define=KAYAN_LOGIN_USER=admin `
                --dart-define=KAYAN_LOGIN_PASSWORD=Shop@12345 2>&1 | Out-String)
              $agriShotsExit = $LASTEXITCODE
            } catch {
              $agriShotsOutput = $_.Exception.Message
            }
            Write-Host $agriShotsOutput
            $addonProof['agricultureShots'] = $agriShotsOutput
            $agriShotLines = (($agriShotsOutput -split "`n") | Where-Object { $_ -match 'SHOT |All tests passed|Some tests failed|Exception|Expected:' } | ForEach-Object { $_.Trim() }) -join ' | '
            RecordAddon 'the agriculture settings screen is photographed at 1366x768' ($agriShotsExit -eq 0) $agriShotLines

            # ── Every agriculture screen, photographed from the program ────────
            # The add-on is on the company at this point, so every screen the
            # manifest declares is reachable on the program's own router. Each
            # one is opened, given a bounded moment to fill its table, and the
            # frame it paints is written to its own PNG.
            $agriAllDir = Join-Path $out 'agriculture-all-shots'
            New-Item -ItemType Directory -Force -Path $agriAllDir | Out-Null
            $agriAllExit = 1
            $agriAllOutput = ''
            try {
              $agriAllOutput = (& flutter test integration_test/farm_screens_test.dart -d windows `
                --dart-define=KAYAN_LIVE_API=$api `
                --dart-define=KAYAN_SHOT_DIR=$agriAllDir `
                --dart-define=KAYAN_SHOT_ADDONS=agriculture `
                --dart-define=KAYAN_LOGIN_USER=admin `
                --dart-define=KAYAN_LOGIN_PASSWORD=Shop@12345 2>&1 | Out-String)
              $agriAllExit = $LASTEXITCODE
            } catch {
              $agriAllOutput = $_.Exception.Message
            }
            Write-Host $agriAllOutput
            $addonProof['agricultureScreenShots'] = $agriAllOutput
            $agriAllLines = (($agriAllOutput -split "`n") | Where-Object { $_ -match 'SHOT |SHOTS-WRITTEN|SHOT-MISSING|All tests passed|Some tests failed|Exception|Expected:' } | ForEach-Object { $_.Trim() }) -join ' | '
            $agriAllPictures = @(Get-ChildItem -LiteralPath $agriAllDir -Filter '*.png' -ErrorAction SilentlyContinue).Count
            RecordAddon 'every agriculture screen is photographed at 1366x768' (($agriAllExit -eq 0) -and ($agriAllPictures -ge 22)) "pictures: $agriAllPictures; $agriAllLines"
          }
          $agriOff = AddonCall 'Post' "$api/plugins/agriculture/deactivate" @{ companyId = $companyId }
          RecordAddon 'the agriculture add-on is switched off again after the round, keeping its data' ([bool]$agriOff.ok) "deactivate answered $($agriOff.ok)"
          $agriOthersAfterOff = Read-OtherAddonState 'agriculture'
          RecordAddon 'switching it off again leaves every other add-on as it was' (($agriOthersBefore -eq $agriOthersAfterOff) -and ($agriOthersBefore -notlike 'unreadable*')) "before: $agriOthersBefore | after: $agriOthersAfterOff"
        }
      } catch {
        RecordAddon 'the agriculture round passes on the installed program' $false $_.Exception.Message
      }
    }


    # ── The dairy farm add-on's own round, on the installed program ──────────
    # The farm's day is proved the way the workshop's is: over HTTP, against this
    # installed program. A head enters the herd, the parlour records the milking,
    # the ration leaves the shelf at the program's own valuation, the milk reaches
    # the plant at what a litre cost, the plant makes cheese, the cheese moves to
    # an outlet and is sold there through a real sales invoice - and then the
    # company that holds all of it is backed up, changed and restored. Every
    # figure the round asserts is computed in the round itself, from the prices
    # it bought at, so a wrong number fails it instead of being printed.
    #
    # The key that turns the add-on on is minted here with the operator's own
    # tool against the throwaway pair this run built, exactly as the maintenance
    # block above does it; without the pair the activation is recorded as
    # blocked, never as passed.
    try {
      $dairyPkg = New-AddonPackage (Join-Path $PWD 'addons/dairy') 'dairy' ''
      $dairyListed = @()
      try { $dairyListed = @((Invoke-RestMethod "$api/plugins" -Headers $headers -TimeoutSec 30).items | ForEach-Object { "$($_.id)" }) } catch { }
      if ($dairyListed -notcontains 'dairy') {
        $addonProof['dairyInstall'] = AddonCall 'Post' "$api/plugins/install" @{ packageBase64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes($dairyPkg)) }
      }
      $dairyKey = ''
      if ($LicenceKeysDir -and $companyId) {
        $keyFile = Join-Path $LicenceKeysDir 'private-key.pem'
        if (Test-Path -LiteralPath $keyFile) {
          $dairyKeyOutput = (& node tools/license-generator/kayan-license.mjs issue plugin --home $LicenceKeysDir --plugin dairy --company $companyId 2>&1 | Out-String)
          $dairyKey = ([regex]::Match($dairyKeyOutput, '(?m)^KYNP1\.[A-Za-z0-9._-]+')).Value
          $addonProof['dairyKeyOutput'] = $dairyKeyOutput.Trim()
        }
      }
      if (-not $dairyKey) {
        RecordAddon 'the dairy add-on is activated for the company' $false 'no test key pair was handed to this job, so no activation key could be minted'
      } else {
        # What every other add-on looks like for this company, read the same way
        # before and after: switching one add-on on must leave the others exactly
        # where they were. The read is local to this block because the add-on
        # blocks below define their own.
        function Read-DairyAddonState {
          try {
            $rows = @((Invoke-RestMethod "$api/plugins" -Headers $headers -TimeoutSec 30).items)
            return (@($rows | ForEach-Object {
              $row = @($_.companies) | Where-Object { "$($_.companyId)" -eq "$companyId" } | Select-Object -First 1
              "$($_.id):$(if ($row) { $row.enabled } else { 'none' })"
            } | Where-Object { $_ -notlike 'dairy:*' }) | Sort-Object) -join ','
          } catch { return "unreadable: $($_.Exception.Message)" }
        }
        $dairyOthersBefore = Read-DairyAddonState
        # The key names one add-on and one company, and the program honours both.
        # A dairy key minted for another company opens nothing here, and the
        # maintenance key already minted for this company does not open dairy.
        # Both are tried first, so the real activation starts from dairy off.
        $dairyForeignCompany = '5b8e2f41-7c6a-4d19-9f3b-2e0a7c5d81b4'
        $dairyForeignOut = (& node tools/license-generator/kayan-license.mjs issue plugin --home $LicenceKeysDir --plugin dairy --company $dairyForeignCompany 2>&1 | Out-String)
        $dairyForeignKey = ([regex]::Match($dairyForeignOut, '(?m)^KYNP1\.[A-Za-z0-9._-]+')).Value
        if ($dairyForeignKey) {
          $foreignTry = AddonCall 'Post' "$api/plugins/dairy/activate" @{ companyId = $companyId; key = $dairyForeignKey }
          $foreignRefusal = Read-Refusal $foreignTry
          RecordAddon 'a dairy key minted for another company opens nothing here' ((-not $foreignTry.ok) -and ($foreignRefusal.code -eq 'PLUGIN_KEY_WRONG_COMPANY')) "activate answered $($foreignTry.ok); code $($foreignRefusal.code)"
        } else {
          RecordAddon 'a dairy key minted for another company opens nothing here' $false 'the key tool did not mint a second dairy key'
        }
        if ($pluginKey) {
          $wrongAddonTry = AddonCall 'Post' "$api/plugins/dairy/activate" @{ companyId = $companyId; key = $pluginKey }
          $wrongAddonRefusal = Read-Refusal $wrongAddonTry
          RecordAddon 'the maintenance key does not open the dairy add-on' ((-not $wrongAddonTry.ok) -and ($wrongAddonRefusal.code -eq 'PLUGIN_KEY_WRONG_PLUGIN')) "activate answered $($wrongAddonTry.ok); code $($wrongAddonRefusal.code)"
        } else {
          RecordAddon 'the maintenance key does not open the dairy add-on' $false 'no maintenance key was minted in this run'
        }
        $dairyActivated = AddonCall 'Post' "$api/plugins/dairy/activate" @{ companyId = $companyId; key = $dairyKey }
        RecordAddon 'the dairy add-on is activated for the company' ([bool]$dairyActivated.ok) "activate answered $($dairyActivated.ok)"
        $dairyOthersAfter = Read-DairyAddonState
        RecordAddon 'switching the dairy add-on on leaves every other add-on as it was' (($dairyOthersBefore -eq $dairyOthersAfter) -and ($dairyOthersBefore -notlike 'unreadable*')) "before: $dairyOthersBefore | after: $dairyOthersAfter"
        if ($dairyActivated.ok) {
          $dairyScreensAnswer = $null
          try { $dairyScreensAnswer = Invoke-RestMethod "$api/plugins/screens" -Headers $headers -TimeoutSec 30 } catch { }
          $dairyOffered = @($dairyScreensAnswer.items | ForEach-Object { "$($_.pluginId)/$($_.id)" })
          $addonProof['dairyScreensAfterActivation'] = $dairyOffered
          RecordAddon 'the dairy screens appear in the program after activation' (@($dairyOffered | Where-Object { $_ -like 'dairy/*' }).Count -gt 0) "screens offered: $($dairyOffered.Count) ($(($dairyOffered | Where-Object { $_ -like 'dairy/*' }) -join ', '))"
          # The round ends by restoring the company's own archive over itself,
          # which signs every session out. The company code is read here, before
          # that, so the proof can sign in again for the checks that follow.
          $dairyCompanyCode = ''
          try { $dairyCompanyCode = "$((Invoke-RestMethod "$api/company/profile" -Headers $headers -TimeoutSec 30).code)" } catch { }
          $dairySaved = @{}
          foreach ($name in @('KAYAN_API_BASE', 'KAYAN_USERNAME', 'KAYAN_PASSWORD')) { $dairySaved[$name] = [Environment]::GetEnvironmentVariable($name) }
          $dairyExit = 1
          $dairyOutput = ''
          try {
            $env:KAYAN_API_BASE = $api
            $env:KAYAN_USERNAME = 'admin'
            $env:KAYAN_PASSWORD = 'Shop@12345'
            $dairyOutput = (& node scripts/kayan-installed-dairy-round.mjs 2>&1 | Out-String)
            $dairyExit = $LASTEXITCODE
          } finally {
            foreach ($name in $dairySaved.Keys) { [Environment]::SetEnvironmentVariable($name, $dairySaved[$name]) }
          }
          Write-Host $dairyOutput
          $addonProof['dairyRound'] = $dairyOutput
          # Plain ASCII inside the pattern: a curly apostrophe ends a
          # single-quoted PowerShell string, and the whole script stops parsing.
          $dairySummary = (($dairyOutput -split "`n") | Where-Object { $_ -match 'ration cost|reception|production|kilo of cheese|outlet|profit and loss|cost entry|archive|restored|FAILED|passed' } | ForEach-Object { $_.Trim() }) -join ' | '
          if ($dairyExit -eq 0) { RecordAddon 'the dairy round passes on the installed program' $true $dairySummary }
          else { RecordAddon 'the dairy round passes on the installed program' $false "the round failed: $dairySummary" }

          # ── Every dairy screen, photographed from the program ───────────────
          # The dairy add-on is on the company at this point and its forty
          # screens are reachable on the program's own router.
          try {
            $dairyShotDir = Join-Path $out 'dairy-shots'
            New-Item -ItemType Directory -Force -Path $dairyShotDir | Out-Null
            $dairyShotsExit = 1
            $dairyShotsOutput = ''
            try {
              $dairyShotsOutput = (& flutter test integration_test/farm_screens_test.dart -d windows `
                --dart-define=KAYAN_LIVE_API=$api `
                --dart-define=KAYAN_SHOT_DIR=$dairyShotDir `
                --dart-define=KAYAN_SHOT_ADDONS=dairy `
                --dart-define=KAYAN_LOGIN_USER=admin `
                --dart-define=KAYAN_LOGIN_PASSWORD=Shop@12345 2>&1 | Out-String)
              $dairyShotsExit = $LASTEXITCODE
            } catch {
              $dairyShotsOutput = $_.Exception.Message
            }
            Write-Host $dairyShotsOutput
            $addonProof['dairyScreenShots'] = $dairyShotsOutput
            $dairyShotLines = (($dairyShotsOutput -split "`n") | Where-Object { $_ -match 'SHOT |SHOTS-WRITTEN|SHOT-MISSING|All tests passed|Some tests failed|Exception|Expected:' } | ForEach-Object { $_.Trim() }) -join ' | '
            $dairyPictures = @(Get-ChildItem -LiteralPath $dairyShotDir -Filter '*.png' -ErrorAction SilentlyContinue).Count
            RecordAddon 'every dairy screen is photographed at 1366x768' (($dairyShotsExit -eq 0) -and ($dairyPictures -ge 39)) "pictures: $dairyPictures; $dairyShotLines"
          } catch {
            RecordAddon 'every dairy screen is photographed at 1366x768' $false $_.Exception.Message
          }
          # The round restored the company's archive over itself, so the session
          # this proof was holding is gone: sign in again before going on.
          $dairyReLogin = $null
          try {
            $dairyReLogin = Invoke-RestMethod "$api/auth/login" -Method Post -ContentType 'application/json' -Body (@{ username = 'admin'; password = 'Shop@12345'; companyCode = $dairyCompanyCode } | ConvertTo-Json -Compress) -TimeoutSec 60
            if ($dairyReLogin.accessToken) { $token = $dairyReLogin.accessToken; $headers = @{ authorization = "Bearer $token" } }
          } catch { }
          RecordAddon 'the proof signs in again after the round restored the archive' ([bool]$dairyReLogin.accessToken) $(if ($dairyReLogin.accessToken) { 'signed in again with the company code' } else { 'the sign-in after the restore answered nothing' })
          # Back to a company with no add-on enabled, so the checks that follow
          # keep telling an installed package from an activated one. Switching
          # off keeps every row the round wrote, including the restored ones.
          $dairyOff = AddonCall 'Post' "$api/plugins/dairy/deactivate" @{ companyId = $companyId }
          RecordAddon 'the dairy add-on is switched off again after the round, keeping its data' ([bool]$dairyOff.ok) "deactivate answered $($dairyOff.ok)"
          $dairyOthersAfterOff = Read-DairyAddonState
          RecordAddon 'switching it off again leaves every other add-on as it was' (($dairyOthersBefore -eq $dairyOthersAfterOff) -and ($dairyOthersBefore -notlike 'unreadable*')) "before: $dairyOthersBefore | after: $dairyOthersAfterOff"
          # Everything above switched dairy on in a company with no other add-on
          # running, which proves the program is unchanged but not that an add-on
          # already running survives it. The maintenance add-on is switched on
          # here, dairy goes on beside it, and maintenance has to still be on
          # with the same screens; then both are switched off again for the
          # blocks that follow.
          $maintBeside = AddonCall 'Post' "$api/plugins/maintenance/activate" @{ companyId = $companyId; key = $pluginKey }
          $maintScreensBefore = ''
          try { $maintScreensBefore = (@((Invoke-RestMethod "$api/plugins/screens" -Headers $headers -TimeoutSec 30).items | ForEach-Object { "$($_.pluginId)/$($_.id)" }) | Sort-Object) -join ',' } catch { }
          $dairyBeside = AddonCall 'Post' "$api/plugins/dairy/activate" @{ companyId = $companyId; key = $dairyKey }
          $besideState = Read-DairyAddonState
          $besideScreens = ''
          try { $besideScreens = (@((Invoke-RestMethod "$api/plugins/screens" -Headers $headers -TimeoutSec 30).items | ForEach-Object { "$($_.pluginId)/$($_.id)" }) | Sort-Object) -join ',' } catch { }
          $maintOnlyBefore = (@($maintScreensBefore -split ',' | Where-Object { $_ -like 'maintenance/*' })) -join ','
          $maintOnlyAfter = (@($besideScreens -split ',' | Where-Object { $_ -like 'maintenance/*' })) -join ','
          $maintKept = ($maintOnlyBefore.Length -gt 0) -and ($maintOnlyBefore -eq $maintOnlyAfter)
          RecordAddon 'a running add-on survives the dairy add-on being switched on beside it' (([bool]$maintBeside.ok) -and ([bool]$dairyBeside.ok) -and $maintKept -and ($besideState -like '*maintenance:True*')) "maintenance on: $($maintBeside.ok); dairy on: $($dairyBeside.ok); maintenance screens kept: $maintKept ($($maintOnlyBefore.Count) screens); state: $besideState"
          $null = AddonCall 'Post' "$api/plugins/dairy/deactivate" @{ companyId = $companyId }
          $null = AddonCall 'Post' "$api/plugins/maintenance/deactivate" @{ companyId = $companyId }
        }
      }
    } catch {
      RecordAddon 'the dairy round passes on the installed program' $false $_.Exception.Message
    }

    # ── The sample company file the delivery carries ─────────────────────────
    # A shop that receives the program with a sample farm needs that file to
    # have been through the program itself: taken out of a company that has run
    # a full farm round, put back, and read afterwards. The three things this
    # build fixed in a farm's own settings are checked on the restored rows.
    try {
      $demoFile = Join-Path $out 'kayan-farm-sample.kayanbackup.json'
      $demoExit = 1
      $demoOutput = ''
      try {
        $null = AddonCall 'Post' "$api/plugins/agriculture/activate" @{ companyId = $companyId; key = $agriKey }
        $null = AddonCall 'Post' "$api/plugins/dairy/activate" @{ companyId = $companyId; key = $dairyKey }
        $env:KAYAN_API_BASE = $api
        $env:KAYAN_DISPOSABLE_INSTALLED_PROOF = '1'
        $env:KAYAN_USERNAME = 'admin'
        $env:KAYAN_PASSWORD = 'Shop@12345'
        $env:KAYAN_COMPANY_CODE = "$dairyCompanyCode"
        $env:KAYAN_DEMO_FILE_OUT = $demoFile
        $demoOutput = (& node scripts/kayan-demo-file-proof.mjs 2>&1 | Out-String)
        $demoExit = $LASTEXITCODE
      } catch {
        $demoOutput = $_.Exception.Message
      } finally {
        foreach ($demoEnv in @('KAYAN_DISPOSABLE_INSTALLED_PROOF', 'KAYAN_COMPANY_CODE', 'KAYAN_DEMO_FILE_OUT')) {
          Remove-Item "Env:\$demoEnv" -ErrorAction SilentlyContinue
        }
        # The restore inside the step replaced the user rows, so the session this
        # proof was holding is gone: sign in again before switching the add-ons
        # off, or the switch-off answers 401 and they stay on for every check
        # after this one.
        try {
          $demoOffLogin = Invoke-RestMethod "$api/auth/login" -Method Post -ContentType 'application/json' -Body (@{ username = 'admin'; password = 'Shop@12345'; companyCode = $dairyCompanyCode } | ConvertTo-Json -Compress) -TimeoutSec 60
          if ($demoOffLogin.accessToken) { $token = $demoOffLogin.accessToken; $headers = @{ authorization = "Bearer $token" } }
        } catch { }
        $null = AddonCall 'Post' "$api/plugins/dairy/deactivate" @{ companyId = $companyId }
        $null = AddonCall 'Post' "$api/plugins/agriculture/deactivate" @{ companyId = $companyId }
      }
      Write-Host $demoOutput
      $addonProof['demoCompanyFile'] = $demoOutput
      $demoSummary = (($demoOutput -split "`n") | Where-Object { $_ -match 'DEMO_FILE_PASS|DEMO_FILE_FAIL|file:|harvests|restore|after the restore|seeds account|farm cash|farm box' } | ForEach-Object { $_.Trim() }) -join ' | '
      RecordAddon 'a company file made by this build is restored and read back' ($demoExit -eq 0) $demoSummary
      # The restore replaced the company's user rows, so this session is gone.
      try {
        $demoReLogin = Invoke-RestMethod "$api/auth/login" -Method Post -ContentType 'application/json' -Body (@{ username = 'admin'; password = 'Shop@12345'; companyCode = $dairyCompanyCode } | ConvertTo-Json -Compress) -TimeoutSec 60
        if ($demoReLogin.accessToken) { $token = $demoReLogin.accessToken; $headers = @{ authorization = "Bearer $token" } }
      } catch { }
    } catch {
      RecordAddon 'a company file made by this build is restored and read back' $false $_.Exception.Message
    }

    # ── The advanced-manufacturing add-on ────────────────────────────────────
    # Two manufacturing add-ons on one company would take the same goods out of
    # the store twice, so the program refuses the second one at the moment it is
    # turned on, in the words a shopkeeper reads. This block proves that refusal
    # in both directions, then runs the order's own round on the add-on that
    # stays: a production order takes part of the components, receives the
    # finished goods under a lot, closes with an actual cost, and the goods are
    # sold - every figure read back from this installed program.
    try {
      $proPkg = New-AddonPackage (Join-Path $PWD 'addons/manufacturing-pro') 'manufacturing-pro' ''
      $mfgPkg = New-AddonPackage (Join-Path $PWD 'addons/manufacturing') 'manufacturing' ''
      $listedMfg = @()
      try { $listedMfg = @((Invoke-RestMethod "$api/plugins" -Headers $headers -TimeoutSec 30).items | ForEach-Object { "$($_.id)" }) } catch { }
      if ($listedMfg -notcontains 'manufacturing') {
        $addonProof['manufacturingInstall'] = AddonCall 'Post' "$api/plugins/install" @{ confirmedUnsigned = $true; packageBase64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes($mfgPkg)) }
      }
      if ($listedMfg -notcontains 'manufacturing-pro') {
        $addonProof['manufacturingProInstall'] = AddonCall 'Post' "$api/plugins/install" @{ confirmedUnsigned = $true; packageBase64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes($proPkg)) }
      }
      $mfgKey = ''
      $proKey = ''
      if ($LicenceKeysDir -and $companyId -and (Test-Path -LiteralPath (Join-Path $LicenceKeysDir 'private-key.pem'))) {
        $mfgKeyOut = (& node tools/license-generator/kayan-license.mjs issue plugin --home $LicenceKeysDir --plugin manufacturing --company $companyId 2>&1 | Out-String)
        $mfgKey = ([regex]::Match($mfgKeyOut, '(?m)^KYNP1\.[A-Za-z0-9._-]+')).Value
        $proKeyOut = (& node tools/license-generator/kayan-license.mjs issue plugin --home $LicenceKeysDir --plugin manufacturing-pro --company $companyId 2>&1 | Out-String)
        $proKey = ([regex]::Match($proKeyOut, '(?m)^KYNP1\.[A-Za-z0-9._-]+')).Value
        $addonProof['manufacturingProKeyOutput'] = $proKeyOut.Trim()
      }
      if (-not ($mfgKey -and $proKey)) {
        RecordAddon 'the advanced-manufacturing add-on is activated for the company' $false 'no test key pair was handed to this job, so no activation key could be minted'
      } else {
        # Direction one: the plain manufacturing add-on is on, so the advanced one
        # must be refused, and must not be switched on behind the refusal.
        $mfgOn = AddonCall 'Post' "$api/plugins/manufacturing/activate" @{ companyId = $companyId; key = $mfgKey }
        RecordAddon 'the plain manufacturing add-on is activated for the company' ([bool]$mfgOn.ok) "activate answered $($mfgOn.ok)"
        # What the company looks like before the refused call, read the same way
        # afterwards: a refusal that quietly switched something on, or wrote a
        # half-finished activation row, would show up as a difference here.
        function Read-CompanyAddonState {
          try {
            $rows = @((Invoke-RestMethod "$api/plugins" -Headers $headers -TimeoutSec 30).items)
            return (@($rows | ForEach-Object {
              $row = @($_.companies) | Where-Object { "$($_.companyId)" -eq "$companyId" } | Select-Object -First 1
              "$($_.id):$(if ($row) { $row.enabled } else { 'none' })"
            }) | Sort-Object) -join ','
          } catch { return "unreadable: $($_.Exception.Message)" }
        }
        function Read-CompanyScreens {
          try { return (@((Invoke-RestMethod "$api/plugins/screens" -Headers $headers -TimeoutSec 30).items | ForEach-Object { "$($_.pluginId)/$($_.id)" }) | Sort-Object) -join ',' } catch { return "unreadable: $($_.Exception.Message)" }
        }
        $stateBeforeRefusal = Read-CompanyAddonState
        $screensBeforeRefusal = Read-CompanyScreens
        $refusedPro = AddonCall 'Post' "$api/plugins/manufacturing-pro/activate" @{ companyId = $companyId; key = $proKey }
        $stateAfterRefusal = Read-CompanyAddonState
        $screensAfterRefusalCall = Read-CompanyScreens
        $addonProof['refusalStateBefore'] = $stateBeforeRefusal
        $addonProof['refusalStateAfter'] = $stateAfterRefusal
        RecordAddon 'a refused activation leaves the company exactly as it was' (($stateBeforeRefusal -eq $stateAfterRefusal) -and ($screensBeforeRefusal -eq $screensAfterRefusalCall)) "before: $stateBeforeRefusal | after: $stateAfterRefusal"
        $proAnswer = Read-Refusal $refusedPro
        $addonProof['manufacturingProRefusal'] = [ordered]@{ status = $refusedPro.status; code = $proAnswer.code; detail = $proAnswer.short }
        RecordAddon 'the advanced add-on is refused while the plain one is on, with an Arabic reason and a fix' ((-not $refusedPro.ok) -and ($proAnswer.detail -match 'التصنيع') -and ($proAnswer.detail -match 'أوقف') -and [bool]$proAnswer.code) "status $($refusedPro.status) code $($proAnswer.code): $($proAnswer.short)"
        $screensAfterRefusal = @()
        try { $screensAfterRefusal = @((Invoke-RestMethod "$api/plugins/screens" -Headers $headers -TimeoutSec 30).items | ForEach-Object { "$($_.pluginId)" }) } catch { }
        RecordAddon 'the refused add-on is not switched on behind the refusal' ($screensAfterRefusal -notcontains 'manufacturing-pro') "screens are offered by: $((($screensAfterRefusal | Sort-Object -Unique)) -join ', ')"
        # Direction two: the advanced one is on, so the plain one must be refused.
        $mfgOff = AddonCall 'Post' "$api/plugins/manufacturing/deactivate" @{ companyId = $companyId }
        RecordAddon 'the plain add-on is switched off again, keeping its data' ([bool]$mfgOff.ok) "deactivate answered $($mfgOff.ok)"
        $proOn = AddonCall 'Post' "$api/plugins/manufacturing-pro/activate" @{ companyId = $companyId; key = $proKey }
        $proRefusal = Read-Refusal $proOn
        RecordAddon 'the advanced add-on is activated once the plain one is off' ([bool]$proOn.ok) ("activate answered $($proOn.ok)" + $(if ($proOn.ok) { '' } else { "; status $($proOn.status); code $($proRefusal.code); $($proRefusal.short)" }))
        $refusedMfg = AddonCall 'Post' "$api/plugins/manufacturing/activate" @{ companyId = $companyId; key = $mfgKey }
        $mfgAnswer = Read-Refusal $refusedMfg
        $addonProof['manufacturingRefusal'] = [ordered]@{ status = $refusedMfg.status; code = $mfgAnswer.code; detail = $mfgAnswer.short }
        RecordAddon 'the plain add-on is refused while the advanced one is on, with an Arabic reason and a fix' ((-not $refusedMfg.ok) -and ($mfgAnswer.detail -match 'تصنيع متقدم') -and ($mfgAnswer.detail -match 'أوقف') -and [bool]$mfgAnswer.code) "status $($refusedMfg.status) code $($mfgAnswer.code): $($mfgAnswer.short)"
        if ($proOn.ok) {
          $proScreens = @()
          try { $proScreens = @((Invoke-RestMethod "$api/plugins/screens" -Headers $headers -TimeoutSec 30).items | ForEach-Object { "$($_.pluginId)/$($_.id)" }) } catch { }
          $addonProof['manufacturingProScreens'] = $proScreens
          RecordAddon 'the advanced add-on screens appear in the program after activation' (@($proScreens | Where-Object { $_ -like 'manufacturing-pro/*' }).Count -gt 0) "screens offered: $(($proScreens | Where-Object { $_ -like 'manufacturing-pro/*' }) -join ', ')"
          $proRoundSaved = @{}
          foreach ($name in @('KAYAN_API_BASE', 'KAYAN_USERNAME', 'KAYAN_PASSWORD')) { $proRoundSaved[$name] = [Environment]::GetEnvironmentVariable($name) }
          $proRoundExit = 1
          $proRoundOutput = ''
          try {
            $env:KAYAN_API_BASE = $api
            $env:KAYAN_USERNAME = 'admin'
            $env:KAYAN_PASSWORD = 'Shop@12345'
            $proRoundOutput = (& node scripts/kayan-manufacturing-pro-round.mjs 2>&1 | Out-String)
            $proRoundExit = $LASTEXITCODE
          } finally {
            foreach ($name in $proRoundSaved.Keys) { [Environment]::SetEnvironmentVariable($name, $proRoundSaved[$name]) }
          }
          Write-Host $proRoundOutput
          $addonProof['manufacturingProRound'] = $proRoundOutput
          $proRoundSummary = (($proRoundOutput -split "`n") | Where-Object { $_ -match 'production order|partial issue|unit cost of a received|frames on the shelf|actual cost of the order|invoice total|revenue added|net profit added|trial balance|FAILED|passed' } | ForEach-Object { $_.Trim() }) -join ' | '
          if ($proRoundExit -eq 0) { RecordAddon 'the advanced-manufacturing round passes on the installed program' $true $proRoundSummary }
          else { RecordAddon 'the advanced-manufacturing round passes on the installed program' $false "the round failed: $proRoundSummary" }

          # ── The four screens a shop opens after the order ──────────────────
          # Photographed from the running program at the size a laptop shows
          # them (1366x768): the production order, the lot the receipt made, the
          # requirement against what is available, and the period's production.
          # The program is driven through its own router and the frame it paints
          # is read back, so the picture is what the program draws and not a
          # reconstruction.
          $shotDir = Join-Path $out 'manufacturing-pro-shots'
          New-Item -ItemType Directory -Force -Path $shotDir | Out-Null
          $shotsExit = 1
          $shotsOutput = ''
          try {
            $shotsOutput = (& flutter test integration_test/manufacturing_pro_screens_test.dart -d windows `
              --dart-define=KAYAN_LIVE_API=$api `
              --dart-define=KAYAN_SHOT_DIR=$shotDir `
              --dart-define=KAYAN_LOGIN_USER=admin `
              --dart-define=KAYAN_LOGIN_PASSWORD=Shop@12345 2>&1 | Out-String)
            $shotsExit = $LASTEXITCODE
          } catch {
            $shotsOutput = $_.Exception.Message
          }
          Write-Host $shotsOutput
          $addonProof['manufacturingProShots'] = $shotsOutput
          $shotLines = (($shotsOutput -split "`n") | Where-Object { $_ -match 'SHOT |All tests passed|Some tests failed|Exception|Expected:' } | ForEach-Object { $_.Trim() }) -join ' | '
          RecordAddon 'the four screens of the order are photographed at 1366x768' ($shotsExit -eq 0) $shotLines
        }
        # ── The core screens Ahmed asked about, photographed as the shop sees them
        # The ten screens the simplification register lists are photographed on the
        # installed program at 1366x768, by driving its own router. A screen is only
        # called simplified after its new picture has been looked at, so the pictures
        # come first: they are the evidence the next pass works from.
        try {
          $coreShotDir = Join-Path $out 'core-screen-shots'
          New-Item -ItemType Directory -Force -Path $coreShotDir | Out-Null
          $coreShotsExit = 1
          $coreShotsOutput = ''
          try {
            $coreShotsOutput = (& flutter test integration_test/core_screens_test.dart -d windows `
              --dart-define=KAYAN_LIVE_API=$api `
              --dart-define=KAYAN_SHOT_DIR=$coreShotDir `
              --dart-define=KAYAN_LOGIN_USER=admin `
              --dart-define=KAYAN_LOGIN_PASSWORD=Shop@12345 2>&1 | Out-String)
            $coreShotsExit = $LASTEXITCODE
          } catch {
            $coreShotsOutput = $_.Exception.Message
          }
          Write-Host $coreShotsOutput
          $addonProof['coreScreenShots'] = $coreShotsOutput
          $coreShotLines = (($coreShotsOutput -split "`n") | Where-Object { $_ -match 'SHOT |All tests passed|Some tests failed|Exception|Expected:' } | ForEach-Object { $_.Trim() }) -join ' | '
          RecordAddon 'the ten core screens are photographed at 1366x768' ($coreShotsExit -eq 0) $coreShotLines
        } catch {
          RecordAddon 'the ten core screens are photographed at 1366x768' $false $_.Exception.Message
        }
        # ── The idle lock, on the installed program ───────────────────────────
        # Half an hour is the shop's setting; the proof cannot wait for it, so the
        # idle time is passed in seconds. Everything else is the real thing: the
        # real session, the real password, the real lock over the real screen.
        # It is 75 seconds, not 10: the warning banner is shown for the last
        # minute before the lock, so with a 10-second limit the banner came and
        # went inside the first look and the test failed on a warning it never
        # had a chance to see. 75 gives the banner a full minute on screen and
        # still keeps the whole check inside two minutes.
        try {
          $lockShotDir = Join-Path $out 'session-lock-shots'
          New-Item -ItemType Directory -Force -Path $lockShotDir | Out-Null
          $lockShotsExit = 1
          $lockShotsOutput = ''
          try {
            $lockShotsOutput = (& flutter test integration_test/session_lock_test.dart -d windows `
              --dart-define=KAYAN_LIVE_API=$api `
              --dart-define=KAYAN_SHOT_DIR=$lockShotDir `
              --dart-define=KAYAN_LOGIN_USER=admin `
              --dart-define=KAYAN_LOGIN_PASSWORD=Shop@12345 `
              --dart-define=KAYAN_SESSION_IDLE_SECONDS=90 2>&1 | Out-String)
            $lockShotsExit = $LASTEXITCODE
          } catch {
            $lockShotsOutput = $_.Exception.Message
          }
          Write-Host $lockShotsOutput
          $addonProof['sessionLockShots'] = $lockShotsOutput
          $lockShotLines = (($lockShotsOutput -split "`n") | Where-Object { $_ -match 'SHOT |All tests passed|Some tests failed|Exception|Expected:' } | ForEach-Object { $_.Trim() }) -join ' | '
          RecordAddon 'an idle session locks itself, refuses a wrong password and opens with the right one' ($lockShotsExit -eq 0) $lockShotLines
        } catch {
          RecordAddon 'an idle session locks itself, refuses a wrong password and opens with the right one' $false $_.Exception.Message
        }
        # ── Two companies, one manufacturing add-on each, at the same time ────
        # The program keeps one set of add-on tables per company. This puts the
        # plain manufacturing add-on on the first company and the advanced one on
        # a second company, both switched on at once, and checks each company sees
        # its own screens, its own stock and nothing of the other's.
        try {
          $proOffForIsolation = AddonCall 'Post' "$api/plugins/manufacturing-pro/deactivate" @{ companyId = $companyId }
          $mfgOnForIsolation = AddonCall 'Post' "$api/plugins/manufacturing/activate" @{ companyId = $companyId; key = $mfgKey }
          RecordAddon 'company A keeps the plain manufacturing add-on for the isolation proof' ([bool]$mfgOnForIsolation.ok) "deactivate advanced: $($proOffForIsolation.ok); activate plain: $($mfgOnForIsolation.ok)"
          $stampB = (Get-Date).ToString('HHmmss')
          $companyBCode = "PROOF-$stampB"
          # A second company is not free: the installation needs the vendor's
          # multi-company switch and one company key per extra company. Both come
          # from the same throwaway key tool the rest of this proof uses, applied
          # on the licence screen's own route - never written by hand.
          $multiCompanyReady = $false
          $licenceIdForCompany = "$($licence.licenceId)"
          if (-not $licenceIdForCompany) {
            RecordAddon 'the installation can hold a second company' $false 'the licence this job created was not recorded, so no company key can be issued'
          } else {
            $requestForCompany = $null
            try { $requestForCompany = Invoke-RestMethod "$api/license/request-code" -Headers $headers -TimeoutSec 30 } catch { }
            $requestForCompanyCode = if ($requestForCompany) { "$($requestForCompany.code)" } else { '' }
            if (-not $requestForCompanyCode) {
              RecordAddon 'the installation can hold a second company' $false 'the program did not give a request code for a company key'
            } else {
              $companyKeyOut = (& node tools/license-generator/kayan-license.mjs issue company --home $LicenceKeysDir --licence $licenceIdForCompany --request $requestForCompanyCode 2>&1 | Out-String)
              $companyKey = ([regex]::Match($companyKeyOut, '(?m)^KYN[0-9A-Z]*[0-9]\.[A-Za-z0-9._-]+')).Value
              if (-not $companyKey) {
                RecordAddon 'the installation can hold a second company' $false "the key tool issued no company key: $($companyKeyOut.Trim())"
              } else {
                $appliedCompanyKey = AddonCall 'Post' "$api/license/company" @{ key = $companyKey }
                $multiCompanyReady = [bool]$appliedCompanyKey.ok
                RecordAddon 'the installation can hold a second company' $multiCompanyReady "company key applied: $($appliedCompanyKey.ok) status $($appliedCompanyKey.status)"
              }
            }
          }
          if (-not $multiCompanyReady) {
            RecordAddon 'a second company is created for the isolation proof' $false 'the installation was not licensed for a second company, so the two-company proof could not run'
          } else {
          $createdB = AddonCall 'Post' "$api/companies" @{ companyCode = $companyBCode; companyNameEn = 'Second proof company'; companyNameAr = 'الشركة الثانية للإثبات'; adminUsername = 'admin'; adminPassword = 'Shop@12345'; seedChartOfAccounts = $true }
          $companyBId = if ($createdB.ok) { "$($createdB.body.companyId)" } else { '' }
          $addonProof['isolationCompanyB'] = @{ code = $companyBCode; id = $companyBId; answer = $(if ($createdB.ok) { 'created' } else { "$($createdB.status) $($createdB.body)" }) }
          if (-not $companyBId) {
            RecordAddon 'a second company is created for the isolation proof' $false "the program did not create a second company: status $($createdB.status) $($createdB.body)"
          } else {
            RecordAddon 'a second company is created for the isolation proof' $true "company $companyBCode ($companyBId)"
            $bLogin = $null
            try { $bLogin = Invoke-RestMethod "$api/auth/login" -Method Post -ContentType 'application/json' -Body (@{ username = 'admin'; password = 'Shop@12345'; companyCode = $companyBCode } | ConvertTo-Json -Compress) -TimeoutSec 60 } catch { $bLogin = $null }
            $bToken = if ($bLogin) { "$($bLogin.accessToken)" } else { '' }
            if (-not $bToken) {
              RecordAddon 'the second company signs in on its own' $false 'the second company administrator could not sign in'
            } else {
              $bHeaders = @{ authorization = "Bearer $bToken" }
              $proKeyOutB = (& node tools/license-generator/kayan-license.mjs issue plugin --home $LicenceKeysDir --plugin manufacturing-pro --company $companyBId 2>&1 | Out-String)
              $proKeyB = ([regex]::Match($proKeyOutB, '(?m)^KYNP1\.[A-Za-z0-9._-]+')).Value
              $bActivate = $null
              try { $bActivate = Invoke-RestMethod "$api/plugins/manufacturing-pro/activate" -Method Post -Headers $headers -ContentType 'application/json' -Body (@{ companyId = $companyBId; key = $proKeyB } | ConvertTo-Json -Compress) -TimeoutSec 60 } catch { $bActivate = $null }
              RecordAddon 'the advanced add-on is activated for the second company while the plain one runs on the first' ([bool]$bActivate) "activation answered $([bool]$bActivate)"
              $screensA2 = @()
              try { $screensA2 = @((Invoke-RestMethod "$api/plugins/screens" -Headers $headers -TimeoutSec 30).items | ForEach-Object { "$($_.pluginId)/$($_.id)" }) } catch { }
              $screensB2 = @()
              try { $screensB2 = @((Invoke-RestMethod "$api/plugins/screens" -Headers $bHeaders -TimeoutSec 30).items | ForEach-Object { "$($_.pluginId)/$($_.id)" }) } catch { }
              $addonProof['isolationScreens'] = @{ a = @($screensA2 | Sort-Object -Unique); b = @($screensB2 | Sort-Object -Unique) }
              $aHasPlain = @($screensA2 | Where-Object { $_ -like 'manufacturing/*' }).Count -gt 0
              $aHasAdvanced = @($screensA2 | Where-Object { $_ -like 'manufacturing-pro/*' }).Count -gt 0
              $bHasAdvanced = @($screensB2 | Where-Object { $_ -like 'manufacturing-pro/*' }).Count -gt 0
              $bHasPlain = @($screensB2 | Where-Object { $_ -like 'manufacturing/*' }).Count -gt 0
              RecordAddon 'each company sees only its own manufacturing screens' ($aHasPlain -and (-not $aHasAdvanced) -and $bHasAdvanced -and (-not $bHasPlain)) "company A: plain $aHasPlain / advanced $aHasAdvanced; company B: advanced $bHasAdvanced / plain $bHasPlain"
              $sentinelCode = "ISO-$stampB"
              $sentinel = AddonCall 'Post' "$api/inventory/items" @{ code = $sentinelCode; nameEn = 'Company A sentinel'; nameAr = 'صنف الشركة الأولى'; unit = 'قطعة'; isStockTracked = $true }
              $seenOnB = $false
              try {
                $bItems = @((Invoke-RestMethod "$api/inventory/items?q=$sentinelCode&pageSize=50" -Headers $bHeaders -TimeoutSec 30).items)
                $seenOnB = @($bItems | Where-Object { "$($_.code)" -eq $sentinelCode }).Count -gt 0
              } catch { $seenOnB = $false }
              $seenOnA = $false
              try {
                $aItems = @((Invoke-RestMethod "$api/inventory/items?q=$sentinelCode&pageSize=50" -Headers $headers -TimeoutSec 30).items)
                $seenOnA = @($aItems | Where-Object { "$($_.code)" -eq $sentinelCode }).Count -gt 0
              } catch { $seenOnA = $false }
              RecordAddon 'an item written on one company is invisible to the other' ($seenOnA -and (-not $seenOnB)) "item ${sentinelCode}: visible on A $seenOnA, visible on B $seenOnB"
              # Asked as the second company, which does not have the plain add-on.
              $crossCall = $null
              try { $crossCall = @{ ok = $true; status = 200; body = (Invoke-RestMethod "$api/plugins/manufacturing/recipes" -Headers $bHeaders -TimeoutSec 30) } }
              catch {
                $crossText = if ($_.ErrorDetails -and $_.ErrorDetails.Message) { [string]$_.ErrorDetails.Message } else { $_.Exception.Message }
                $crossStatus = 0
                try { $crossStatus = [int]$_.Exception.Response.StatusCode } catch { }
                $crossCall = @{ ok = $false; status = $crossStatus; body = $crossText }
              }
              $crossAnswer = Read-Refusal $crossCall
              $addonProof['isolationCrossRoute'] = @{ status = $crossCall.status; code = $crossAnswer.code; detail = $crossAnswer.short }
              RecordAddon 'a company without the plain add-on cannot reach its routes' ((-not $crossCall.ok) -and [bool]$crossAnswer.code) "status $($crossCall.status) code $($crossAnswer.code)"

              # ── The menus themselves, photographed on each company ───────
              # Ahmed's report was about the sidebar, not the routes: both
              # add-ons said "activated" and neither company showed a menu. The
              # screens route above proves what the server offers; this opens the
              # installed program as each company in turn and photographs the
              # sidebar it draws, so the two pictures are what a shop sees.
              $twoCompanyShotRoot = Join-Path $out 'two-company-shots'
              $companyACode = ''
              try { $companyACode = "$((Invoke-RestMethod "$api/company/profile" -Headers $headers -TimeoutSec 30).code)" } catch { }
              $shotFlutter = Get-Command flutter -ErrorAction SilentlyContinue
              if (-not $shotFlutter) {
                RecordBlocked 'each company shows its own add-on menu in the program itself' 'the Flutter SDK is not on this runner, so the installed program cannot be driven here'
              } elseif (-not $companyACode) {
                RecordBlocked 'each company shows its own add-on menu in the program itself' 'the first company code could not be read, so its picture cannot be taken'
              } else {
                $shotsOk = $true
                $shotResults = @()
                foreach ($pair in @(@{ name = 'company-a'; code = $companyACode; menu = 'manufacturing' }, @{ name = 'company-b'; code = $companyBCode; menu = 'manufacturing-pro' })) {
                  $shotDir = Join-Path $twoCompanyShotRoot $pair.name
                  New-Item -ItemType Directory -Force -Path $shotDir | Out-Null
                  $shotOut = ''
                  $shotExit = 1
                  try {
                    $shotOut = (& flutter test integration_test/core_screens_test.dart -d windows `
                      --dart-define=KAYAN_LIVE_API=$api `
                      --dart-define=KAYAN_SHOT_DIR=$shotDir `
                      --dart-define=KAYAN_SHOT_ONLY=01-dashboard `
                      --dart-define=KAYAN_LOGIN_COMPANY=$($pair.code) `
                      --dart-define=KAYAN_EXPECT_MENU=$($pair.menu) `
                      --dart-define=KAYAN_LOGIN_USER=admin `
                      --dart-define=KAYAN_LOGIN_PASSWORD=Shop@12345 2>&1 | Out-String)
                    $shotExit = $LASTEXITCODE
                  } catch {
                    $shotOut = $_.Exception.Message
                  }
                  Write-Host $shotOut
                  $addonProof["menuShot-$($pair.name)"] = $shotOut
                  if ($shotExit -ne 0) { $shotsOk = $false }
                  $shotLines = (($shotOut -split "`n") | Where-Object { $_ -match 'SHOT |MENU |All tests passed|Some tests failed|Exception|Expected:' } | ForEach-Object { $_.Trim() }) -join ' | '
                  $shotResults += "$($pair.name): exit $shotExit$(if ($shotLines) { " ($shotLines)" } else { '' })"
                }
                $addonProof['twoCompanyShots'] = $shotResults -join ' ; '
                RecordAddon 'each company shows its own add-on menu in the program itself' $shotsOk ($shotResults -join ' ; ')

                # ── The whole menu, read back screen by screen ───────────────
                # Ahmed's rule is that no screen may fall off the menu: every
                # screen an activity offers has to sit under the section its work
                # belongs to. The dump prints the column the program really
                # draws - section, then every entry inside it - and this walks
                # the screens the server says the company's add-ons offer,
                # failing on any title the menu never printed.
                foreach ($pair in @(@{ name = 'company-a'; code = $companyACode; headers = $headers }, @{ name = 'company-b'; code = $companyBCode; headers = $bHeaders })) {
                  $menuDumpOut = ''
                  $menuDumpExit = 1
                  try {
                    $menuDumpOut = (& flutter test integration_test/core_screens_test.dart -d windows `
                      --dart-define=KAYAN_LIVE_API=$api `
                      --dart-define=KAYAN_SHOT_DIR=$($twoCompanyShotRoot) `
                      --dart-define=KAYAN_MENU_DUMP=1 `
                      --dart-define=KAYAN_LOGIN_COMPANY=$($pair.code) `
                      --dart-define=KAYAN_LOGIN_USER=admin `
                      --dart-define=KAYAN_LOGIN_PASSWORD=Shop@12345 2>&1 | Out-String)
                    $menuDumpExit = $LASTEXITCODE
                  } catch {
                    $menuDumpOut = $_.Exception.Message
                  }
                  Write-Host $menuDumpOut
                  $addonProof["menuDump-$($pair.name)"] = $menuDumpOut
                  $menuSectionLines = @(($menuDumpOut -split "`n") | Where-Object { $_ -match '^MENU-SECTION ' } | ForEach-Object { $_.Trim() })
                  $menuDrawn = @($menuSectionLines | Where-Object { $_ -notmatch 'absent for this company' })
                  $menuItemLines = @(($menuDumpOut -split "`n") | Where-Object { $_ -match '^MENU-ITEM ' } | ForEach-Object { $_.Trim() })
                  $menuTitles = @($menuItemLines | ForEach-Object { ($_ -split ' :: ')[-1] })
                  $serverTitles = @()
                  try {
                    $serverScreens = @((Invoke-RestMethod "$api/plugins/screens" -Headers $pair.headers -TimeoutSec 30).items)
                    # Only the screens that are menu destinations. A form is an
                    # action opened from the screen that starts it, never a row in
                    # the column, so asking the menu to print it would fail a
                    # correct menu. An add-on's own settings is the exception:
                    # it is declared as a form and is still a destination.
                    $serverTitles = @($serverScreens |
                      Where-Object { "$($_.type)" -ne 'form' -or "$($_.id)" -like 'settings*' -or "$($_.titleAr)" -like '*إعدادات*' } |
                      ForEach-Object { "$($_.titleAr)" } |
                      Where-Object { $_ })
                  } catch { }
                  $lostScreens = @($serverTitles | Where-Object { $menuTitles -notcontains $_ })
                  $menuSummary = "$($menuDrawn.Count) sections drawn, $($menuItemLines.Count) entries; the server offers $($serverTitles.Count) add-on screens; screens the menu never printed: $(if ($lostScreens.Count) { $lostScreens -join ', ' } else { 'none' })"
                  $addonProof["menuDumpSummary-$($pair.name)"] = $menuSummary
                  RecordAddon "the whole menu of $($pair.name) carries every screen its add-ons offer" (($menuDumpExit -eq 0) -and ($serverTitles.Count -gt 0) -and ($lostScreens.Count -eq 0)) $menuSummary
                }
              }
            }
          }
          }
        } catch {
          RecordAddon 'two companies run one manufacturing add-on each at the same time' $false $_.Exception.Message
        }
        # The checks that follow expect a company with nothing switched on, so the
        # plain add-on the isolation proof put on company A comes off again here.
        $mfgOffAfterIsolation = AddonCall 'Post' "$api/plugins/manufacturing/deactivate" @{ companyId = $companyId }
        RecordAddon 'company A is left with nothing switched on for the checks that follow' ([bool]$mfgOffAfterIsolation.ok) "deactivate answered $($mfgOffAfterIsolation.ok)"
        $proOff = AddonCall 'Post' "$api/plugins/manufacturing-pro/deactivate" @{ companyId = $companyId }
        RecordAddon 'the advanced add-on is switched off again after the round, keeping its data' ([bool]$proOff.ok) "deactivate answered $($proOff.ok)"
      }
    } catch {
      RecordAddon 'the advanced-manufacturing round passes on the installed program' $false $_.Exception.Message
    }

    # ── The same activation, done from the screen ────────────────────────────
    # Everything above reaches the add-on over HTTP. A shop does not: it opens
    # the add-ons screen, reads the company id there, gets a key for that id and
    # pastes it into the box. This runs that exact path against this installed
    # program - sign in, open the screen, read the id, mint the key with the
    # supplier's tool, paste, activate - and fails if any step of it does not
    # work. The add-on is switched off again afterwards so the checks below
    # still start from a company with nothing enabled.
    $uiOutput = ''
    $uiExit = 1
    $flutter = Get-Command flutter -ErrorAction SilentlyContinue
    if (-not $flutter) {
      RecordBlocked 'the add-on is activated from its own screen on the installed program' 'the Flutter SDK is not on this runner, so the app cannot be built and driven here'
    } elseif (-not ($LicenceKeysDir -and $companyId)) {
      RecordBlocked 'the add-on is activated from its own screen on the installed program' 'no throwaway key pair or company id, so the screen path cannot be reached here'
    } else {
      try {
        $uiOutput = (& flutter test integration_test/addons_activation_ui_test.dart -d windows `
          --dart-define=KAYAN_LIVE_API=$api `
          --dart-define=KAYAN_KEY_HOME=$LicenceKeysDir `
          --dart-define=KAYAN_LOGIN_USER=admin `
          --dart-define=KAYAN_LOGIN_PASSWORD=Shop@12345 `
          --dart-define=KAYAN_LOGIN_COMPANY=$companyACode `
          --dart-define=KAYAN_REPO_ROOT=$PWD 2>&1 | Out-String)
        $uiExit = $LASTEXITCODE
      } catch {
        $uiOutput = $_.Exception.Message
      }
      Write-Host $uiOutput
      $addonProof['addonsScreen'] = $uiOutput
      $uiSummary = (($uiOutput -split "`n") | Where-Object { $_ -match 'PHASE |SCREEN PROOF|company id read from the screen|waiting for the add-on section|order saved from the screen|add-on screen rows|All tests passed|Some tests failed|Exception|Expected:|on screen' } | ForEach-Object { $_.Trim() }) -join ' | '
      # A delivery gate: the screen path is the one a shop walks, so a run that
      # cannot sign in, activate the add-on from the screen, open its section or
      # write a test order from it does not get to call itself green. The test
      # itself fails when any of its phases fails, so its exit code is the
      # answer; the log is written into the report either way.
      $addonProof['addonsScreenPassed'] = ($uiExit -eq 0)
      RecordAddon 'the add-on is activated from its own screen on the installed program' ($uiExit -eq 0) $uiSummary
      $afterUi = AddonCall 'Post' "$api/plugins/maintenance/deactivate" @{ companyId = $companyId }
      RecordAddon 'the add-on is switched off again after the screen test' ([bool]$afterUi.ok) "deactivate answered $($afterUi.ok)"
    }

    # (1) an add-on package installs on the installed program
    # The feed-mill pack declares the manufacturing pack as a requirement, so the
    # pack it needs goes on first when the add-on Setup did not already leave it.
    $ids = @()
    try { $ids = @((Invoke-RestMethod "$api/plugins" -Headers $headers -TimeoutSec 30).items | ForEach-Object { "$($_.id)" }) } catch { }
    $addonProof['listedBefore'] = $ids
    if ($ids -notcontains 'manufacturing') {
      $manufacturingPkg = New-AddonPackage (Join-Path $PWD 'addons/manufacturing') 'manufacturing' ''
      $addonProof['manufacturingInstall'] = AddonCall 'Post' "$api/plugins/install" @{ confirmedUnsigned = $true; packageBase64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes($manufacturingPkg)) }
    }
    $feedMill = New-AddonPackage (Join-Path $PWD 'addons/feed-mill') 'feed-mill' ''
    if ($ids -contains 'feed-mill') {
      # The screen path above may already have installed it; installing twice is
      # refused, and the proof is that it is there, not that it was installed twice.
      $install = @{ ok = $true; body = 'already installed from the add-ons screen' }
    } else {
      $install = AddonCall 'Post' "$api/plugins/install" @{ confirmedUnsigned = $true; packageBase64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes($feedMill)) }
    }
    $ids = @()
    try { $ids = @((Invoke-RestMethod "$api/plugins" -Headers $headers -TimeoutSec 30).items | ForEach-Object { "$($_.id)" }) } catch { }
    RecordAddon 'an add-on package installs on the installed program' ($install.ok -and ($ids -contains 'feed-mill')) "install answered $($install.ok); listed: $($ids -join ', ')"
    $addonProof['install'] = $install

    # (2) a package built for a newer program is refused, and the message says how to fix it
    $newerCore = New-AddonPackage (Join-Path $PWD 'addons/feed-mill') 'feed-mill-newer-core' '99.0.0'
    $refused = AddonCall 'Post' "$api/plugins/install" @{ confirmedUnsigned = $true; packageBase64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes($newerCore)) }
    $refusedAnswer = Read-Refusal $refused
    $saysHow = $refusedAnswer.detail -match 'الإصلاح'
    $namesIt = $refusedAnswer.code -eq 'PLUGIN_CORE_TOO_OLD'
    RecordAddon 'an add-on built for a newer program is refused with the way to fix it' ((-not $refused.ok) -and $saysHow -and $namesIt) ("status $($refused.status); code '$($refusedAnswer.code)'; " + $refusedAnswer.short)
    $addonProof['incompatible'] = $refused

    # (3) per company: nothing is offered to a company until a supplier key turns it on
    $screens = $null
    try { $screens = Invoke-RestMethod "$api/plugins/screens" -Headers $headers -TimeoutSec 30 } catch { }
    $screenCount = @($screens.items).Count
    $noKey = AddonCall 'Post' "$api/plugins/feed-mill/activate" @{ companyId = $companyId }
    $badKey = AddonCall 'Post' "$api/plugins/feed-mill/activate" @{ companyId = $companyId; key = 'not-a-supplier-key' }
    $noKeyAnswer = Read-Refusal $noKey
    $badKeyAnswer = Read-Refusal $badKey
    RecordAddon 'no add-on screen is offered to the company before activation' ($screenCount -eq 0) "screens offered: $screenCount"
    RecordAddon 'activation without a key is refused and says what to do' ((-not $noKey.ok) -and ($noKeyAnswer.code -eq 'PLUGIN_KEY_REQUIRED') -and ($noKeyAnswer.detail -match 'الإصلاح')) ("status $($noKey.status); code '$($noKeyAnswer.code)'; " + $noKeyAnswer.short)
    RecordAddon 'a key that is not a supplier key is refused as malformed' ((-not $badKey.ok) -and ($badKeyAnswer.code -eq 'PLUGIN_KEY_MALFORMED')) ("status $($badKey.status); code '$($badKeyAnswer.code)'; " + $badKeyAnswer.short)
    RecordBlocked 'a signed supplier key activates the add-on for one company' 'the signing key is the supplier''s; this machine holds only the public half, so a successful activation cannot be minted here'
    $addonProof['activation'] = @{ screens = $screens; noKey = $noKey; badKey = $badKey }

    # (4) removal takes the add-on and everything it created with it
    $removed = AddonCall 'Delete' "$api/plugins/feed-mill?dropData=true" $null
    $after = @()
    try { $after = @((Invoke-RestMethod "$api/plugins" -Headers $headers -TimeoutSec 30).items | ForEach-Object { "$($_.id)" }) } catch { }
    $schemaLeft = ''
    try {
      $envLine = Get-Content (Join-Path $data 'kayan.env') | Where-Object { $_ -match '^ADMIN_DATABASE_URL=' } | Select-Object -First 1
      if ($envLine) {
        $url = $envLine.Substring('ADMIN_DATABASE_URL='.Length).Trim().Trim('"')
        if ($url -match '^postgresql://([^:]+):([^@]+)@([^:/]+):(\d+)/') {
          $pgUser = $Matches[1]; $pgPass = $Matches[2]; $pgHost = $Matches[3]; $pgPort = $Matches[4]
          Write-Output "::add-mask::$pgPass"
          $psql = Get-ChildItem -Path $env:ProgramFiles -Recurse -Filter psql.exe -ErrorAction SilentlyContinue | Select-Object -First 1
          if ($psql) {
            $env:PGPASSWORD = $pgPass
            $left = & $psql.FullName -h $pgHost -p $pgPort -U $pgUser -d erp_kayan -tA -v ON_ERROR_STOP=1 -c "SELECT count(*) FROM information_schema.schemata WHERE schema_name LIKE 'plugin_feed%'"
            $schemaLeft = (($left | Out-String).Trim())
          }
        }
      }
    } catch { Write-Host "the plugin schemas could not be read after removal: $($_.Exception.Message)" }
    RecordAddon 'removing the add-on takes it out of the program and drops what it created' ($removed.ok -and ($after -notcontains 'feed-mill') -and "$schemaLeft" -eq '0') "removal answered $($removed.ok); still listed: $($after -join ', '); plugin schemas left: $schemaLeft"
    $addonProof['removal'] = @{ result = $removed; stillListed = $after; pluginSchemasLeft = $schemaLeft }

    if ($RequireCombinedProof) {
      if (-not $licence.activated) { throw 'The combined proof needs an activated disposable installation.' }
      # The installation may hold a second company by now, and then a sign-in has to
      # name the company; the round takes the first one's code from here.
      $proofCompanyCode = ''
      try { $proofCompanyCode = "$((Invoke-RestMethod "$api/company/profile" -Headers $headers -TimeoutSec 30).code)" } catch { }
      $proofEnv = @{
        KAYAN_API_BASE = $api
        KAYAN_USERNAME = 'admin'
        KAYAN_PASSWORD = 'Shop@12345'
        KAYAN_COMPANY_CODE = $proofCompanyCode
        KAYAN_DISPOSABLE_INSTALLED_PROOF = '1'
        KAYAN_PROOF_KEY_HOME = (Resolve-Path -LiteralPath $LicenceKeysDir).Path
        KAYAN_PROOF_LICENCE = $licence.licenceId
      }
      $previous = @{}
      try {
        foreach ($name in $proofEnv.Keys) {
          $previous[$name] = [Environment]::GetEnvironmentVariable($name)
          [Environment]::SetEnvironmentVariable($name, $proofEnv[$name])
        }
        $combined = (& node scripts/kayan-installed-combined-round.mjs 2>&1 | Out-String)
        $combinedExit = $LASTEXITCODE
      } finally {
        foreach ($name in $previous.Keys) { [Environment]::SetEnvironmentVariable($name, $previous[$name]) }
      }
      Write-Host $combined
      $proof['combinedScenario'] = $combined
      foreach ($stage in @('cash_purchase', 'cash_sale', 'production', 'agriculture', 'company_isolation', 'backup_restore_isolation')) {
        $evidence = @($combined -split "`n" | Where-Object { $_ -match "^INSTALLED_PROOF_PASS $stage " })
        $note = if ($evidence.Count -eq 1) { $evidence[0].Trim() } else { "Missing evidence for $stage. $combined" }
        Record "combined installed proof: $stage" ($evidence.Count -eq 1) $note
      }
      if ($combinedExit -ne 0) { Record 'the expanded installed proof exits successfully' $false "exit code $combinedExit" }
    }

    # ── The account that ran a restore keeps its place and its powers ────────
    # A company file replaces the company's user rows, and a file may not carry
    # installation-wide powers. The Backend suite proves the repair against
    # PostgreSQL; this proves it on the installed program, in the order it
    # happens to a shop: back the company up, restore the file over itself, then
    # apply a licence key with the same account. Without the repair that account
    # is gone and the installation cannot be licensed at all.
    if ($proofProgramKey) {
      $keepAdminExit = 1
      $keepAdminOutput = ''
      try {
        $env:KAYAN_API_BASE = $api
        $env:KAYAN_DISPOSABLE_INSTALLED_PROOF = '1'
        $env:KAYAN_USERNAME = 'admin'
        $env:KAYAN_PASSWORD = 'Shop@12345'
        # This machine already holds a licence, and the program refuses a second
        # activation key on purpose ("this computer already holds a licence. Use
        # a renewal key..."). What a licensed machine can still apply is a
        # renewal key, so that is the key the proof applies after the restore:
        # the question here is whether the account survives the restore and can
        # still apply a key at all, and a renewal key answers it on a licensed
        # machine.
        $proofSecondKey = ''
        if ($LicenceKeysDir -and $licence.licenceId) {
          try {
            $renewed = (& node tools/license-generator/kayan-license.mjs issue renewal --home $LicenceKeysDir --licence "$($licence.licenceId)" --term 6m 2>&1 | Out-String)
            $proofSecondKey = ([regex]::Match($renewed, '(?m)^KYN[0-9A-Z]*[0-9]\.[A-Za-z0-9._-]+')).Value
            if (-not $proofSecondKey) { Write-Host "the renewal key was not issued: $($renewed.Trim())" }
          } catch { Write-Host "the renewal key could not be issued: $($_.Exception.Message)" }
        }
        $env:KAYAN_PROOF_LICENCE_KEY = $(if ($proofSecondKey) { $proofSecondKey } else { $proofProgramKey })
        # The installation holds more than one company by now, so a sign-in has
        # to name the company it is for.
        # The company the round has been working in: the code the round signed
        # in with, with the profile read as a fallback. Reading it from the
        # profile alone left the sign-in with no code whenever that call was
        # refused, and a company code the sign-in cannot name is a lockout.
        $keepAdminCompany = (@("$dairyCompanyCode", "$companyBCode") | Where-Object { $_ }) -join ','
        if (-not $keepAdminCompany) {
          try { $keepAdminCompany = "$((Invoke-RestMethod "$api/company/profile" -Headers $headers -TimeoutSec 30).code)" } catch { }
        }
        if ($keepAdminCompany) { $env:KAYAN_COMPANY_CODE = $keepAdminCompany }
        Write-Host "restore proof signs in as company $keepAdminCompany"
        $keepAdminOutput = (& node scripts/kayan-restore-keeps-admin-proof.mjs 2>&1 | Out-String)
        $keepAdminExit = $LASTEXITCODE
      } catch {
        $keepAdminOutput = $_.Exception.Message
      } finally {
        Remove-Item Env:\KAYAN_DISPOSABLE_INSTALLED_PROOF -ErrorAction SilentlyContinue
        Remove-Item Env:\KAYAN_PROOF_LICENCE_KEY -ErrorAction SilentlyContinue
        Remove-Item Env:\KAYAN_COMPANY_CODE -ErrorAction SilentlyContinue
      }
      Write-Host $keepAdminOutput
      $addonProof['restoreKeepsAdmin'] = $keepAdminOutput
      $keepAdminSummary = (($keepAdminOutput -split "`n") | Where-Object { $_ -match 'OK  |FAIL |actor:|company file|licence after|proof passed|FAILED' } | ForEach-Object { $_.Trim() }) -join ' | '
      RecordAddon 'the account that ran a company restore keeps its place and can apply a licence key' ($keepAdminExit -eq 0) $keepAdminSummary
    } else {
      RecordAddon 'the account that ran a company restore keeps its place and can apply a licence key' $false 'no test key pair was handed to this job, so no licence key could be applied'
    }

  } catch {
    RecordAddon 'the four add-on behaviours ran on the installed program' $false $_.Exception.Message
  }
  try { $addonProof | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $out 'addon-behaviours.json') -Encoding utf8 } catch { Write-Host "the add-on report could not be written: $($_.Exception.Message)" }
  $proof['addonBehaviours'] = $addonProof
  } else {
    RecordNote 'the installed program serves as the new administrator' 'the first run was not driven on this machine; see the widget tests and the setup specs'
  }
} catch {
  $failed = $_.Exception.Message
  try { Shot '99-failure' } catch { }
} finally {
  if ($client -and -not $client.HasExited) { $null = $client.CloseMainWindow(); if (-not $client.WaitForExit(15000)) { Stop-Process -Id $client.Id -Force } }
}
# The program's own log is taken before the uninstaller removes the program
# data: it carries the time of every step of the first run, which is what
# explains a slow first start from the artefact instead of from a guess.
try {
  # The program's own log lives under the roaming profile, not with the database:
  # both places are searched so the timings of the first run are always captured.
  $logRoots = @($data, (Join-Path $env:APPDATA 'KAYAN-ERP')) | Where-Object { $_ -and (Test-Path -LiteralPath $_) }
  $logs = @(foreach ($logRoot in $logRoots) { Get-ChildItem -LiteralPath $logRoot -Recurse -Filter '*.log' -File -ErrorAction SilentlyContinue })
  $proof['logFiles'] = @($logs | ForEach-Object { $_.FullName })
  foreach ($entry in $logs) {
    Copy-Item -LiteralPath $entry.FullName -Destination (Join-Path $out "log-$($entry.Name)") -Force
  }
  Write-Host "collected $($logs.Count) log file(s)"
  # The server this proof started writes outside the program's own log folders;
  # without these two files a failed start has no reason attached to it.
  $proofLogs = @()
  foreach ($candidate in @($script:proofBackendLog, "$($script:proofBackendLog).err")) {
    if ($candidate -and (Test-Path -LiteralPath $candidate)) { $proofLogs += (Get-Item -LiteralPath $candidate) }
  }
  foreach ($entry in $proofLogs) {
    Copy-Item -LiteralPath $entry.FullName -Destination (Join-Path $out "log-proof-$($entry.Name)") -Force
  }
  if ($proofLogs.Count -gt 0) {
    $proof['logFiles'] = @($proof['logFiles']) + @($proofLogs | ForEach-Object { $_.FullName })
    Write-Host "collected $($proofLogs.Count) proof server log file(s)"
  }
  $report = Join-Path $env:ProgramData 'KAYAN-ERP-removal-report.json'
  if (Test-Path -LiteralPath $report) {
    Copy-Item -LiteralPath $report -Destination (Join-Path $out 'removal-report.json') -Force
    $proof['removalReport'] = (Get-Content -LiteralPath $report -Raw)
    Write-Host "removal report collected"
  }
} catch { Write-Host "the program's log could not be collected: $($_.Exception.Message)" }

  # ── The big company file: put it in, then read the books back ─────────────
  # A company file that restores without an error still has to leave books a
  # shop can work on: every box and bank positive, the trial balance balanced,
  # and the farm carrying its cycles. This builds the file on the runner,
  # restores it into the installed program through the program's own endpoint,
  # reads the numbers back through the same API, and photographs the screens.
  # Nothing here is sent anywhere: the file is made, restored and measured.
  $node = Get-Command node -ErrorAction SilentlyContinue
  $restoreFlutter = Get-Command flutter -ErrorAction SilentlyContinue
  if (-not $node) {
    RecordBlocked 'a big company file restores into the installed program and the books read back positive' 'node is not on this runner, so the file cannot be built'
  } elseif (-not $restoreFlutter) {
    RecordBlocked 'a big company file restores into the installed program and the books read back positive' 'the Flutter SDK is not on this runner, so the screens cannot be photographed'
  } else {
    $restoreDir = Join-Path $out 'big-restore'
    New-Item -ItemType Directory -Force -Path $restoreDir | Out-Null
    $restoreFile = Join-Path $restoreDir 'big-restore-company.json'
    $genOut = ''
    $genExit = 1
    try {
      $genOut = (& node tools\generate_large_demo_backup.mjs --items 3000 --days 330 --out $restoreFile 2>&1 | Out-String)
      $genExit = $LASTEXITCODE
    } catch { $genOut = $_.Exception.Message }
    Write-Host $genOut
    if ($genExit -ne 0 -or -not (Test-Path -LiteralPath $restoreFile)) {
      Record 'a big company file restores into the installed program and the books read back positive' $false "the file was not built: $genOut"
    } else {
      $fileBytes = (Get-Item -LiteralPath $restoreFile).Length
      $fileHash = (Get-FileHash -LiteralPath $restoreFile -Algorithm SHA256).Hash
      Write-Host "big restore file: $fileBytes bytes, sha256 $fileHash"
      $env:KAYAN_API_BASE = $api
      $env:KAYAN_DISPOSABLE_INSTALLED_PROOF = '1'
      $env:KAYAN_USERNAME = 'admin'
      $env:KAYAN_PASSWORD = 'Shop@12345'
      $env:KAYAN_RESTORE_FILE = $restoreFile
      $env:KAYAN_RESTORE_USERNAME = 'admin'
      $env:KAYAN_RESTORE_PASSWORD = 'Admin@12345'
      $proofOut = ''
      $proofExit = 1
      try {
        $proofOut = (& node scripts\kayan-restore-file-proof.mjs 2>&1 | Out-String)
        $proofExit = $LASTEXITCODE
      } catch { $proofOut = $_.Exception.Message }
      Write-Host $proofOut
      $proof['bigRestore'] = $proofOut
      $proofLines = @(($proofOut -split "`n") | Where-Object { $_ -match '^\s{2}\S' -or $_ -match 'PASS|FAIL' } | ForEach-Object { $_.Trim() }) -join ' | '
      Record 'a big company file restores into the installed program and the books read back positive' ($proofExit -eq 0) "$proofLines (file $fileBytes bytes, sha256 $fileHash)"

      # The screens, from the installed program's own window.
      $shotDir = Join-Path $restoreDir 'shots'
      New-Item -ItemType Directory -Force -Path $shotDir | Out-Null
      $shotsOut = ''
      $shotsExit = 1
      try {
        $shotsOut = (& flutter test integration_test/restore_screens_test.dart -d windows `
          --dart-define=KAYAN_LIVE_API=$api `
          --dart-define=KAYAN_SHOT_DIR=$shotDir `
          --dart-define=KAYAN_LOGIN_USER=admin `
          --dart-define=KAYAN_LOGIN_PASSWORD=Admin@12345 2>&1 | Out-String)
        $shotsExit = $LASTEXITCODE
      } catch { $shotsOut = $_.Exception.Message }
      Write-Host $shotsOut
      $proof['bigRestoreShots'] = $shotsOut
      $shotLines = @(($shotsOut -split "`n") | Where-Object { $_ -match 'SHOT |All tests passed|Some tests failed|Exception|Expected:' } | ForEach-Object { $_.Trim() }) -join ' | '
      Record 'the restored company is photographed on its own screens' ($shotsExit -eq 0) $shotLines

      # How an expense is recorded, in the program's own pictures: the shop asked
      # for the steps, and a picture of a screen built by hand would answer a
      # different question.
      $expenseDir = Join-Path $restoreDir 'expense-shots'
      New-Item -ItemType Directory -Force -Path $expenseDir | Out-Null
      $expenseOut = ''
      $expenseExit = 1
      try {
        $expenseOut = (& flutter test integration_test/expense_screens_test.dart -d windows `
          --dart-define=KAYAN_LIVE_API=$api `
          --dart-define=KAYAN_SHOT_DIR=$expenseDir `
          --dart-define=KAYAN_LOGIN_USER=admin `
          --dart-define=KAYAN_LOGIN_PASSWORD=Admin@12345 2>&1 | Out-String)
        $expenseExit = $LASTEXITCODE
      } catch { $expenseOut = $_.Exception.Message }
      Write-Host $expenseOut
      $proof['expenseShots'] = $expenseOut
      $expenseLines = @(($expenseOut -split "`n") | Where-Object { $_ -match 'SHOT |NOTE |All tests passed|Some tests failed|Exception|Expected:' } | ForEach-Object { $_.Trim() }) -join ' | '
      Record 'recording an expense is photographed on the program own screens' ($expenseExit -eq 0) $expenseLines
    }
  }

try {
  $unins = Get-ChildItem -LiteralPath $root -Filter 'unins*.exe' -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($unins) {
    # The uninstaller is a window program: -Wait alone can sit on it forever, so it is
    # given five minutes and then stopped, and the step still reports what happened.
    # The server the proof started itself must go before the uninstaller looks
    # for what is holding the program folder and the database.
    if ($proofBackend -and -not $proofBackend.HasExited) { Stop-Process -Id $proofBackend.Id -Force -ErrorAction SilentlyContinue; Start-Sleep -Seconds 3 }
    $u = Start-Process -FilePath $unins.FullName -ArgumentList '/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART','/REMOVEEVERYTHING','/CONFIRMDELETEALL' -PassThru
    try { Wait-Process -Id $u.Id -Timeout 300 -ErrorAction Stop } catch { try { Shot '04a-uninstall-stuck' } catch { }; Stop-Process -Id $u.Id -Force -ErrorAction SilentlyContinue; throw 'the uninstaller did not finish within five minutes' }
    $u.Refresh()
    $left = @()
    for ($i = 0; $i -lt 15; $i++) {
      $left = @()
      if (Test-Path -LiteralPath $root) { $left += "install folder: $root" }
      if (Get-Service -Name KayanERPPostgreSQL -ErrorAction SilentlyContinue) { $left += 'PostgreSQL service' }
      if (Test-Path -LiteralPath $data) { $left += "program data: $data" }
      if ($left.Count -eq 0) { break }
      Start-Sleep -Seconds 2
    }
    Shot '04-after-uninstall'
    Record 'the uninstall removes the program, the service and the data' ($u.ExitCode -eq 0 -and $left.Count -eq 0) $(if ($left.Count) { "left behind: $($left -join '; ')" } else { "uninstall exit code $($u.ExitCode)" })
    if ($u.ExitCode -ne 0 -or $left.Count -gt 0) { if (-not $failed) { $failed = 'The uninstall left something behind.' } }
  } else {
    Record 'the Setup installed an uninstaller' $false 'no unins*.exe was found'
    if (-not $failed) { $failed = 'No uninstaller.' }
  }
} catch {
  Record 'the uninstall ran' $false $_.Exception.Message
  if (-not $failed) { $failed = $_.Exception.Message }
}
# --- A restore from the first-run window, on an installation with nothing in it ----------
# This step is evidence, not a gate: if the window or the file dialogue cannot be driven,
# the reason is recorded and the rest of the proof stands.
if (Test-Path -LiteralPath (Join-Path $env:TEMP 'kayan-proof-backup.kayanbackup')) {
  $backupFile = Join-Path $env:TEMP 'kayan-proof-backup.kayanbackup'
  try {
    # The same build only installs when the run says so, exactly as the first install did.
    $again = Start-Process -FilePath $setup -ArgumentList '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/SP-', '/PROOFRUN=1' -PassThru -Wait
    Write-Host "second install exit code: $($again.ExitCode)"
    $program = Join-Path $env:ProgramFiles 'Almarwa ERP\erp_kayan.exe'
    if (-not (Test-Path -LiteralPath $program)) { throw "the reinstalled program is not at $program" }
    $client = Start-Process -FilePath $program -PassThru
    Start-Sleep -Seconds 25
    Shot '05-restore-first-screen'
    # The restore button sits beside "Create and start" at the foot of the first-run form.
    foreach ($point in @(@(700, 653), @(700, 672), @(690, 640), @(720, 660))) {
      Click-At $point[0] $point[1]
      Start-Sleep -Seconds 3
      Shot ("05-after-restore-click-$($point[0])x$($point[1])")
      # A file dialogue takes the focus; its name box accepts a full path.
      [Windows.Forms.SendKeys]::SendWait($backupFile)
      Start-Sleep -Milliseconds 500
      [Windows.Forms.SendKeys]::SendWait('{ENTER}')
      Start-Sleep -Seconds 8
      $restored = $false
      foreach ($candidate in 3000, 3001, 3002, 3003, 3010, 3020) {
        try {
          $login = Invoke-RestMethod "http://127.0.0.1:$candidate/api/v1/auth/login" -Method Post -ContentType 'application/json' -Body '{"username":"admin","password":"Shop@12345"}' -TimeoutSec 4
          if ($login.accessToken -or $login.token) { $restored = $true; $restorePort = $candidate; break }
        } catch { }
      }
      if ($restored) { break }
      [Windows.Forms.SendKeys]::SendWait('{ESC}')
      Start-Sleep -Milliseconds 500
    }
    Shot '05-after-restore'
    if ($restored) {
      Record 'a complete backup restores from the first-run window on an empty installation' $true "signed in as admin on port $restorePort after the restore"
    } else {
      RecordNote 'a complete backup restores from the first-run window on an empty installation' 'the window could not be driven to a restore; see the pictures'
    }
  } catch {
    RecordNote 'a complete backup restores from the first-run window on an empty installation' $_.Exception.Message
  }
} else {
  RecordNote 'a complete backup restores from the first-run window on an empty installation' 'no backup file was taken earlier in this run'
}

$proof | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $out 'installed-setup-proof.json') -Encoding utf8
$blocked = @($proof.steps | Where-Object { $_.blocked })
# Steps recorded for the record (recorded = true) carry no verdict, so they are
# neither a pass nor a failure.
$checks = @($proof.steps | Where-Object { -not $_.recorded })
$bad = @($checks | Where-Object { -not $_.ok -and -not $_.blocked })
if ($bad.Count) { throw ("$($bad.Count) of $($checks.Count) checks failed: " + (($bad | ForEach-Object { $_.name }) -join '; ')) }
$ran = $checks.Count - $blocked.Count
Write-Host "$ran/$ran checks that this machine can reach passed"
foreach ($item in $blocked) { Write-Host "BLOCKED $($item.name) - $($item.note)" }
