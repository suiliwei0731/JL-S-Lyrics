; 简流 个性化歌词 · WebView2 运行库安装包
; 依赖不变，产物名固定为 TiktokLiveBroadcast-PersonalizedLyricsTool-Runtime-Setup.exe，发布一次后各版本复用
Unicode true
!include "MUI2.nsh"

!define RUNTIME_NAME "简流 个性化歌词 · WebView2 运行库"
!define WEBVIEW2_ID "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"

Name "${RUNTIME_NAME}"
OutFile "..\release\TiktokLiveBroadcast-PersonalizedLyricsTool-Runtime-Setup.exe"
InstallDir "$TEMP\TiktokLiveBroadcast-PersonalizedLyricsTool-Runtime"
RequestExecutionLevel user
SetCompressor /SOLID lzma

!define MUI_ICON "icon.ico"
!define MUI_UNICON "icon.ico"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_LANGUAGE "SimpChinese"

Var Installed

Function .onInit
  StrCpy $Installed "0"
  SetRegView 32
  ReadRegStr $0 HKLM "SOFTWARE\Microsoft\EdgeUpdate\Clients\${WEBVIEW2_ID}" "pv"
  SetRegView 64
  ReadRegStr $1 HKLM "SOFTWARE\Microsoft\EdgeUpdate\Clients\${WEBVIEW2_ID}" "pv"
  ReadRegStr $2 HKCU "Software\Microsoft\EdgeUpdate\Clients\${WEBVIEW2_ID}" "pv"
  StrCmp $0 "" 0 ri_set
  StrCmp $1 "" 0 ri_set
  StrCmp $2 "" 0 ri_set
  Goto ri_done
ri_set:
  StrCpy $Installed "1"
ri_done:
  StrCmp $Installed "1" 0 ri_end
  IfSilent ri_end
  MessageBox MB_OK|MB_ICONINFORMATION "已检测到 WebView2 运行时，无需重复安装。"
  Quit
ri_end:
FunctionEnd

Section "WebView2 运行时" SecWebView2
  StrCmp $Installed "1" wv_skip
  SetOutPath "$TEMP\TiktokLiveBroadcast-PersonalizedLyricsTool-Runtime"
  File "webview2\MicrosoftEdgeWebView2Setup.exe"
  DetailPrint "正在安装 WebView2 运行时……"
  ExecWait '"$TEMP\TiktokLiveBroadcast-PersonalizedLyricsTool-Runtime\MicrosoftEdgeWebView2Setup.exe" /silent /install' $3
  DetailPrint "WebView2 安装返回码：$3"
  Delete "$TEMP\TiktokLiveBroadcast-PersonalizedLyricsTool-Runtime\MicrosoftEdgeWebView2Setup.exe"
  RMDir "$TEMP\TiktokLiveBroadcast-PersonalizedLyricsTool-Runtime"
wv_skip:
SectionEnd
