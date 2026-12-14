# 本地开发与构建

## 1. 环境要求

- Windows 10/11 x64；Python 3.12。
- Microsoft Edge WebView2 Runtime。
- 酷狗音乐或 QQ 音乐，用于播放器与歌词联调。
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

脚本依次生成 WebView2 运行库安装包、PyInstaller onedir 程序、独立命名的浮窗 exe 和主程序安装包。输出位置：

```text
dist\简流个性化歌词控制台\       # 可直接运行的程序目录
release\JL-S-PLT-Setup-<版本>.exe
release\JL-S-PLT-Runtime-Setup.exe
```

- WebView2 安装包已存在时默认复用；需要重建时加 `-RebuildRuntime`。
- `build\webview2\MicrosoftEdgeWebView2Setup.exe` 缺失时脚本会下载；禁止下载可加 `-SkipWebView2Download`，但此时必须预先放置该文件。
- 找不到 NSIS 时，安装 NSIS 或设置 `$env:NSIS_EXE`。
- 构建后至少启动一次 `dist` 中的控制台 exe，确认前端资源、worker、浮窗和退出清理正常，再生成或发布安装包。

## 5. 版本与发布

1. 只修改 `src/_version.py` 中的 `VERSION`。程序显示、`pyproject.toml` 动态元数据和 NSIS 安装包都读取该值。
2. 在 `CHANGELOG.md` 添加同版本记录，并准备 `release-notes/` 中的发布说明。
3. 执行质量检查和 `docs/regression-checklist.md`。
4. 从仓库根目录构建，核对 `release/JL-S-PLT-Setup-<版本>.exe` 的版本与大小。
5. 安装构建产物，确认桌面快捷方式、卸载注册信息、程序显示版本一致，并完成基本播放与浮窗冒烟。
6. 使用 `v<版本>` 作为 Release 标签，上传主程序安装包；WebView2 运行库只在依赖变化时重新发布。

不要在 `build/installer.nsi` 或程序 API 中另外维护当前版本号。README 的版本示例只用于说明命名；CHANGELOG 和发布说明中的版本文字是发布与历史记录，不是程序或构建的版本来源。

## 6. 改动约定

- Python 文件保留 `# -*- coding: utf-8 -*-`，优先标准库，不新增运行时依赖。
- 保持控制台 300ms、浮窗 100ms 轮询及重入保护，不重复注册定时器或事件监听。
- 配置默认值、校验、派生规则集中在 `core/config.py`；文件读写集中在 `core/ipc.py`。
- 播放器差异放在 `players.py`，歌词时间轴和显示层断句不得互相修改数据。
- 前端资源使用相对路径，shared 文件先于页面专属文件加载。
- 小步修改、独立验证；不做与任务无关的架构重写、视觉调整或兼容别名。
