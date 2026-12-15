#ifndef StagedApp
  #error StagedApp must be supplied by the Windows packaging script
#endif
#ifndef DesktopVersion
  #error DesktopVersion is required
#endif
#ifndef OutDirectory
  #error OutDirectory is required
#endif

#ifdef Preview
  #define ProductTitle "FinAgent Staff Preview"
  #define ProductId "FinAgentStaffPreview"
#else
  #define ProductTitle "FinAgent Staff"
  #define ProductId "FinAgentStaff"
#endif

[Setup]
AppId={#ProductId}
AppName={#ProductTitle}
AppVersion={#DesktopVersion}
DefaultDirName={localappdata}\Programs\{#ProductId}
DefaultGroupName={#ProductTitle}
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
WizardStyle=modern
SetupMutex={#ProductId}Setup
OutputDir={#OutDirectory}
OutputBaseFilename={#ProductId}-Setup-{#DesktopVersion}-win-x64
UninstallDisplayIcon={app}\FinAgent.exe
#ifndef Preview
SignTool=finagent
SignedUninstaller=yes
#endif

[Files]
Source: "{#StagedApp}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\{#ProductTitle}"; Filename: "{app}\FinAgent.exe"

[Run]
Filename: "{app}\FinAgent.exe"; Description: "Open {#ProductTitle}"; Flags: nowait postinstall skipifsilent
