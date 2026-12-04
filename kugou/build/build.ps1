# 简流 个性化歌词（酷狗版）离线打包脚本
# 用法：powershell -ExecutionPolicy Bypass -File kugou\build\build.ps1 [-RebuildRuntime]
# 产物：
#   kugou\dist\TiktokLiveBroadcast-PersonalizedLyricsTool\
#   kugou\release\TiktokLiveBroadcast-PersonalizedLyricsTool-Setup-<版本>.exe        （主程序，每次发版生成）
#   kugou\release\TiktokLiveBroadcast-PersonalizedLyricsTool-Runtime-Setup.exe       （WebView2 依赖，已存在则跳过）
param(
  [switch]$SkipWebView2Download,
  [switch]$RebuildRuntime
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$build = Join-Path $root 'build'
$dist = Join-Path $root 'dist'
$release = Join-Path $root 'release'
$work = Join-Path $build 'pyinstaller\work'

# 查找离线 NSIS：环境变量 > 系统安装 > electron-builder 缓存
$nsis = $env:NSIS_EXE
if (-not $nsis) {
  $candidates = @(
    (Join-Path ${env:ProgramFiles(x86)} 'NSIS\makensis.exe'),
    (Join-Path $env:ProgramFiles 'NSIS\makensis.exe')
  )
  $cache = Join-Path $env:LOCALAPPDATA 'electron-builder\Cache'
  if (Test-Path $cache) {
    $candidates += Get-ChildItem $cache -Recurse -Filter makensis.exe -ErrorAction SilentlyContinue |
      Where-Object { $_.FullName -match '\\Bin\\' } |
      Sort-Object LastWriteTime -Descending |
      ForEach-Object { $_.FullName }
  }
  $nsis = $candidates | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
}
if (-not $nsis) { throw '未找到 makensis.exe，请安装 NSIS 或设置环境变量 NSIS_EXE' }

New-Item -ItemType Directory -Force $release | Out-Null

# 1) WebView2 运行库安装包（依赖不变，产物复用，不随版本重复打包）
$runtimeExe = Join-Path $release 'TiktokLiveBroadcast-PersonalizedLyricsTool-Runtime-Setup.exe'
if ((Test-Path $runtimeExe) -and -not $RebuildRuntime) {
  Write-Host "运行库安装包已存在，跳过：$runtimeExe（需要重建请加 -RebuildRuntime）"
} else {
  $wv = Join-Path $build 'webview2\MicrosoftEdgeWebView2Setup.exe'
  if (-not (Test-Path $wv)) {
    if ($SkipWebView2Download) { throw "缺少 $wv，且指定了 -SkipWebView2Download" }
    Write-Host '下载 WebView2 离线安装包...'
    New-Item -ItemType Directory -Force (Split-Path $wv) | Out-Null
    Invoke-WebRequest -Uri 'https://go.microsoft.com/fwlink/p/?LinkId=2124701' -OutFile $wv -UseBasicParsing
  }
  & $nsis (Join-Path $build 'runtime.nsi')
  if ($LASTEXITCODE -ne 0) { throw 'NSIS 生成运行库安装包失败' }
}

# 2) PyInstaller（onedir，离线使用本机依赖）
python -m PyInstaller --noconfirm --clean --distpath $dist --workpath $work (Join-Path $build 'app.spec')
if ($LASTEXITCODE -ne 0) { throw 'PyInstaller 打包失败' }

# 2.5) 生成独立浮窗进程：把主 exe 复制一份改名为 TiktokLiveBroadcast-PersonalizedLyricsTool-Overlay.exe
# 这样两个窗口的 exe 名不同，抖音直播伴侣能分别捕获
$distDir = Join-Path $dist 'TiktokLiveBroadcast-PersonalizedLyricsTool'
$mainExe = Join-Path $distDir 'TiktokLiveBroadcast-PersonalizedLyricsTool.exe'
$overlayExe = Join-Path $distDir 'TiktokLiveBroadcast-PersonalizedLyricsTool-Overlay.exe'
Copy-Item -LiteralPath $mainExe -Destination $overlayExe -Force
Write-Host "已生成浮窗进程副本：TiktokLiveBroadcast-PersonalizedLyricsTool-Overlay.exe"

# 3) 生成主程序安装包
& $nsis (Join-Path $build 'installer.nsi')
if ($LASTEXITCODE -ne 0) { throw 'NSIS 生成安装包失败' }

Get-ChildItem $release -Filter 'TiktokLiveBroadcast-PersonalizedLyricsTool-*Setup*.exe' |
  Sort-Object LastWriteTime -Descending |
  Select-Object FullName, Length, LastWriteTime |
  Format-Table -AutoSize
