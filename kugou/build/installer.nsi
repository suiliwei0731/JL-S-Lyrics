; 抖音直播伴侣-个性化歌唱（酷狗版）安装包（按用户安装，无需管理员权限）
Unicode true
!include "MUI2.nsh"

!define APP_NAME "抖音直播伴侣-个性化歌唱（酷狗版）"
!define APP_EXE "DouyinLiveSing-Kugou.exe"
!define APP_VERSION "1.0.0"
!define APP_PUBLISHER "DouyinLiveSing"
!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\DouyinLiveSing-Kugou"
!define WEBVIEW2_ID "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"

Name "${APP_NAME}"
OutFile "..\release\DouyinLiveSing-Kugou-Setup-${APP_VERSION}.exe"
InstallDir "$LOCALAPPDATA\Programs\DouyinLiveSing-Kugou"
InstallDirRegKey HKCU "Software\DouyinLiveSing-Kugou" "InstallDir"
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

; WebView2 运行时：随安装包内置离线安装程序，缺失时静默安装
Section "-WebView2" SecWebView2
  SetRegView 32
  ReadRegStr $0 HKLM "SOFTWARE\Microsoft\EdgeUpdate\Clients\${WEBVIEW2_ID}" "pv"
  SetRegView 64
  ReadRegStr $1 HKLM "SOFTWARE\Microsoft\EdgeUpdate\Clients\${WEBVIEW2_ID}" "pv"
  ReadRegStr $2 HKCU "Software\Microsoft\EdgeUpdate\Clients\${WEBVIEW2_ID}" "pv"
  StrCmp $0 "" 0 wv_done
  StrCmp $1 "" 0 wv_done
  StrCmp $2 "" 0 wv_done
  DetailPrint "正在安装 WebView2 运行时..."
  InitPluginsDir
  File /oname=$PLUGINSDIR\MicrosoftEdgeWebView2Setup.exe "webview2\MicrosoftEdgeWebView2Setup.exe"
  ExecWait '"$PLUGINSDIR\MicrosoftEdgeWebView2Setup.exe" /silent /install' $3
  DetailPrint "WebView2 安装返回码: $3"
  wv_done:
SectionEnd

Section "主程序" SecMain
  SetOutPath "$INSTDIR"
  File /r "..\dist\DouyinLiveSing-Kugou\*.*"

  WriteRegStr HKCU "Software\DouyinLiveSing-Kugou" "InstallDir" "$INSTDIR"

  CreateDirectory "$SMPROGRAMS\${APP_NAME}"
  CreateShortCut "$SMPROGRAMS\${APP_NAME}\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}"
  CreateShortCut "$DESKTOP\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}"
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
  ; 先结束程序（打包后采集子进程也是 DouyinLiveSing-Kugou.exe），避免文件占用
  ExecWait 'taskkill /F /IM ${APP_EXE}' 
  Delete "$DESKTOP\${APP_NAME}.lnk"
  Delete "$SMPROGRAMS\${APP_NAME}\${APP_NAME}.lnk"
  RMDir "$SMPROGRAMS\${APP_NAME}"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKCU "${UNINST_KEY}"
  DeleteRegKey HKCU "Software\DouyinLiveSing-Kugou"
  ; 保留 %LOCALAPPDATA%\DouyinLiveSing\Kugou 下的配置与歌词缓存
SectionEnd
