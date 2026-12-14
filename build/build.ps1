# 简流歌词工具（正式版）离线打包脚本
# 用法：powershell -ExecutionPolicy Bypass -File build\build.ps1 [-RebuildRuntime]
# 产物：
#   dist\简流个性化歌词控制台\
#   release\JL-S-PLT-Setup-<版本>.exe        （主程序，每次发版生成）
#   release\JL-S-PLT-Runtime-Setup.exe       （WebView2 依赖，已存在则跳过）
param(
  [switch]$SkipWebView2Download,
  [switch]$RebuildRuntime,
  [switch]$SkipRuntime
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$packageBase = 'JL-S-PLT'
$appVersion = python -c "import sys; sys.path.insert(0, 'src'); from _version import VERSION; print(VERSION)"
if ($LASTEXITCODE -ne 0 -or -not $appVersion) { throw '无法从 src/_version.py 读取版本号' }
$appVersion = $appVersion.Trim()
Write-Host "应用版本：$appVersion"

$build = Join-Path $root 'build'
$dist = Join-Path $root 'dist'
$release = Join-Path $root 'release'
$work = Join-Path $build 'pyinstaller\work'

# 生成 Windows 文件版本资源，让 exe 属性显示版本号（由 app.spec 引用）
$verParts = $appVersion.Split('.')
while ($verParts.Count -lt 3) { $verParts += '0' }
$verTuple = "($($verParts[0]),$($verParts[1]),$($verParts[2]),0)"
$versionInfo = Join-Path $build 'version_info.txt'
$viText = @"
VSVersionInfo(
  ffi=FixedFileInfo(filevers=$verTuple, prodvers=$verTuple, mask=0x3f, flags=0x0, OS=0x40004, fileType=0x1, subtype=0x0, date=(0,0)),
  kids=[StringFileInfo([StringTable('080404b0', [
    StringStruct('CompanyName','简流'),
    StringStruct('FileDescription','简流歌词工具（正式版）'),
    StringStruct('FileVersion','$appVersion'),
    StringStruct('InternalName','JL-S-Lyrics'),
    StringStruct('LegalCopyright','MIT License'),
    StringStruct('OriginalFilename','简流个性化歌词控制台.exe'),
    StringStruct('ProductName','简流歌词工具（正式版）'),
    StringStruct('ProductVersion','$appVersion')])]),
    VarFileInfo([VarStruct('Translation',[2052,1200])])
  ]
)
"@
# 无 BOM 写入，PyInstaller 直接 eval 该文件，带 BOM 会解析失败
[System.IO.File]::WriteAllText($versionInfo, $viText, (New-Object System.Text.UTF8Encoding($false)))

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
$runtimeExe = Join-Path $release "$packageBase-Runtime-Setup.exe"
if ($SkipRuntime -and -not $RebuildRuntime) {
  Write-Host '按 -SkipRuntime 跳过运行库安装包'
} elseif ((Test-Path $runtimeExe) -and -not $RebuildRuntime) {
  Write-Host "运行库安装包已存在，跳过：$runtimeExe（需要重建请加 -RebuildRuntime）"
} else {
  $wv = Join-Path $build 'webview2\MicrosoftEdgeWebView2Setup.exe'
  if (-not (Test-Path $wv)) {
    if ($SkipWebView2Download) { throw "缺少 $wv，且指定了 -SkipWebView2Download" }
    Write-Host '下载 WebView2 离线安装包（约 200MB，只需下载一次）...'
    New-Item -ItemType Directory -Force (Split-Path $wv) | Out-Null
    try {
      Invoke-WebRequest -Uri 'https://go.microsoft.com/fwlink/p/?LinkId=2124701' -OutFile $wv -UseBasicParsing -TimeoutSec 900
    } catch {
      Remove-Item $wv -Force -ErrorAction SilentlyContinue
      throw "下载 WebView2 安装包失败：$($_.Exception.Message)。可手动下载 MicrosoftEdgeWebView2Setup.exe 放到 $wv，或加 -SkipRuntime 只打主程序包"
    }
  } else {
    Write-Host "使用已缓存的 WebView2 安装包：$wv"
  }
  & $nsis (Join-Path $build 'runtime.nsi')
  if ($LASTEXITCODE -ne 0) { throw 'NSIS 生成运行库安装包失败' }
}

# 2) PyInstaller（onedir，离线使用本机依赖）
python -m PyInstaller --noconfirm --clean --distpath $dist --workpath $work (Join-Path $build 'app.spec')
if ($LASTEXITCODE -ne 0) { throw 'PyInstaller 打包失败' }

# 2.5) 生成独立浮窗进程：把控制台 exe 复制一份改名为简流个性化歌词窗口.exe
# 这样两个窗口的 exe 名不同，抖音直播伴侣能分别捕获
$distDir = Join-Path $dist '简流个性化歌词控制台'
$mainExe = Join-Path $distDir '简流个性化歌词控制台.exe'
$overlayExe = Join-Path $distDir '简流个性化歌词窗口.exe'
Copy-Item -LiteralPath $mainExe -Destination $overlayExe -Force
Write-Host "已生成浮窗进程副本：简流个性化歌词窗口.exe"

# 3) 生成主程序安装包（版本号与程序界面共用 src/_version.py）
& $nsis "/DAPP_VERSION=$appVersion" (Join-Path $build 'installer.nsi')
if ($LASTEXITCODE -ne 0) { throw 'NSIS 生成安装包失败' }

Get-ChildItem $release -Filter "$packageBase-*Setup*.exe" |
  Sort-Object LastWriteTime -Descending |
  Select-Object FullName, Length, LastWriteTime |
  Format-Table -AutoSize
