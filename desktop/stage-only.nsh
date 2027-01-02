; Only the installed per-user updater may prepare a sibling tree. The 0.39.4
; helper already passes these variables with /S /D=... . Return from .onInit
; before the normal installation section can close a running app by image name.
; Ordinary installs and uninstalls keep electron-builder's process checks.
!define AW_SHORTCUT_REPAIR_VBS "${__FILEDIR__}\repair-shortcuts.vbs"

; Run only for the full install, after the normal shortcut creation step.
!macro customInstall
  InitPluginsDir
  File "/oname=$PLUGINSDIR\aw-repair-shortcuts.vbs" "${AW_SHORTCUT_REPAIR_VBS}"
  ExecWait '"$SYSDIR\wscript.exe" //B //NoLogo "$PLUGINSDIR\aw-repair-shortcuts.vbs" "$INSTDIR"'
  System::Call 'Shell32::SHChangeNotify(i 0x8000000, i 0, i 0, i 0)'
  ClearErrors
!macroend
!macro awRequireDirectory path
  System::Call 'kernel32::GetFileAttributesW(w "${path}") i .r0'
  ; Directory (0x10), no reparse point (0x400). INVALID_FILE_ATTRIBUTES fails too.
  IntOp $0 $0 & 0x410
  StrCmp $0 16 +2
    Goto awStageRejected
!macroend

!macro customInit
  ReadEnvStr $R0 "AW_STAGE_DIR"
  ReadEnvStr $R1 "AW_MAIN_DIR"
  ReadEnvStr $R2 "AW_STAGE_INSTALLER"
  ClearErrors
  ${GetFileName} "$INSTDIR" $R3
  ${If} $R0 != ""
  ${OrIf} $R1 != ""
  ${OrIf} $R2 != ""
  ${OrIf} $R3 == "agentworkshop-staged"
    IfSilent +2
      Goto awStageRejected
    StrCmp $R0 "$LOCALAPPDATA\Programs\agentworkshop-staged" 0 awStageRejected
    StrCmp $R1 "$LOCALAPPDATA\Programs\agentworkshop" 0 awStageRejected
    StrCmp $R2 "$EXEPATH" 0 awStageRejected
    StrCmp $INSTDIR $R0 0 awStageRejected
    ReadRegStr $R4 HKCU "${INSTALL_REGISTRY_KEY}" "InstallLocation"
    StrCmp $R4 $R1 0 awStageRejected
    !insertmacro awRequireDirectory "$LOCALAPPDATA"
    !insertmacro awRequireDirectory "$LOCALAPPDATA\Programs"
    !insertmacro awRequireDirectory "$R1"
    IfFileExists "$R1\${APP_EXECUTABLE_FILENAME}" 0 awStageRejected

    ; NSIS can create an empty /D folder before customInit. Never merge files
    ; into a previous, incomplete or redirected tree.
    InitPluginsDir
    SetOutPath "$PLUGINSDIR"
    IfFileExists "$INSTDIR\*.*" 0 awStageNew
      !insertmacro awRequireDirectory "$INSTDIR"
      ClearErrors
      RMDir "$INSTDIR"
      IfErrors awStageRejected
    awStageNew:
    System::Call 'kernel32::GetCurrentProcessId() i .r0'
    StrCpy $R5 "$LOCALAPPDATA\Programs\agentworkshop-staged.$0.tmp"
    System::Call 'kernel32::CreateDirectoryW(w "$R5", p 0) i .r0'
    StrCmp $0 1 0 awStageRejected
    !insertmacro awRequireDirectory "$R5"

    ; Same embedded, single-architecture 7z payload as the pinned NSIS template.
    ; Do not invoke installApplicationFiles (it also copies the installer cache).
    ClearErrors
    !ifdef COMPRESS
      SetCompress off
    !endif
    !ifdef APP_ARM64
      File /oname=$PLUGINSDIR\aw-stage.7z "${APP_ARM64}"
    !else
      File /oname=$PLUGINSDIR\aw-stage.7z "${APP_64}"
    !endif
    !ifdef COMPRESS
      SetCompress "${COMPRESS}"
    !endif
    IfErrors awStageRejected
    SetOutPath "$R5"
    IfErrors awStageRejected
    Nsis7z::Extract "$PLUGINSDIR\aw-stage.7z"
    IfErrors awStageRejected
    File "/oname=${UNINSTALL_FILENAME}" "${UNINSTALLER_OUT_FILE}"
    File "/oname=uninstallerIcon.ico" "${UNINSTALLER_ICON}"
    IfErrors awStageRejected
    SetOutPath "$PLUGINSDIR"
    !insertmacro awRequireDirectory "$R5"
    IfFileExists "$R5\${APP_EXECUTABLE_FILENAME}" 0 awStageRejected
    IfFileExists "$R5\${UNINSTALL_FILENAME}" 0 awStageRejected
    IfFileExists "$R5\resources\app.asar" 0 awStageRejected
    IfFileExists "$R5\resources\node\node.exe" 0 awStageRejected
    IfFileExists "$R5\resources\backend\package.json" 0 awStageRejected
    IfFileExists "$R5\resources\backend\.output\server\index.mjs" 0 awStageRejected
    ; Even old clients polling the stage cannot see an in-progress extraction.
    ClearErrors
    Rename "$R5" "$INSTDIR"
    IfErrors awStageRejected
    !insertmacro quitSuccess
    awStageRejected:
      SetErrorLevel 11
      Quit
  ${EndIf}
!macroend
