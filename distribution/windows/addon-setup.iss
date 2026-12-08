; One add-on's own Setup.
;
; An add-on is not a second installation of the program: it is a package the
; program installs for itself. So this Setup does the one thing only a Setup can
; do - put the package where the program looks, for the account that ran it -
; and the program does the rest on its next start (or as soon as the add-ons
; screen is opened): the compatibility check, the add-on's own schema, the
; registry row, and the refusal messages when something does not fit.
;
; It is built by build-addon-setup.ps1, which passes every #define below. The
; guard is the same idea as installer.iss: invoking ISCC by hand with made-up
; values is a labelling mistake waiting to happen, not a supported route.
#ifndef AddonId
  #error "Use build-addon-setup.ps1: AddonId is not defined."
#endif
#ifndef AddonNameAr
  #define AddonNameAr AddonId
#endif
#ifndef AddonVersion
  #define AddonVersion "0.0.0"
#endif
#ifndef PackageFile
  #error "Use build-addon-setup.ps1: PackageFile is not defined."
#endif
#ifndef AddonAppId
  #error "Use build-addon-setup.ps1: AddonAppId is not defined."
#endif
#ifndef OutputDir
  #define OutputDir "..\..\build\addon-setups"
#endif

#ifndef PackageName
  #error "Use build-addon-setup.ps1: PackageName is not defined."
#endif

; The folder the program reads packages from. It is this account's own program
; data, which is why this Setup asks for no administrator rights.
#define InboxDir "{userappdata}\KAYAN-ERP\addons-inbox"

[Setup]
AppId={#AddonAppId}
AppName=إضافة {#AddonNameAr} — المروه
AppVersion={#AddonVersion}
AppPublisher=المروه
; The uninstaller and its log live beside the add-ons, not in the inbox the
; program reads: the inbox holds packages and nothing else.
DefaultDirName={userappdata}\KAYAN-ERP\addons\{#AddonId}
DisableDirPage=yes
DisableProgramGroupPage=yes
OutputDir={#OutputDir}
OutputBaseFilename=Almarwa-Addon-{#AddonId}-{#AddonVersion}
ArchitecturesAllowed=x64compatible
MinVersion=10.0
; Everything this writes is in the account's own program data, so it asks for no
; administrator rights and shows no UAC prompt.
PrivilegesRequired=lowest
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
UninstallDisplayName=إضافة {#AddonNameAr} — المروه

[Files]
Source: "{#PackageFile}"; DestDir: "{#InboxDir}"; Flags: ignoreversion

[UninstallDelete]
; Only the copy that is still waiting is removed here. Once the program has
; installed the package it has moved it, and removing the add-on itself is done
; from the add-ons screen - where its data can be kept or dropped on purpose.
Type: files; Name: "{#InboxDir}\{#PackageName}"

[Messages]
FinishedHeadingLabel=تم تجهيز إضافة {#AddonNameAr}
FinishedLabel=افتح المروه، وادخل على «الإضافات» ← «إدارة الإضافات». هتلاقي الإضافة مركّبة ومستنية مفتاح التفعيل.%n%nلو البرنامج كان مفتوح، اقفل شاشة الإضافات وافتحها تاني.

[Code]
{ The core installation this add-on attaches to, by the uninstall entry its own
  Setup writes: the same AppId as installer.iss. It is written out here rather
  than assembled from a #define because the value in the registry carries a
  single brace, while AppId in [Setup] carries the doubled one. }
const
  KayanUninstallKey = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{D1B6074C-12D1-4B4A-9F2C-650A53F15D91}_is1';

function KayanInstallLocation(var Location: String): Boolean;
begin
  { The program is installed for all users by its own Setup, so the uninstall
    entry is normally in the 64-bit machine hive; the other two are checked so a
    machine where it was installed differently still works. }
  Result :=
    RegQueryStringValue(HKLM64, KayanUninstallKey, 'InstallLocation', Location) or
    RegQueryStringValue(HKLM32, KayanUninstallKey, 'InstallLocation', Location) or
    RegQueryStringValue(HKCU, KayanUninstallKey, 'InstallLocation', Location);
end;

function InitializeSetup(): Boolean;
var
  Location: String;
begin
  Result := KayanInstallLocation(Location);
  if not Result then
  begin
    MsgBox('برنامج المروه مش مركّب على الجهاز ده.' + #13#10#13#10 +
      'الإصلاح: ركّب المروه الأول، وبعدين شغّل ملف الإضافة ده تاني.', mbError, MB_OK);
  end;
end;
