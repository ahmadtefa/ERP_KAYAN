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
  $deadline = (Get-Date).AddSeconds(300)
  $first = $null
  $poll = 0
  while ((Get-Date) -lt $deadline) {
    $poll++
    $first = Find-Edit $window
    if ($null -ne $first) { break }
    if ($poll % 6 -eq 0) {
      Write-Host "waiting for the first-run form ($([int]((Get-Date) - $started).TotalSeconds)s elapsed, poll $poll)"
      Shot "01-waiting-$poll"
    }
    Start-Sleep -Seconds 5
  }
  Shot '01-installed-first-screen'
  $tree = Get-Tree $window
  ($tree | ForEach-Object { "$($_.type) | $($_.name) | $($_.id) | offscreen=$($_.offscreen)" }) | Set-Content -LiteralPath (Join-Path $out 'uia-tree.txt') -Encoding utf8
  Record 'the first-run form is on screen' ($null -ne $first) $(if ($null -ne $first) { "first text field: $($first.Current.Name)" } else { 'no text field appeared; see uia-tree.txt and the waiting screenshots' })
  if ($null -eq $first) { throw 'The first-run form did not appear in the window.' }

  $fields = @(
    @{ match = 'بالعربية|Arabic'; value = 'محل المروه' },
    @{ match = 'بالإنجليزية|English'; value = 'Almarwa Shop' },
    @{ match = 'كود الشركة|Code'; value = 'ALMARWA' },
    @{ match = 'اسم المستخدم|Username'; value = 'admin' },
    @{ match = 'تأكيد|Confirm'; value = 'Shop@12345' },
    @{ match = 'كلمة السر|Password'; value = 'Shop@12345' }
  )
  $filled = @()
  foreach ($field in $fields) {
    $hit = $window.FindAll([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.Condition]::TrueCondition) |
      Where-Object { $_.Current.ControlType -eq [Windows.Automation.ControlType]::Edit -and $_.Current.Name -match $field.match } |
      Select-Object -First 1
    if (-not $hit) { Write-Host "no field matched $($field.match)"; continue }
    $done = $false
    try {
      $pattern = $hit.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern)
      $pattern.SetValue($field.value); $done = $true
    } catch { $done = $false }
    if (-not $done) {
      if (Click-Center $hit) {
        [Windows.Forms.SendKeys]::SendWait('^a')
        [Windows.Forms.SendKeys]::SendWait($field.value)
        $done = $true
      }
    }
    if ($done) { $filled += $hit.Current.Name } else { Write-Host "could not fill $($hit.Current.Name)" }
    Start-Sleep -Milliseconds 400
  }
  Record 'the owner answers the first-run form' ($filled.Count -ge 4) "filled: $($filled -join ' | ')"
  Shot '02-first-run-filled'

  $submit = $window.FindAll([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.Condition]::TrueCondition) |
    Where-Object { $_.Current.ControlType -eq [Windows.Automation.ControlType]::Button -and $_.Current.Name -match 'حفظ|إنشاء|ابدأ|متابعة|Create|Save|Start' } |
    Select-Object -First 1
  if (-not $submit) {
    $buttons = (Get-Tree $window | Where-Object { $_.type -eq 'Button' } | ForEach-Object { $_.name }) -join ' | '
    throw "No submit button was found. Buttons on screen: $buttons"
  }
  $pressed = $false
  try { $submit.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke(); $pressed = $true } catch { $pressed = Click-Center $submit }
  Record 'the first run is submitted' $pressed "button: $($submit.Current.Name)"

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
