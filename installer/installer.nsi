!include "MUI2.nsh"
!include "FileFunc.nsh"

!ifndef VERSION
  !define VERSION "2.0.0"
!endif

!define APP_ID "app.daydesk.notes"
!define APP_NAME "Daydesk Notes"
!define EXE_NAME "Daydesk Notes.exe"
!define UNINST_NAME "Uninstall Daydesk Notes.exe"
!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_ID}"
!define RUN_KEY "Software\Microsoft\Windows\CurrentVersion\Run"

Name "${APP_NAME} ${VERSION}"
OutFile "Daydesk-Notes-Setup-${VERSION}-x64.exe"
Unicode True
SetCompressor /SOLID lzma
RequestExecutionLevel user
InstallDir "$LOCALAPPDATA\Programs\daydesk-notes"
InstallDirRegKey HKCU "${UNINST_KEY}" "InstallLocation"

Var AutoLaunch

!define MUI_ICON "..\src-tauri\icons\icon.ico"
!define MUI_UNICON "..\src-tauri\icons\icon.ico"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\${EXE_NAME}"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "English"

Function .onInit
  StrCpy $AutoLaunch "0"
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "--updated" $R1
  IfErrors +3
    StrCpy $AutoLaunch "1"
    SetSilent silent
  ClearErrors
  ${GetOptions} $R0 "--force-run" $R1
  IfErrors +2
    StrCpy $AutoLaunch "1"
  IfSilent 0 +2
    StrCpy $AutoLaunch "1"
FunctionEnd

Section "Install"
  nsExec::ExecToLog 'taskkill /F /IM "${EXE_NAME}"'
  Sleep 800

  ; Clean legacy Electron v1.x runtime files if upgrading in place
  RMDir /r "$INSTDIR\locales"
  RMDir /r "$INSTDIR\resources"
  Delete "$INSTDIR\*.dll"
  Delete "$INSTDIR\*.pak"
  Delete "$INSTDIR\*.bin"
  Delete "$INSTDIR\*.dat"
  Delete "$INSTDIR\*.html"
  Delete "$INSTDIR\*.txt"
  Delete "$INSTDIR\*.json"
  Delete "$INSTDIR\${EXE_NAME}"
  Delete "$INSTDIR\${UNINST_NAME}"

  SetOutPath "$INSTDIR"
  File "/oname=${EXE_NAME}" "..\src-tauri\target\release\daydesk-notes.exe"
  WriteUninstaller "$INSTDIR\${UNINST_NAME}"

  CreateShortcut "$SMPROGRAMS\${APP_NAME}.lnk" "$INSTDIR\${EXE_NAME}"

  WriteRegStr HKCU "${UNINST_KEY}" "DisplayName" "${APP_NAME}"
  WriteRegStr HKCU "${UNINST_KEY}" "UninstallString" '"$INSTDIR\${UNINST_NAME}"'
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayIcon" "$INSTDIR\${EXE_NAME}"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINST_KEY}" "Publisher" "${APP_NAME}"
  WriteRegStr HKCU "${UNINST_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoRepair" 1

  ; Clean up Electron login-item entry; app manages its own HKCU Run key on boot
  DeleteRegValue HKCU "${RUN_KEY}" "electron.app.Daydesk Notes"
  ClearErrors
  ReadRegStr $0 HKCU "${RUN_KEY}" "${APP_NAME}"
  IfErrors +2
    WriteRegStr HKCU "${RUN_KEY}" "${APP_NAME}" '"$INSTDIR\${EXE_NAME}"'
SectionEnd

Function .onInstSuccess
  StrCmp $AutoLaunch "1" 0 +2
    Exec '"$INSTDIR\${EXE_NAME}"'
FunctionEnd

Section "Uninstall"
  nsExec::ExecToLog 'taskkill /F /IM "${EXE_NAME}"'
  Sleep 500

  Delete "$INSTDIR\${EXE_NAME}"
  Delete "$INSTDIR\${UNINST_NAME}"
  RMDir "$INSTDIR"
  Delete "$SMPROGRAMS\${APP_NAME}.lnk"

  DeleteRegValue HKCU "${RUN_KEY}" "${APP_NAME}"
  DeleteRegValue HKCU "${RUN_KEY}" "electron.app.Daydesk Notes"
  DeleteRegKey HKCU "${UNINST_KEY}"
SectionEnd
