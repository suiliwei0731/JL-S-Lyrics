; 简流歌词工具（正式版）安装包（按用户安装，无需管理员权限）
; 只包含主程序；WebView2 依赖由 JL-S-PLT-Runtime-Setup.exe 单独安装
Unicode true
!include "MUI2.nsh"

!ifndef APP_VERSION
  !error "请通过 build.ps1 构建，由 src/_version.py 提供 APP_VERSION"
!endif
!define APP_NAME "简流歌词工具（正式版）"
!define SHORTCUT_NAME "简流歌词工具（正式版V${APP_VERSION}）"
!define APP_EXE "简流个性化歌词控制台.exe"
!define OVERLAY_EXE "简流个性化歌词窗口.exe"
!define PACKAGE_BASE "JL-S-PLT"
!define RUNTIME_EXE "${PACKAGE_BASE}-Runtime-Setup.exe"
!define APP_PUBLISHER "简流"
!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\TiktokLiveBroadcast-PersonalizedLyricsTool"
!define WEBVIEW2_ID "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"

; 安装包自身的文件版本信息（右键属性可见）
VIProductVersion "${APP_VERSION}.0"
VIAddVersionKey "ProductName" "${APP_NAME}"
VIAddVersionKey "FileDescription" "${APP_NAME}安装程序"
VIAddVersionKey "FileVersion" "${APP_VERSION}"
VIAddVersionKey "ProductVersion" "${APP_VERSION}"
VIAddVersionKey "LegalCopyright" "MIT License"

Name "${APP_NAME}"
OutFile "..\release\${PACKAGE_BASE}-Setup-${APP_VERSION}.exe"
InstallDir "$LOCALAPPDATA\Programs\TiktokLiveBroadcast-PersonalizedLyricsTool"
InstallDirRegKey HKCU "Software\TiktokLiveBroadcast-PersonalizedLyricsTool" "InstallDir"
RequestExecutionLevel user
SetCompressor /SOLID lzma

!define MUI_ICON "icon.ico"
!define MUI_UNICON "icon.ico"
!define MUI_FINISHPAGE_RUN "$INSTDIR\${APP_EXE}"
!define MUI_FINISHPAGE_RUN_TEXT "启动 ${APP_NAME}"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"

; 依赖检查：WebView2 单独打包为 JL-S-PLT-Runtime-Setup.exe（不随版本重复上传）。
; 未安装时优先调用与本安装包同目录的运行库安装包。
Function .onInit
  Call CheckWebView2
  StrCmp $0 "" 0 wv_ok
  IfFileExists "$EXEDIR\${RUNTIME_EXE}" 0 wv_missing
  DetailPrint "正在安装 WebView2 运行时……"
  ExecWait '"$EXEDIR\${RUNTIME_EXE}" /S'
  Call CheckWebView2
  StrCmp $0 "" 0 wv_ok
wv_missing:
  MessageBox MB_ICONSTOP "未检测到 WebView2 运行时。$\r$\n$\r$\n请先安装运行库：${RUNTIME_EXE}$\r$\n把它与本安装包放在同一目录后重新运行，安装程序会自动调用。"
  Abort
wv_ok:
FunctionEnd

Function CheckWebView2
  StrCpy $0 ""
  SetRegView 32
  ReadRegStr $0 HKLM "SOFTWARE\Microsoft\EdgeUpdate\Clients\${WEBVIEW2_ID}" "pv"
  StrCmp $0 "" 0 cw_done
  SetRegView 64
  ReadRegStr $0 HKLM "SOFTWARE\Microsoft\EdgeUpdate\Clients\${WEBVIEW2_ID}" "pv"
  StrCmp $0 "" 0 cw_done
  ReadRegStr $0 HKCU "Software\Microsoft\EdgeUpdate\Clients\${WEBVIEW2_ID}" "pv"
cw_done:
  SetRegView 64
FunctionEnd

Section "主程序" SecMain
  SetOutPath "$INSTDIR"
  File /r "..\dist\简流个性化歌词控制台\*.*"

  WriteRegStr HKCU "Software\TiktokLiveBroadcast-PersonalizedLyricsTool" "InstallDir" "$INSTDIR"

  CreateDirectory "$SMPROGRAMS\${APP_NAME}"
  ; 先清理更早版本留下的桌面与开始菜单快捷方式，再建本版快捷方式。
  ; 桌面快捷方式名带版本号，必须先删旧版，否则每次更新都会在桌面留一条。
  Delete "$DESKTOP\简流 个性化歌词（酷狗版）.lnk"
  Delete "$DESKTOP\简流 个性化歌词（标准版）.lnk"
  Delete "$DESKTOP\简流歌词工具（标准版V*.lnk"
  Delete "$DESKTOP\简流歌词工具（正式版V*.lnk"
  RMDir /r "$SMPROGRAMS\简流 个性化歌词（酷狗版）"
  RMDir /r "$SMPROGRAMS\简流歌词工具（标准版）"
  CreateShortCut "$SMPROGRAMS\${APP_NAME}\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}"
  CreateShortCut "$DESKTOP\${SHORTCUT_NAME}.lnk" "$INSTDIR\${APP_EXE}"
  WriteUninstaller "$INSTDIR\Uninstall.exe"

  WriteRegStr HKCU "${UNINST_KEY}" "DisplayName" "${APP_NAME}"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayVersion" "${APP_VERSION}"
  WriteRegStr HKCU "${UNINST_KEY}" "Publisher" "${APP_PUBLISHER}"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayIcon" "$INSTDIR\${APP_EXE}"
  WriteRegStr HKCU "${UNINST_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINST_KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  ; 先结束程序与浮窗进程，避免文件占用
  ExecWait 'taskkill /F /IM ${APP_EXE}'
  ExecWait 'taskkill /F /IM ${OVERLAY_EXE}'
  Delete "$DESKTOP\${SHORTCUT_NAME}.lnk"
  Delete "$DESKTOP\简流歌词工具（正式版V*.lnk"
  Delete "$DESKTOP\简流歌词工具（标准版V*.lnk"
  Delete "$SMPROGRAMS\${APP_NAME}\${APP_NAME}.lnk"
  RMDir "$SMPROGRAMS\${APP_NAME}"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKCU "${UNINST_KEY}"
  DeleteRegKey HKCU "Software\TiktokLiveBroadcast-PersonalizedLyricsTool"
  ; 保留 %LOCALAPPDATA%\TiktokLiveBroadcast-PersonalizedLyricsTool\Standard 下的配置与歌词缓存
SectionEnd
