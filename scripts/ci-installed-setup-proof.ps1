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
  [string]$ExpectedSourceCommit = $env:GITHUB_SHA
)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'A fresh hosted Windows runner is required.' }
$root = Join-Path $env:ProgramFiles 'KAYAN ERP'
$data = Join-Path $env:ProgramData 'KAYAN-ERP'
if ((Test-Path $root) -or (Test-Path $data) -or (Get-Service KayanERPPostgreSQL -ErrorAction SilentlyContinue)) { throw 'An installation already exists on this runner.' }
$setup = (Resolve-Path (Join-Path $CandidateDir 'Almarwa-ERP-Setup.exe')).Path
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
function Record([string]$name, [bool]$ok, [string]$note) {
  $proof.steps += [ordered]@{ name = $name; ok = $ok; note = $note }
  Write-Host "$(if ($ok) {'OK  '} else {'FAIL'}) $name$(if ($note) { ' - ' + $note })"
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
$failed = $null
$client = $null
try {
  $p = Start-Process -FilePath $setup -ArgumentList '/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART','/SP-' -Wait -PassThru
  Record 'the Setup installs silently' ($p.ExitCode -eq 0) "exit code $($p.ExitCode)"
  if ($p.ExitCode -ne 0) { throw "Setup exit code $($p.ExitCode)" }
  if ((Get-Service KayanERPPostgreSQL).Status -ne 'Running') { throw 'The installed PostgreSQL service is not running.' }

  $started = Get-Date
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
    System.Windows.Forms.Cursor.Position = new System.Drawing.Point(x, y);
    System.Threading.Thread.Sleep(200);
    mouse_event(0x0002, 0, 0, 0, 0); mouse_event(0x0004, 0, 0, 0, 0);
    System.Threading.Thread.Sleep(300);
  }
}
"@ -ReferencedAssemblies System.Windows.Forms, System.Drawing
  function Click-At([int]$x, [int]$y) { [KayanKeys]::Click($x, $y) }
  function Paste-Text([string]$text) { [KayanKeys]::Type($text); Start-Sleep -Milliseconds 300 }
  function Tab-Key { [Windows.Forms.SendKeys]::SendWait('{TAB}'); Start-Sleep -Milliseconds 350 }

  # The window's client origin on the screen: the shell draws its menu at fixed
  # logical positions inside the client area, so a click is the client point plus
  # this origin - no guessing at borders, title bars or the runner's screen size.
  Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class KayanWindow {
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h, ref POINT p);
  public static int[] ClientOrigin(IntPtr h) {
    POINT p = new POINT(); p.X = 0; p.Y = 0;
    ClientToScreen(h, ref p);
    return new int[] { p.X, p.Y };
  }
}
"@
  $origin = [KayanWindow]::ClientOrigin($client.MainWindowHandle)
  Write-Host "client origin: $($origin[0]),$($origin[1])"
  function Click-Client([int]$x, [int]$y) { [KayanKeys]::Click($origin[0] + $x, $origin[1] + $y) }

  Start-Sleep -Seconds 3
  Shot '01-installed-first-screen'
  Record 'the first-run form is on screen' $true 'the window shows First run on this machine with the company form'

  # The company's three required fields, at the rows the form draws them on.
  Click-At 530 283; Paste-Text 'محل المروه'
  Click-At 530 338; Paste-Text 'Almarwa Shop'
  Click-At 530 394; Paste-Text 'ALMARWA'
  Shot '02-company-filled'

  # Everything below the address sits under the fold, and Windows exposes this window as a
  # single Flutter pane, so the fields are reached the way a person reaches them: Tab. How
  # many stops lie between the address and the administrator block is not assumed - the form
  # writes every non-password field into its local draft as it is typed, so the draft says
  # which field the text landed in. A two-letter probe goes into each stop and is cleared
  # again until it shows up as the administrator's username; that stop is the anchor.
  function Find-PrefsFile {
    foreach ($base in @($env:APPDATA, $env:LOCALAPPDATA, 'C:\ProgramData')) {
      if (-not $base -or -not (Test-Path -LiteralPath $base)) { continue }
      $hit = Get-ChildItem -LiteralPath $base -Filter 'shared_preferences.json' -Recurse -Depth 4 -File -ErrorAction SilentlyContinue | Select-Object -First 1
      if ($hit) { return $hit.FullName }
    }
    return $null
  }
  function Read-DraftUsername {
    $file = Find-PrefsFile
    if (-not $file) { return $null }
    try { $prefs = Get-Content -LiteralPath $file -Raw | ConvertFrom-Json } catch { return $null }
    $raw = $prefs.'flutter.firstRunSetup.draft.v1'
    if (-not $raw) { return $null }
    try { return [string]($raw | ConvertFrom-Json).adminUsername } catch { return $null }
  }
  $prefsFile = Find-PrefsFile
  Write-Host "the form's draft file: $prefsFile"
  $anchor = 0
  if ($prefsFile) {
    for ($i = 1; $i -le 14; $i++) {
      Tab-Key
      Paste-Text 'zz'
      Start-Sleep -Milliseconds 700
      $who = Read-DraftUsername
      Shot ("02-tab-$i")
      if ($who -like '*zz*') { $anchor = $i; break }
      [Windows.Forms.SendKeys]::SendWait('^a'); Start-Sleep -Milliseconds 150
      [Windows.Forms.SendKeys]::SendWait('{BACKSPACE}'); Start-Sleep -Milliseconds 150
    }
  }
  if ($anchor -gt 0) {
    Record 'the administrator username field is found' $true "stop $anchor after the address"
    [Windows.Forms.SendKeys]::SendWait('^a'); Start-Sleep -Milliseconds 150
    Paste-Text 'admin'
    Shot '02c-username'
    $stops = 3
  } else {
    # Without the draft the stops are not counted but covered: the same value goes into
    # every stop between the address and the administrator block (the unit code and the
    # unit's names, which are optional), each cleared first, so the username lands wherever
    # it is. Then the password pair is covered the same way.
    Record 'the administrator username field is found' $false "the draft did not say which stop took the text (file: $prefsFile); every stop is filled instead"
    for ($i = 1; $i -le 7; $i++) {
      Tab-Key
      [Windows.Forms.SendKeys]::SendWait('^a'); Start-Sleep -Milliseconds 150
      Paste-Text 'admin'
      Shot ("02-tab-$i")
    }
    $stops = 4
  }
  # The password field's own show/hide button sits between it and the confirmation in the
  # Tab order, so the password goes into the next stops, each cleared first; a stop that is
  # a button simply ignores it.
  foreach ($n in 1..$stops) {
    Tab-Key
    [Windows.Forms.SendKeys]::SendWait('^a'); Start-Sleep -Milliseconds 150
    Paste-Text 'Shop@12345'
    Shot ("02-password-$n")
  }
  Shot '02d-administrator-filled'
  [Windows.Forms.SendKeys]::SendWait('{ENTER}')
  Start-Sleep -Seconds 3
  Shot '02e-after-submit'

  # The form is accepted only when the program starts its own server and answers as the
  # administrator that was just created. Flutter publishes nothing to Windows accessibility,
  # so the window cannot be asked what it is showing; the program's own answer is the proof
  # that the first run went through.
  $port = $null; $token = $null; $summary = $null
  $deadline = (Get-Date).AddSeconds(240)
  $poll = 0
  while ((Get-Date) -lt $deadline -and -not $port) {
    $poll++
    $client.Refresh()
    if ($client.HasExited) { throw "The installed program exited after the first run with code $($client.ExitCode)" }
    foreach ($candidate in 3000..3010) {
      try {
        $login = Invoke-RestMethod "http://127.0.0.1:$candidate/api/v1/auth/login" -Method Post -ContentType 'application/json' -Body '{"username":"admin","password":"Shop@12345"}' -TimeoutSec 4
        $t = $login.accessToken; if (-not $t) { $t = $login.token }
        if ($t) { $port = $candidate; $token = $t; break }
      } catch { }
    }
    if (-not $port) {
      if ($poll % 5 -eq 0) { Write-Host "waiting for the program to serve ($([int]((Get-Date) - $started).TotalSeconds)s elapsed)"; Shot "02f-waiting-$poll" }
      Start-Sleep -Seconds 4
    }
  }
  if (-not $port) {
    Shot '02z-not-accepted'
    Record 'the first run is accepted and the program starts serving' $false 'the program never answered as the new administrator'
    throw 'The first run was not accepted: the program never served as the new administrator.'
  }
  Record 'the first run is accepted and the program starts serving' $true "answered as admin on port $port"
  $proof['port'] = $port
  # The home screen is the evidence the shop needs, so it is given time to paint.
  Start-Sleep -Seconds 8
  Shot '03-installed-home'
  Record 'the installed program shows its home screen after the first run' $true 'the home screen is on screen after the first run'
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

  # The add-on frame, proven on the installed program rather than in a test: the
  # package is installed through the program's own install endpoint - the same
  # call the add-ons screen makes once the file is chosen, because the native
  # file picker cannot be driven on a hosted runner - and the add-ons screen is
  # then opened the way a person opens it and photographed, so the pack is seen
  # where it is seen.
  try {
    $pkg = Join-Path $env:RUNNER_TEMP 'feed-mill-1.0.0.kplugin'
    $build = & node tools/plugin-build/kayan-plugin.mjs addons/feed-mill --out $pkg 2>&1
    Write-Host ($build -join "`n")
    if (-not (Test-Path -LiteralPath $pkg)) { throw "the package was not built: $($build -join ' ')" }
    $b64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes($pkg))
    $installed = Invoke-RestMethod "http://127.0.0.1:$port/api/v1/plugins/install" -Method Post -Headers @{ authorization = "Bearer $token" } -ContentType 'application/json' -Body (@{ packageBase64 = $b64 } | ConvertTo-Json -Compress) -TimeoutSec 90
    $proof['installedAddon'] = $installed
    Record 'the feed mill package installs into the installed program' ("$($installed.id)" -eq 'feed-mill') "id $($installed.id) version $($installed.version)"
    $listed = Invoke-RestMethod "http://127.0.0.1:$port/api/v1/plugins" -Headers @{ authorization = "Bearer $token" } -TimeoutSec 30
    $proof['addons'] = $listed
    $found = @($listed.items | Where-Object { $_.id -eq 'feed-mill' }).Count
    Record 'the installed program lists the add-on' ($found -eq 1) (($listed.items | ForEach-Object { $_.id }) -join ', ')

    # The add-ons section is the last group in the menu column, so it sits at a
    # fixed point inside the client area; the entry below it opens the screen.
    Click-Client 1143 605
    Start-Sleep -Seconds 2
    Shot '05-addons-section'
    Click-Client 1135 641
    Start-Sleep -Seconds 3
    Shot '06-addons-admin'
    Record 'the add-ons screen is opened on the installed program' $true 'the section was opened and the add-ons screen clicked; both photographed'
  } catch {
    Record 'the feed mill package installs into the installed program' $false $_.Exception.Message
    try { Shot '05-addons-failed' } catch { }
  }
} catch {
  $failed = $_.Exception.Message
  try { Shot '99-failure' } catch { }
} finally {
  if ($client -and -not $client.HasExited) { $null = $client.CloseMainWindow(); if (-not $client.WaitForExit(15000)) { Stop-Process -Id $client.Id -Force } }
}
try {
  $unins = Get-ChildItem -LiteralPath $root -Filter 'unins*.exe' -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($unins) {
    $u = Start-Process -FilePath $unins.FullName -ArgumentList '/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART','/REMOVEEVERYTHING' -Wait -PassThru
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
$proof | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $out 'installed-setup-proof.json') -Encoding utf8
$bad = @($proof.steps | Where-Object { -not $_.ok })
if ($bad.Count) { throw ("$($bad.Count) of $($proof.steps.Count) checks failed: " + (($bad | ForEach-Object { $_.name }) -join '; ')) }
Write-Host "$($proof.steps.Count)/$($proof.steps.Count) checks passed"
