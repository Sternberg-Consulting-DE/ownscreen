; Local unsigned developer preview, per user. Build with makensis -DARCH=arm64 or -DARCH=x64.
Unicode true
RequestExecutionLevel user
SetCompressor /SOLID lzma
Name "OwnScreen Preview (${ARCH})"
!ifndef OUTPUT_DIR
!define OUTPUT_DIR "${__FILEDIR__}/../../artifacts/desktop"
!endif
OutFile "${OUTPUT_DIR}/OwnScreen-preview-${ARCH}.exe"
InstallDir "$LOCALAPPDATA\Programs\OwnScreen Preview\${ARCH}"
!define REGKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\OwnScreenPreview-${ARCH}"
!define SRC "../../artifacts/windows/${ARCH}"
!include "LogicLib.nsh"
Page license
LicenseData "${SRC}/LICENSE"
Page instfiles
UninstPage uninstConfirm
UninstPage instfiles
Function .onInit
  System::Call 'kernel32::IsWow64Process2(p -1, *i .r0, *i .r1) i.r2'
  !if "${ARCH}" == "arm64"
    !define CPU 0xAA64
  !else
    !define CPU 0x8664
  !endif
  ${If} $2 != 1
  ${OrIf} $1 != ${CPU}
    MessageBox MB_OK|MB_ICONSTOP "This installer requires Windows ${ARCH}. Download the matching OwnScreen preview."
    Abort
  ${EndIf}
  MessageBox MB_OKCANCEL "This preview requires Microsoft Edge WebView2 Runtime and FFmpeg with libx264 on PATH. They are not installed by this setup." IDOK proceed
  Abort
  proceed:
FunctionEnd
Section
  SetOutPath "$INSTDIR"
  File "${SRC}/OwnScreen.exe"
  File "${SRC}/WebView2Loader.dll"
  File "${SRC}/LICENSE"
  File "${SRC}/THIRD_PARTY_NOTICES.md"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortCut "$SMPROGRAMS\OwnScreen Preview (${ARCH}).lnk" "$INSTDIR\OwnScreen.exe"
  WriteRegStr HKCU "${REGKEY}" "DisplayName" "OwnScreen Preview (${ARCH})"
  WriteRegStr HKCU "${REGKEY}" "DisplayIcon" "$INSTDIR\OwnScreen.exe"
  WriteRegStr HKCU "${REGKEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "${REGKEY}" "NoModify" 1
  WriteRegDWORD HKCU "${REGKEY}" "NoRepair" 1
SectionEnd
Section "Uninstall"
  Delete "$SMPROGRAMS\OwnScreen Preview (${ARCH}).lnk"
  Delete "$INSTDIR\OwnScreen.exe"
  Delete "$INSTDIR\WebView2Loader.dll"
  Delete "$INSTDIR\LICENSE"
  Delete "$INSTDIR\THIRD_PARTY_NOTICES.md"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "${REGKEY}"
SectionEnd
