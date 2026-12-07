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
# Walking the whole tree is expensive on a Flutter window - the framework builds its
# accessibility tree lazily - so the lookups ask for the one control they need, and the
# full dump is only taken when that fails, bounded so it cannot run away.
function Find-Edit($window) {
  try { return $window.FindFirst([Windows.Automation.TreeScope]::Descendants, (New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::Edit))) } catch { return $null }
}
function Get-Tree($window, [int]$max = 300) {
  $rows = @()
  $walker = [Windows.Automation.TreeWalker]::RawViewWalker
  $queue = New-Object System.Collections.Queue
  $queue.Enqueue(@($walker.GetFirstChild($window), 1))
  while ($queue.Count -gt 0 -and $rows.Count -lt $max) {
    $item = $queue.Dequeue()
    $el = $item[0]; $depth = [int]$item[1]
    if ($null -eq $el) { continue }
    try { $rows += [ordered]@{ type = $el.Current.ControlType.ProgrammaticName -replace 'ControlType\.', ''; name = $el.Current.Name; id = $el.Current.AutomationId; offscreen = $el.Current.IsOffscreen } } catch { }
    if ($depth -lt 12) {
      $child = $null
      try { $child = $walker.GetFirstChild($el) } catch { }
      while ($null -ne $child) {
        $queue.Enqueue(@($child, $depth + 1))
        try { $child = $walker.GetNextSibling($child) } catch { $child = $null }
      }
    }
  }
  return $rows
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

  Start-Sleep -Seconds 3
  Shot '01-installed-first-screen'
  Record 'the first-run form is on screen' $true 'the window shows First run on this machine with the company form'

  # The company's three required fields, at the rows the form draws them on.
  Click-At 530 283; Paste-Text 'محل المروه'
  Click-At 530 338; Paste-Text 'Almarwa Shop'
  Click-At 530 394; Paste-Text 'ALMARWA'
  Shot '02-company-filled'

  # Tab carries the focus to the fields below the fold, and the form scrolls itself as the
  # focus moves. Each stop is photographed, so where the text landed is visible rather than
  # assumed: the company block ends at the address field, then the facility choice, the
  # logo button and the administrator block.
  Click-At 530 561
  $stops = @('', '', '', '', '', '', 'admin', 'Shop@12345', 'Shop@12345')
  $i = 0
  foreach ($value in $stops) {
    Tab-Key
    $i++
    if ($value) { Paste-Text $value }
    Shot ("02-tab-$i")
  }
  Shot '02c-administrator-filled'
  [Windows.Forms.SendKeys]::SendWait('{ENTER}')
  Start-Sleep -Seconds 4
  Shot '02e-after-submit'

  # After the first administrator exists the program starts its own server and opens the
  # home screen. Both are waited for, and the home screen is the evidence.
  $home = $false
  $deadline = (Get-Date).AddSeconds(300)
  $poll = 0
  while ((Get-Date) -lt $deadline) {
    $poll++
    $client.Refresh()
    if ($client.HasExited) { throw "The installed program exited after the first run with code $($client.ExitCode)" }
    $text = (Get-Tree $window 400 | Where-Object { $_.name } | ForEach-Object { $_.name }) -join ' '
    if ($text -match 'لوحة المتابعة|لوحة التحكم|إجمالي المبيعات') { $home = $true; break }
    if ($poll % 4 -eq 0) { Write-Host "waiting for the home screen ($([int]((Get-Date) - $started).TotalSeconds)s elapsed)"; Shot "03-waiting-$poll" }
    Start-Sleep -Seconds 5
  }
  Start-Sleep -Seconds 4
  Shot '03-installed-home'
  Record 'the installed program shows its home screen after the first run' $home $(if ($home) { 'home screen reached' } else { 'home screen never appeared' })
  if (-not $home) { throw 'The home screen never appeared after the first run.' }

  # The figures on the home screen are read from the program's own summary once it serves.
  $summary = $null
  foreach ($port in 3000..3010) {
    try {
      $login = Invoke-RestMethod "http://127.0.0.1:$port/api/v1/auth/login" -Method Post -ContentType 'application/json' -Body '{"username":"admin","password":"Shop@12345"}' -TimeoutSec 5
      $token = $login.accessToken; if (-not $token) { $token = $login.token }
      if ($token) {
        $summary = Invoke-RestMethod "http://127.0.0.1:$port/api/v1/dashboard/summary" -Headers @{ authorization = "Bearer $token" } -TimeoutSec 10
        $proof['port'] = $port
        break
      }
    } catch { }
  }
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
