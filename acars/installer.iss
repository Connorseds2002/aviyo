; The vQFA ACARS installer, dist/aviyo-acars-setup.exe. build.mjs compiles it with Inno Setup (free, from nuget.org)
; after building dist/app. Installs for the current Windows user only, so there's no admin prompt:
; %LOCALAPPDATA%\Programs\vQFA ACARS, a Start menu shortcut, an optional desktop one, and an entry in Apps to uninstall it.
; Running a newer setup updates the app in place. Settings and a flight in progress (%APPDATA%\vQFA-ACARS) are kept.
; Run by hand over an installed copy, it first asks whether to remove that copy and install fresh (PrepareToInstall below).
; The app updates itself (Engine.cs CheckForUpdate): it runs this setup with /SILENT ... /AUTOUPDATE (Checks.SetupArgs) and closes;
; the setup then waits for it to close, shows only a progress window, and reopens the app.
#ifndef Version
  #error Build with "npm run build" (build.mjs passes the version)
#endif

[Setup]
; AppGuid comes from build.mjs, one per airline: it's how Windows knows a new setup is an update of the installed app.
AppId={{{#AppGuid}}
AppName={#Name} ACARS
AppVersion={#Version}
AppVerName={#Name} ACARS {#Version}
AppPublisher={#Name}
; Windows only takes numbers here: 0.0.1 for 0.0.1A.
VersionInfoVersion={#NumericVersion}
DefaultDirName={autopf}\{#Name} ACARS
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
; The app holds this mutex (Program.cs): setup asks the pilot to close it before updating.
AppMutex={#Name}-ACARS
; The [Run] entries reopen the app; Windows' restart manager mustn't open a second copy.
RestartApplications=no
OutputDir=dist
OutputBaseFilename=aviyo-acars-setup
#ifdef Icon
SetupIconFile={#Icon}
#endif
UninstallDisplayIcon={app}\{#Name} ACARS.exe
WizardStyle=modern
#ifdef Sign
; build.mjs passes the sign command when code signing is set up: the setup and its uninstaller are signed.
SignTool=signtool
SignedUninstaller=yes
#endif
Compression=lzma2
SolidCompression=yes

[Tasks]
Name: desktopicon; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[Files]
Source: "dist\app\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs

[Icons]
Name: "{autoprograms}\{#Name} ACARS"; Filename: "{app}\{#Name} ACARS.exe"
Name: "{autodesktop}\{#Name} ACARS"; Filename: "{app}\{#Name} ACARS.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\{#Name} ACARS.exe"; Description: "{cm:LaunchProgram,{#Name} ACARS}"; Flags: nowait postinstall skipifsilent
; After an automatic update: back to the app the pilot had open.
Filename: "{app}\{#Name} ACARS.exe"; Flags: nowait; Check: AutoUpdate

[Code]
function AutoUpdate: Boolean;
var i: Integer;
begin
  Result := False;
  for i := 1 to ParamCount do
    if CompareText(ParamStr(i), '/AUTOUPDATE') = 0 then Result := True;
end;

// Started by the app, which closes right after: give it a moment, so its files aren't in use when they're replaced.
function InitializeSetup: Boolean;
var i: Integer;
begin
  if AutoUpdate then
    for i := 1 to 40 do
      if CheckForMutexes('{#Name}-ACARS') then Sleep(250);
  if AutoUpdate then Sleep(1500);
  Result := True;
end;

const
  // The installed app's entry in Apps, per user (PrivilegesRequired=lowest): AppId above plus Inno's "_is1".
  InstalledKey = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{' + '{#AppGuid}' + '}_is1';

// Run by hand over an installed copy: ask whether to remove that copy first (its uninstaller, silently), then install
// fresh. No: update in place, as before. Automatic updates never ask. Removing it keeps the pilot's login, settings and
// flight (%APPDATA%\vQFA-ACARS) and the window's data (%LOCALAPPDATA%\vQFA-ACARS): the uninstaller only removes the app folder and shortcuts.
function PrepareToInstall(var NeedsRestart: Boolean): String;
var Uninstaller, Installed: String; Code, i: Integer;
begin
  Result := '';
  if AutoUpdate or WizardSilent then Exit;
  if not RegQueryStringValue(HKCU, InstalledKey, 'UninstallString', Uninstaller) then Exit;
  if not RegQueryStringValue(HKCU, InstalledKey, 'DisplayVersion', Installed) then Installed := '';
  if Installed <> '' then Installed := ' ' + Installed;
  if MsgBox('{#Name} ACARS' + Installed + ' is already installed on this PC.' + #13#10#13#10 +
      'Remove it first, then install a fresh copy of version {#Version}?' + #13#10 +
      'Your login, settings and any flight in progress are kept.' + #13#10#13#10 +
      'Yes: remove the old version, then install.' + #13#10 + 'No: update the installed version.',
      mbConfirmation, MB_YESNO) <> IDYES then Exit;
  if not Exec(RemoveQuotes(Uninstaller), '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART', '', SW_HIDE, ewWaitUntilTerminated, Code) or (Code <> 0) then
  begin
    Result := 'The old version of {#Name} ACARS could not be removed. Close {#Name} ACARS if it is open, then run this setup again.';
    Exit;
  end;
  // The uninstaller finishes from a copy of itself: wait until it has removed the app (up to 10 s).
  for i := 1 to 40 do
    if RegKeyExists(HKCU, InstalledKey) then Sleep(250);
end;
