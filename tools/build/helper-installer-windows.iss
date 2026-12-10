; Inno Setup script for the standalone OwnScreen helper (per-user, no admin required).
; Build with: iscc /DHelperVersion=3.0.0 /DHelperBinary=artifacts\helper\ownscreen-helper.exe /DOutputDir=artifacts\helper tools\helper-installer-windows.iss

#ifndef HelperVersion
  #define HelperVersion "3.0.0"
#endif
#ifndef HelperBinary
  #define HelperBinary "..\..\artifacts\helper\ownscreen-helper.exe"
#endif
#ifndef OutputDir
  #define OutputDir "..\..\artifacts\helper"
#endif

[Setup]
AppId={{8F1C4C42-7B74-4E53-A4F1-7B0D2C5C9E11}
AppName=OwnScreen Helper
AppVersion={#HelperVersion}
AppPublisher=Sternberg Consulting
AppPublisherURL=https://ownscreen.sternberg-consulting.com
DefaultDirName={localappdata}\OwnScreen
DisableDirPage=yes
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
OutputDir={#OutputDir}
OutputBaseFilename=OwnScreen-Helper-Windows-x64
Compression=lzma2
SolidCompression=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
UninstallDisplayName=OwnScreen Helper
WizardStyle=modern

[Files]
Source: "{#HelperBinary}"; DestDir: "{app}"; DestName: "ownscreen-helper.exe"; Flags: ignoreversion

[Run]
Filename: "{app}\ownscreen-helper.exe"; Parameters: "--register"; Flags: runhidden waituntilterminated

[UninstallRun]
Filename: "{app}\ownscreen-helper.exe"; Parameters: "--uninstall"; Flags: runhidden waituntilterminated; RunOnceId: "UnregisterOwnScreenHelper"
