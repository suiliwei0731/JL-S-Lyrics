# 本地开发与构建

简流歌词工具是面向唱歌直播的歌词美化工具，主打多赛道主题歌词皮肤与专属吸睛歌词效果。本文档说明本地开发、质量检查与构建流程。

## 1. 环境要求

- Windows 10/11 x64；Python 3.12。
- Microsoft Edge WebView2 Runtime。
- 酷狗音乐 / 网易云音乐 / QQ 音乐 / 汽水音乐 / 酷我音乐 / 全民K歌，用于播放器与歌词联调。
- 构建安装包需要 NSIS；可通过 `NSIS_EXE` 指定 `makensis.exe` 路径。
- Node.js 仅用于可选的 `node --check` JS 语法检查，不是运行或构建依赖。

本项目使用 pywebview + 原生 HTML/CSS/JavaScript，不使用 npm、React、Vue、Vite 或 Webpack。不要把用户配置、日志或歌词缓存写入源码目录或安装目录。

## 2. 安装与运行

在仓库根目录执行：

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt -r requirements-dev.txt
python src\app.py
```

正常开发只启动控制台；worker 由控制台自动拉起，浮窗由“开启歌词窗口”按钮拉起。不要单独重复启动浮窗，否则可能产生多个实例。

运行数据和日志位于：

```text
%LOCALAPPDATA%\TiktokLiveBroadcast-PersonalizedLyricsTool\Standard
```

排查问题先查看 `state.json`、`worker.err.log`、`overlay.err.log` 和控制台日志。结论应区分“代码已确认”“实际运行已验证”和“尚待验证”。

## 3. 质量检查

提交前执行：

```powershell
python -m ruff check src tests
python -m pytest -q
```

修改前端 JavaScript 后，如本机有 Node.js，再执行：

```powershell
node --check src\frontend\js\shared.js
node --check src\frontend\js\console.js
node --check src\frontend\js\overlay.js
```

`.github/workflows/quality.yml` 在 Push 和 Pull Request 时使用 `windows-latest`、Python 3.12 执行同一组 Ruff/Pytest 检查。CI 通过不能替代歌词、窗口和直播伴侣捕获的人工回归。

## 4. 构建安装包

在仓库根目录执行：

```powershell
powershell -ExecutionPolicy Bypass -File build\build.ps1
```

脚本依次生成 PyInstaller onedir 程序、独立命名的浮窗 exe 和主程序安装包。输出位置：

```text
dist\简流个性化歌词控制台\       # 可直接运行的程序目录
release\JL-S-PLT-Setup-<版本>.exe
release\JL-S-PLT-Bootstrapper.exe
```

- WebView2 运行库安装包固定放在 COS，不随版本构建或上传；只有运行库依赖升级时才加 `-RebuildRuntime` 重建并覆盖上传（此时才需要 `build\webview2\MicrosoftEdgeWebView2Setup.exe`，缺失会自动下载；禁止下载可加 `-SkipWebView2Download`）。
- 安装器固定名 `JL-S-PLT-Bootstrapper.exe`，运行时总是从 COS 拉取 `version.json` 指向的最新本体，因此不随发版重打；仅当 `bootstrapper.nsi` / `bootstrapper.ps1` / 图标比产物新，或显式加 `-RebuildBootstrapper` 时才重建。
- 找不到 NSIS 时，安装 NSIS 或设置 `$env:NSIS_EXE`。
- 构建后至少启动一次 `dist` 中的控制台 exe，确认前端资源、worker、浮窗和退出清理正常，再生成或发布安装包。

## 5. 版本与发布

- `src/_version.py` 中的 `VERSION` 是版本号唯一来源（程序显示、`pyproject.toml` 动态元数据和 NSIS 安装包都读它）；不要在 `build/installer.nsi` 或程序 API 中另外维护当前版本号。
- 在 `CHANGELOG.md` 添加 `## v<版本>` 记录；README 的版本示例只用于说明命名，CHANGELOG 与发布说明中的版本文字是发布与历史记录，不是程序或构建的版本来源。
- 提交前跑质量门禁：`python -m ruff check src tests`、`python -m pytest -q`；改过前端 JS 时再跑 `node --check`。

发布顺序固定为「构建 → 本地覆盖安装冒烟 → 提交推送」，不要跳步或调换，尤其不要构建完直接发布。
完整发版与分发流程（构建参数、清单更新、覆盖安装冒烟、提交推送）由本机 `release-flow` 流程承载，
不在对外开发文档中展开。

自动化只覆盖能验证的部分；CI 通过不能替代真实播放器与直播伴侣捕获的人工回归。

## 6. 改动约定

- Python 文件保留 `# -*- coding: utf-8 -*-`，优先标准库，不新增运行时依赖。
- 保持控制台 300ms、浮窗 100ms 轮询及重入保护，不重复注册定时器或事件监听。
- 配置默认值、校验、派生规则集中在 `core/config.py`；文件读写集中在 `core/ipc.py`。
- 播放器差异放在 `players.py`，歌词时间轴和显示层断句不得互相修改数据。
- 歌词线路统一为「自定义歌词目录 → 本播放器本地缓存 → 本播放器在线接口 → lrclib」；
  自定义目录（`config.local_lyric_dir`，全播放器共用）统一走 `lyrics/custom_dir.py`，不要在各处另拼路径。
- 前端资源使用相对路径，shared 文件先于页面专属文件加载。
- 小步修改、独立验证；不做与任务无关的架构重写、视觉调整或兼容别名。

## 7. 新增动效皮肤

新增或维护 `src/frontend/motion/<皮肤>/` 下的动效皮肤，遵循
[皮肤开发标准](skin-development.md)：`effect.json` 是页面配置来源，展示元数据集中在
`src/frontend/motion/catalog.json`（当前阶段卡片显示以集中表为准）；`skin.js` 通过
`window.JL_SKIN` 接入唯一 SDK，控制台清单与打包产物由既有机制自动纳入，无需改 Python 或控制台前端。
接口字段与验证工具的权威说明见 `src/frontend/motion/README.md`。
