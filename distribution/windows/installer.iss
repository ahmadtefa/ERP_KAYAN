; This script must be invoked by the build script with an explicit build kind.
; This is a labelling/accidental-bypass guard, not a security boundary against
; someone deliberately invoking ISCC with arbitrary defines and staged files.
#ifndef KayanBuildKind
  #error "Use build-installer.ps1 with an explicit validated build kind."
#endif
#if KayanBuildKind == "product"
  #define AppName "المروه"
  #define SetupBase "Almarwa-Setup"
#elif KayanBuildKind == "test-signed"
  #define AppName "المروه - TEST ONLY"
  #define SetupBase "Almarwa-TEST-ONLY-Setup"
#elif KayanBuildKind == "evaluation"
  #define AppName "المروه - EVALUATION ONLY"
  #define SetupBase "Almarwa-EVALUATION-ONLY-Setup"
#elif KayanBuildKind == "agriculture"
  ; The farm program: the same core, one edition, its own name on the desktop,
  ; in Apps & features and on the Setup file. It is a product build - licences
  ; are enforced with the same approved key - so it keeps the product-only
  ; steps above.
  #define AppName "المروه للزراعة"
  #define SetupBase "Almarwa-Agriculture-Setup"
#else
  #error "Unknown KAYAN build kind."
#endif
#define AppId "{{D1B6074C-12D1-4B4A-9F2C-650A53F15D91}"
#ifndef AppVersion
  #define AppVersion "1.0.0"
#endif
#ifndef SourceDir
  #define SourceDir "..\..\build\windows-installer-stage\KAYAN-ERP"
#endif
#ifndef OutputDir
  #define OutputDir "..\..\build\windows-installer"
#endif

[Setup]
AppId={#AppId}
AppName={#AppName}
AppVersion={#AppVersion}
AppPublisher=المروه
DefaultDirName={autopf}\Almarwa ERP
DefaultGroupName=المروه
; The destination is not offered. The uninstaller removes what it installed,
; but a user who picked an unrelated folder - C:\Tools, or a folder that
; already holds other software - would have that folder's contents removed
; with it. One fixed location avoids the question entirely.
DisableDirPage=yes
DisableProgramGroupPage=yes
OutputDir={#OutputDir}
OutputBaseFilename={#SetupBase}-{#AppVersion}-x64
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
; KAYAN ERP supports Windows 10 and Windows 11 only. The bundled PostgreSQL 17
; and Node.js 24 payloads have no supported configuration on earlier Windows,
; so Setup refuses to start there instead of installing a runtime that cannot
; run. 10.0 is Windows 10 / Windows Server 2016; Windows 11 and every later
; release report a higher build number and are covered by the same floor.
MinVersion=10.0
PrivilegesRequired=admin
; The KAYAN mark on Setup.exe itself and on the uninstall entry. setup.ico
; is staged next to this script by build-installer.ps1, which generates it
; from the approved brand image before Inno Setup runs.
SetupIconFile={#SourcePath}setup.ico
UninstallDisplayIcon={app}\erp_kayan.exe
WizardStyle=modern
Compression=lzma2/max
SolidCompression=yes
SetupLogging=yes
CloseApplications=yes
RestartApplications=no
Uninstallable=yes
UninstallDisplayName={#AppName}

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"
; The Arabic wizard text ships in this repository (languages\Arabic.isl), not in
; the Inno Setup installation: the standard compiler has no Arabic file, and a
; build that asks it for one stops for a reason unrelated to this code. The
; build script stages the file and passes its path here; without that define the
; installer is English only and still compiles.
#ifdef ArabicMessagesFile
#define HaveArabic
Name: "arabic"; MessagesFile: "compiler:Default.isl,{#ArabicMessagesFile}"
#endif

[CustomMessages]
; The company page. Both languages are spelled out here rather than left to
; the .isl files, because this page is the one place where the customer has to
; understand a decision about their data before Setup touches anything.
english.CompanyPageCaption=The company on this computer
#ifdef HaveArabic
arabic.CompanyPageCaption=الشركة على هذا الجهاز
#endif
english.CompanyPageDescription=Setup can start a new, empty company, or keep the company already on this computer. Setup never deletes company data.
#ifdef HaveArabic
arabic.CompanyPageDescription=يمكن للمُثبِّت بدء شركة جديدة فارغة، أو الاحتفاظ بالشركة الموجودة بالفعل على هذا الجهاز. لا يحذف المُثبِّت بيانات الشركة أبدًا.
#endif
english.CompanyNew=A new company (شركة جديدة)
#ifdef HaveArabic
arabic.CompanyNew=شركة جديدة (A new company)
#endif
english.CompanyExisting=An existing company (شركة موجودة)
#ifdef HaveArabic
arabic.CompanyExisting=شركة موجودة (An existing company)
#endif
; The item list on an option page shows one caption per choice, so the
; consequences of each choice are spelled out under the list, in the page's
; own sub-caption, instead of being attached to the item.
english.CompanyChoiceHint=A new company: Setup creates a brand-new empty database and the program then asks for the company and the general manager. A company already on this computer is backed up first and kept - Setup never deletes, empties or reuses it, so its data can always be recovered. No demo data is added. An existing company: every record already on this computer is kept; Setup verifies the database, backs it up, then upgrades it in place.
#ifdef HaveArabic
arabic.CompanyChoiceHint=شركة جديدة: يُنشئ المُثبِّت قاعدة بيانات جديدة فارغة، ثم يسأل البرنامج عن بيانات الشركة والمدير العام. وأي شركة موجودة على هذا الجهاز تُؤخذ لها نسخة احتياطية أولًا وتبقى كما هي — لا يحذفها المُثبِّت ولا يفرّغها ولا يعيد استخدامها، فبياناتها قابلة للاسترجاع دائمًا. ولا تُضاف بيانات تجريبية. شركة موجودة: يُحتفظ بكل البيانات الموجودة على هذا الجهاز؛ يتحقق المُثبِّت من قاعدة البيانات ويأخذ نسخة احتياطية، ثم يرقّيها في مكانها.
#endif

[Tasks]
Name: "desktopicon"; Description: "Create a desktop shortcut"; GroupDescription: "Additional shortcuts:"; Flags: checkedonce

[Files]
#if (KayanBuildKind == "product") || (KayanBuildKind == "agriculture")
; Extracted only for the pre-install comparison, before files or services change.
Source: "{#SourceDir}\public-key.pem"; Flags: dontcopy noencryption
; Extracted only for the pre-upgrade data check, before anything stops or is replaced.
Source: "{#SourceDir}\backend\scripts\check-warehouse-upgrade.mjs"; Flags: dontcopy noencryption
Source: "{#SourceDir}\pre-upgrade-check.ps1"; Flags: dontcopy noencryption
#endif
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion

[Icons]
Name: "{group}\المروه"; Filename: "{app}\erp_kayan.exe"; WorkingDir: "{app}"
; Two ways to leave this computer, and they are separate menu entries so the
; destructive one cannot be reached by mis-clicking the ordinary uninstall.
Name: "{group}\إزالة المروه (مع الاحتفاظ ببيانات الشركة)"; Filename: "{uninstallexe}"
Name: "{group}\إزالة كل شيء (حذف كل البيانات)"; Filename: "{uninstallexe}"; Parameters: "/REMOVEEVERYTHING"
Name: "{group}\إصلاح المروه"; Filename: "{app}\RepairTool.exe"; WorkingDir: "{app}"
; Reads the licence state and prints it. It changes nothing: a licence is
; only changed with a maintenance key signed by the issuer.
Name: "{group}\تقرير الترخيص"; Filename: "{app}\LicenseTool.exe"; WorkingDir: "{app}"
Name: "{group}\إصلاح المروه (سطر الأوامر)"; Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\repair-runtime.ps1"""; WorkingDir: "{app}"
Name: "{group}\تشغيل قاعدة البيانات"; Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\database-control.ps1"" -Action start"; WorkingDir: "{app}"
Name: "{group}\إيقاف قاعدة البيانات"; Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\database-control.ps1"" -Action stop"; WorkingDir: "{app}"
Name: "{group}\إعادة تشغيل قاعدة البيانات"; Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\database-control.ps1"" -Action restart"; WorkingDir: "{app}"
Name: "{autodesktop}\المروه"; Filename: "{app}\erp_kayan.exe"; WorkingDir: "{app}"; Tasks: desktopicon

[Run]
Filename: "{app}\erp_kayan.exe"; Description: "تشغيل المروه"; Flags: postinstall nowait skipifsilent runasoriginaluser

[UninstallDelete]
Type: dirifempty; Name: "{app}"

[Code]
var
  CompanyPage: TInputOptionWizardPage;
  RuntimeFailed: Boolean;

{ Preserve a failing exit status even if a post-install exception is reported
  after Inno has already marked its file-copy phase successful. }
function GetCustomSetupExitCode: Integer;
begin
  if RuntimeFailed then Result := 1 else Result := 0;
end;

{ Test installers are deliberately non-installable: the runtime still uses
  customer paths and services, so a label or a clean-looking host is not
  sufficient isolation. Product upgrades must preserve the existing key. }
{ Stops an upgrade without ever waiting for a click that will not come.
  /SUPPRESSMSGBOXES does not answer a plain MsgBox; it only answers
  SuppressibleMsgBox. An unattended install that hit a plain box here sat on an
  invisible dialog until the job timed out, which is exactly what happened to
  the offline smoke on run 42901077717. Silent runs now record the reason in the
  log and leave; interactive runs still see the dialog. }
procedure RefuseUpgrade(const Reason: String);
begin
  if WizardSilent then begin
    Log('Upgrade refused without a dialog because setup is silent: ' + Reason);
    Exit;
  end;
  SuppressibleMsgBox(Reason, mbError, MB_OK, IDOK);
end;

function InitializeSetup(): Boolean;
#if (KayanBuildKind == "product") || (KayanBuildKind == "agriculture")
var
  ExistingDir, ExistingKey, Marker, StateFile, IncomingKey, ExistingHash, IncomingHash: String;
#endif
begin
#if (KayanBuildKind != "product") && (KayanBuildKind != "agriculture")
  { A test or evaluation build keeps the customer runtime paths and services, so
    it must not be installed on a real machine by accident. The install proof
    runs on a machine that is thrown away when the job ends, and it asks for the
    install on the command line; anything that does not say /PROOFRUN=1 - a
    double-click, a plain silent install - is still refused. }
  if ExpandConstant('{param:PROOFRUN|0}') = '1' then begin
    Log('Proof run: installing a non-product build on an explicit /PROOFRUN=1.');
    Result := True;
  end else begin
    SuppressibleMsgBox('TEST/EVALUATION build: installation is disabled because its runtime is not isolated from customer paths.', mbError, MB_OK, IDOK);
    Result := False;
  end;
#else
  Result := False;
  ExistingDir := ExpandConstant('{commonappdata}\KAYAN-ERP\license');
  ExistingKey := ExpandConstant('{commonappdata}\KAYAN-ERP\license\public-key.pem');
  Marker := ExpandConstant('{commonappdata}\KAYAN-ERP\license\enforcement.required');
  StateFile := ExpandConstant('{commonappdata}\KAYAN-ERP\license\license-state.json');
  if FileExists(ExistingKey) then begin
    ExtractTemporaryFile('public-key.pem');
    IncomingKey := ExpandConstant('{tmp}\public-key.pem');
    ExistingHash := GetSHA256OfFile(ExistingKey);
    IncomingHash := GetSHA256OfFile(IncomingKey);
    { Empty hashes must never compare equal and authorize an upgrade. }
    if (Length(ExistingHash) <> 64) or (Length(IncomingHash) <> 64) or (CompareText(ExistingHash, IncomingHash) <> 0) then begin
      RefuseUpgrade('The installed licence verification key is unreadable or differs from this installer. Upgrade stopped before changing application or licence files; a tested transition is required.');
      exit;
    end;
  end else if DirExists(ExistingDir) or FileExists(Marker) or FileExists(StateFile) then begin
    RefuseUpgrade('Existing licence state has no protected public key. Upgrade stopped; repair and a tested transition are required.');
    exit;
  end;
#if KayanBuildKind == "agriculture"
  { The farm program is the same application id as the core, so this Setup is an
    upgrade of whatever is already installed: it would turn a full program into
    the farm edition, and its other activities would leave the menu (their data
    stays). The customer has to say yes to that on a machine that already runs
    المروه, instead of finding out after the install. }
  if FileExists(ExpandConstant('{commonappdata}\KAYAN-ERP\PostgreSQL\data\PG_VERSION')) then begin
    if SuppressibleMsgBox('This computer already runs المروه. This is the farm program: installing it here turns the installed program into the farm edition, and its other activities leave the menu (their data is kept, nothing is deleted). To keep the full program as it is, cancel and install the farm edition on another computer.', mbConfirmation, MB_OKCANCEL, IDOK) <> IDOK then begin
      Result := False;
      exit;
    end;
  end;
#endif
  Result := True;
#endif
end;

{ The one page this installer adds: a new company or the one already here.

  It defaults to what the disk says - a machine with a KAYAN database gets
  "existing", a clean machine gets "new" - so an unattended install does the
  safe thing, but the customer still sees and confirms the choice. The answer
  is enforced twice: this page decides the words on screen, and
  install-runtime.ps1 refuses either mode when the database on disk disagrees
  with it. }
procedure InitializeWizard;
var
  ExistingCompany: Boolean;
begin
  ExistingCompany := FileExists(ExpandConstant('{commonappdata}\KAYAN-ERP\PostgreSQL\data\PG_VERSION'));
  CompanyPage := CreateInputOptionPage(wpSelectDir,
    ExpandConstant('{cm:CompanyPageCaption}'),
    ExpandConstant('{cm:CompanyPageDescription}'),
    ExpandConstant('{cm:CompanyChoiceHint}'),
    True, False);
  // TInputOptionWizardPage.Add takes the caption alone - it has no slot for a
  // description - so the consequences of both choices sit in the page's
  // sub-caption above, which every language spells out in full.
  CompanyPage.Add(ExpandConstant('{cm:CompanyNew}'));
  CompanyPage.Add(ExpandConstant('{cm:CompanyExisting}'));
  CompanyPage.Values[0] := not ExistingCompany;
  CompanyPage.Values[1] := ExistingCompany;
end;

{ What the runtime setup is told. Read when the answer is used rather than
  when the page is left, so a silent install (where the page is not shown)
  still gets the answer the page would have defaulted to. }
function SelectedCompanyMode: String;
begin
  if CompanyPage <> nil then
  begin
    if CompanyPage.Values[1] then
      Result := 'Existing'
    else
      Result := 'New';
    exit;
  end;
  if FileExists(ExpandConstant('{commonappdata}\KAYAN-ERP\PostgreSQL\data\PG_VERSION')) then
    Result := 'Existing'
  else
    Result := 'New';
end;

function RunPowerShell(const Args: String; var ResultCode: Integer): Boolean;
var
  PowerShell: String;
begin
  PowerShell := ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe');
  Result := Exec(PowerShell, Args, ExpandConstant('{app}'), SW_HIDE, ewWaitUntilTerminated, ResultCode);
end;

{ Reads the last thing the runtime setup wrote down, so a failure names the
  step that actually failed instead of only saying "something went wrong". }
function ReadRuntimeResult: String;
var
  ResultFile: String;
  Lines: TArrayOfString;
  Index: Integer;
  Content: String;
begin
  Result := '';
  ResultFile := ExpandConstant('{commonappdata}\KAYAN-ERP\logs\installer-result.txt');
  if FileExists(ResultFile) then
  begin
    if LoadStringsFromFile(ResultFile, Lines) then
    begin
      Content := '';
      for Index := 0 to GetArrayLength(Lines) - 1 do
      begin
        if Content <> '' then
          Content := Content + ' ';
        Content := Content + Lines[Index];
      end;
      Result := Content;
    end;
  end;
  if Result = '' then
    Result := 'Failing step: not recorded.';
end;

{ True only when the runtime setup itself said it finished. A script that
  returns 0 without reaching its last step is not a successful setup, and an
  installation that half finished must not look like one. The last step is
  written only after the database, the settings and the service have all been
  checked from the inside. }
function RuntimeConfirmed: Boolean;
var
  ResultFile: String;
  Lines: TArrayOfString;
  Content: String;
  Index: Integer;
begin
  Result := False;
  ResultFile := ExpandConstant('{commonappdata}\KAYAN-ERP\logs\installer-result.txt');
  if not FileExists(ResultFile) then exit;
  if not LoadStringsFromFile(ResultFile, Lines) then exit;
  Content := '';
  for Index := 0 to GetArrayLength(Lines) - 1 do
    Content := Content + ' ' + Lines[Index];
  Result := Pos('Last completed step: finished', Content) > 0;
end;

{ Where the program that is installed right now lives. The folder moved from
  "KAYAN ERP" to "Almarwa ERP", so an upgrade has to look in both: the pre-upgrade
  check and the database stop must run against the copy that is really installed,
  not against an empty folder beside it. }
function LiveInstallRoot(): String;
begin
  Result := '';
  if FileExists(ExpandConstant('{app}\database-control.ps1')) then
    Result := ExpandConstant('{app}')
  else if FileExists(ExpandConstant('{autopf}\KAYAN ERP\database-control.ps1')) then
    Result := ExpandConstant('{autopf}\KAYAN ERP');
end;

{ The program used to live in "KAYAN ERP". An upgrade installs beside that
  folder, so the old copy is removed through its own uninstaller first: that is
  the path that stops its service and removes its files, and it keeps the
  company data, which lives outside both folders. A failure here is logged and
  never stops the new installation: the new program works either way, and a
  leftover folder is not worth refusing to install over. }
function RemoveOldProgramFolder(): String;
var
  OldUninstaller: String;
  ResultCode: Integer;
begin
  Result := '';
  OldUninstaller := ExpandConstant('{autopf}\KAYAN ERP\unins000.exe');
  if not FileExists(OldUninstaller) then
    Exit;
  Log('Removing the program from its old folder: ' + OldUninstaller);
  if not Exec(OldUninstaller, '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART', '', SW_HIDE, ewWaitUntilTerminated, ResultCode) then
    Log('The old uninstaller could not be started; the old folder is left as it is.')
  else
    Log('The old uninstaller finished with code ' + IntToStr(ResultCode) + '.');
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  ResultCode, LineIndex: Integer;
  OldControl, CheckArgs, CheckReport, Root: String;
  ReportLines: TArrayOfString;
begin
  NeedsRestart := False;
  Result := '';
  Root := LiveInstallRoot();
  { The pre-upgrade data check runs while the old installation is still live:
    a company database whose stock count lines would halt the migration chain
    is found here, before the program stops, before PostgreSQL stops, and
    before a single file is replaced. A machine with no machine settings is a
    fresh install and has nothing to check. }
  if (Root <> '') and
     FileExists(ExpandConstant('{commonappdata}\KAYAN-ERP\kayan.env')) and
     FileExists(Root + '\backend\node\node.exe') then begin
    ExtractTemporaryFile('check-warehouse-upgrade.mjs');
    ExtractTemporaryFile('pre-upgrade-check.ps1');
    CheckReport := ExpandConstant('{tmp}\pre-upgrade-report.txt');
    CheckArgs := '-NoProfile -ExecutionPolicy Bypass -File "' + ExpandConstant('{tmp}\pre-upgrade-check.ps1') + '"' +
      ' -InstallRoot "' + Root + '"' +
      ' -MachineEnv "' + ExpandConstant('{commonappdata}\KAYAN-ERP\kayan.env') + '"' +
      ' -ScriptPath "' + ExpandConstant('{tmp}\check-warehouse-upgrade.mjs') + '"' +
      ' -ReportPath "' + CheckReport + '"';
    if RunPowerShell(CheckArgs, ResultCode) then begin
      if FileExists(CheckReport) and LoadStringsFromFile(CheckReport, ReportLines) then
        for LineIndex := 0 to GetArrayLength(ReportLines) - 1 do
          Log('pre-upgrade check: ' + ReportLines[LineIndex]);
      if ResultCode = 1 then begin
        Result := 'وجد فحص ما قبل الترقية سطور جرد مكررة تحتاج مراجعة المدير قبل الترقية. لم يتغيّر شيء على هذا الجهاز وما زال البرنامج الحالي يعمل؛ سجل التثبيت يذكر المجموعات المكررة بالتفصيل. / The pre-upgrade check found duplicated stock count lines that the administrator must review before upgrading. Nothing on this computer was changed and the current program still runs; the Setup log lists the duplicated groups.';
        exit;
      end;
      if ResultCode <> 0 then
        Log('pre-upgrade check did not answer (exit ' + IntToStr(ResultCode) + '); the migration step decides.');
    end else begin
      Log('pre-upgrade check could not be started; the migration step decides.');
    end;
  end;
  Exec(ExpandConstant('{sys}\taskkill.exe'), '/IM erp_kayan.exe /T /F', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  if (Root <> '') and FileExists(Root + '\database-control.ps1') then begin
    OldControl := '-NoProfile -ExecutionPolicy Bypass -File "' + Root + '\database-control.ps1" -Action stop';
    if not RunPowerShell(OldControl, ResultCode) then begin
      Result := 'Could not run the existing database stop script. Close المروه and retry.';
      exit;
    end;
    if ResultCode <> 0 then begin
      Result := 'The existing KAYAN PostgreSQL service could not be stopped. No application files were replaced.';
      exit;
    end;
  end;
  { The program used to live in "KAYAN ERP". Its database is stopped now, so its
    own uninstaller removes its files and keeps the company data, which lives
    outside both folders. A failure here is logged and never stops this install. }
  OldControl := RemoveOldProgramFolder();
end;

function CmdLineParamExists(const Value: String): Boolean;
var
  I: Integer;
begin
  Result := False;
  for I := 1 to ParamCount do begin
    if CompareText(ParamStr(I), Value) = 0 then begin
      Result := True;
      Exit;
    end;
  end;
end;

{ Removes the program and keeps company data: the ordinary uninstall. }
function RemoveProgramKeepData(): Boolean;
var
  ResultCode: Integer;
  Args: String;
begin
  Result := True;
  if FileExists(ExpandConstant('{app}\remove-runtime.ps1')) then begin
    Args := '-NoProfile -ExecutionPolicy Bypass -File "' + ExpandConstant('{app}\remove-runtime.ps1') + '"';
    if (not RunPowerShell(Args, ResultCode)) or (ResultCode <> 0) then begin
      { A plain MsgBox here stalls an unattended uninstall forever, because
        /SUPPRESSMSGBOXES does not answer it. The failure is real and must stop
        the uninstall either way; only the delivering of the news adapts. }
      Log('Removing the KAYAN PostgreSQL service failed with exit code ' + IntToStr(ResultCode) + '.');
      SuppressibleMsgBox('KAYAN could not safely stop and unregister its PostgreSQL service. The program and company data were left in place.', mbError, MB_OK, IDOK);
      Result := False;
    end;
  end;
end;

{ Complete removal. Reached only when the operator passes /REMOVEEVERYTHING,
  which the Start menu entry "Remove everything" does. The ordinary uninstall
  never reaches it, so choosing the normal route cannot destroy data by
  accident. }
function RemoveEverything(Interactive: Boolean): Boolean;
var
  ResultCode: Integer;
  Args: String;
begin
  Result := False;
  { The two confirmations are what stands between a person and a wiped company.
    They are skipped only when the operator has already said so on the command
    line with a second, separate switch, which is how an unattended proof of the
    removal runs; the ordinary route always asks. }
  if (not Interactive) then begin
    Exec(ExpandConstant('{sys}\taskkill.exe'), '/IM erp_kayan.exe /T /F', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
    Args := '-NoProfile -ExecutionPolicy Bypass -File "' + ExpandConstant('{app}\remove-everything.ps1') + '" -ConfirmRemoval';
    Result := RunPowerShell(Args, ResultCode) and (ResultCode = 0);
    Exit;
  end;
  if MsgBox(
    'Delete المروه and ALL of your company data?' + #13#10#13#10 +
    'This permanently deletes:' + #13#10 +
    '  - the KAYAN database and its PostgreSQL data folder' + #13#10 +
    '  - attachments, images and documents' + #13#10 +
    '  - all local backups and logs' + #13#10 +
    '  - settings and saved passwords' + #13#10 +
    '  - the program, shortcuts, the Windows service and its registry keys' + #13#10#13#10 +
    'This cannot be undone. There is no copy left on this computer.',
    mbError, MB_YESNO) <> IDYES then begin
    MsgBox('Nothing was deleted. المروه is still installed.', mbInformation, MB_OK);
    Exit;
  end;
  { A second, differently worded confirmation: one click must never destroy a
    company's books. }
  if MsgBox(
    'Last confirmation.' + #13#10#13#10 +
    'Choose Yes only if you have a backup somewhere else, or you accept that ' +
    'every company record on this computer is lost for good.',
    mbConfirmation, MB_YESNO) <> IDYES then begin
    MsgBox('Nothing was deleted. المروه is still installed.', mbInformation, MB_OK);
    Exit;
  end;

  Exec(ExpandConstant('{sys}\taskkill.exe'), '/IM erp_kayan.exe /T /F', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Args := '-NoProfile -ExecutionPolicy Bypass -File "' + ExpandConstant('{app}\remove-everything.ps1') + '" -ConfirmRemoval';
  if (not RunPowerShell(Args, ResultCode)) or (ResultCode <> 0) then begin
    MsgBox('Complete removal did not finish. Some KAYAN components could not be deleted, so this uninstall is NOT complete.' + #13#10#13#10 +
      'A report listing each remaining path and the reason was written to:' + #13#10 +
      ExpandConstant('{commonappdata}\KAYAN-ERP-removal-report.json') + #13#10#13#10 +
      'Restart the computer and run "Remove everything" again; it is safe to run more than once.',
      mbError, MB_OK);
    Exit;
  end;
  Result := True;
end;

function InitializeUninstall(): Boolean;
var
  ResultCode: Integer;
  Choice: Integer;
begin
  Exec(ExpandConstant('{sys}\taskkill.exe'), '/IM erp_kayan.exe /T /F', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);

  { The ordinary route is preselected. Erasing everything requires the explicit
    Start menu entry, not a mis-click in the standard uninstall dialog. }
  if CmdLineParamExists('/REMOVEEVERYTHING') then begin
    { /CONFIRMDELETEALL is the unattended form of the two questions below. It is
      a second switch on purpose: one switch alone never deletes a company. }
    Result := RemoveEverything(not CmdLineParamExists('/CONFIRMDELETEALL'));
    Exit;
  end;

  { SuppressibleMsgBox, not MsgBox: /SUPPRESSMSGBOXES answers only the former.
    An unattended uninstall used to stop here on an invisible dialog and never
    finish, which is why the offline smoke timed out on run 42901077717. The
    suppressed answer is IDYES, the same as the default button, and it takes the
    keep-data branch: a silent uninstall still never deletes company data. }
  Choice := SuppressibleMsgBox(
    'Remove المروه from this computer?' + #13#10#13#10 +
    'Yes  - Remove the program only. Your company data, database, attachments and backups are kept.' + #13#10 +
    'No   - Cancel and change nothing.' + #13#10#13#10 +
    'To also delete all company data permanently, use "Remove everything (delete all data)" from the Start menu.',
    mbConfirmation, MB_YESNO, IDYES);
  if Choice = IDNO then begin
    Result := False;
    Exit;
  end;
  Result := RemoveProgramKeepData();
end;


procedure CurStepChanged(CurStep: TSetupStep);
var
  ResultCode: Integer;
  Args: String;
begin
  if CurStep = ssPostInstall then begin
    Args := '-NoProfile -ExecutionPolicy Bypass -File "' + ExpandConstant('{app}\install-runtime.ps1') + '" -UserSettingsPath "' + ExpandConstant('{userappdata}\KAYAN-ERP\kayan.env') + '" -CompanyMode ' + SelectedCompanyMode;
    { The installed proof runs a test-signed build, and the runtime setup refuses
      one unless Setup itself was started with the proof switch. The answer is
      passed on as it is: the runtime setup decides, not this line. }
    if ExpandConstant('{param:PROOFRUN|0}') = '1' then
      Args := Args + ' -ProofRun';
    if not RunPowerShell(Args, ResultCode) then begin
      RuntimeFailed := True;
      RaiseException('Could not start the local database setup, so المروه was not prepared. The program files are installed; fix the cause and run "إصلاح المروه" from the Start menu. Diagnostics: ' +
        ExpandConstant('{commonappdata}\KAYAN-ERP\logs\installer.log'));
    end else if ResultCode <> 0 then begin
      RuntimeFailed := True;
      RaiseException('The local database step did not finish, so المروه was not opened. ' +
        'No company data was deleted: a database already on this computer is still there, and a new company is only switched to after it has been checked. ' +
        ReadRuntimeResult + ' Full diagnostics: ' + ExpandConstant('{commonappdata}\KAYAN-ERP\logs\installer.log') +
        ' - fix the cause, then run "إصلاح المروه" from the Start menu.');
    end else if not RuntimeConfirmed then begin
      RuntimeFailed := True;
      RaiseException('The local database step reported no error but never reached its last check, so المروه is not treated as installed. ' +
        ReadRuntimeResult + ' Full diagnostics: ' + ExpandConstant('{commonappdata}\KAYAN-ERP\logs\installer.log') +
        ' - run "إصلاح المروه" from the Start menu.');
    end;
  end;
end;
