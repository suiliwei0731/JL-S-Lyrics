# 本地开发与构建

## 1. 环境要求

- Windows 10/11 x64；Python 3.12。
- Microsoft Edge WebView2 Runtime。
- 酷狗音乐 / QQ 音乐 / 汽水音乐，用于播放器与歌词联调。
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

发布顺序固定为「构建 → 本地覆盖安装 → 提交推送」，不要跳步或调换，尤其不要构建完直接发布。

准备三件事，缺任一项视为未就绪：

1. `src/_version.py` 中的 `VERSION` 是版本号唯一来源（程序显示、`pyproject.toml` 动态元数据和 NSIS 安装包都读它；发版脚本自动 +0.0.1 或按 `--version` 写回）。
2. 在 `CHANGELOG.md` 添加 `## v<版本>` 记录。
3. 准备 `release-notes/RELEASE-NOTES-<版本>.md`。

在 `main` 分支、程序已关闭的状态下执行：

1. 质量门禁：`ruff`、`pytest`，改过前端 JS 时再跑三个 `node --check`。
2. 设置 COS 密钥环境变量：`$env:COS_SECRET_ID='...'`、`$env:COS_SECRET_KEY='...'`。
3. 从仓库根目录执行 `build\build.ps1` 构建（自动上传安装包和清单到 COS），核对 `release\JL-S-PLT-Setup-<版本>.exe` 的文件版本等于 `VERSION`，并确认 `release\JL-S-PLT-Bootstrapper.exe` 已生成（安装器逻辑未改时复用已有产物）。
4. 静默覆盖安装该安装包，核对安装目录程序版本、卸载注册项 `DisplayVersion`、桌面快捷方式，并启动一次确认能起来、退出后无残留进程。
5. 把 `release-notes/INSTALL-STEPS.txt` 的版本号同步为新版本，产出 `release\INSTALL-STEPS-<版本>.txt`。
6. 提交并推送 `main`；不打标签、不建 GitHub Release。
7. 核对 COS 下载地址：安装器 `JL-S-PLT-Bootstrapper.exe`（版本通用）、运行库 `JL-S-PLT-Runtime-Setup.exe` 与 `version.json` 均可访问；**不创建 GitHub Release**。

> **v1.1.2 特例（2026-12-20）**：本次跳过第 4 步本地覆盖安装验证（与 v1.0.6 相同处理），构建后直接提交发布。后续版本恢复完整流程。

分发只用 COS；GitHub 只同步项目文件（`main` 分支），没有标签、Release 和版本附件，也就不存在 GitHub 与线上版本之间的差异：

- 用户下载：固定地址 `https://jl-s-1432296263.cos.ap-guangzhou.myqcloud.com/JL-S-PLT-Bootstrapper.exe`，**只需这一个文件、版本通用**；安装器运行时从 COS 拉取最新本体和（按需）WebView2 运行库。
- 安装器源码未变时随版本沿用同一产物，不随发版重打；本体安装包、运行库、清单 JSON 与安装步骤文本都放 COS。

### 腾讯云 COS 同步

腾讯云 COS 存储桶 `jl-s-1432296263`（广州，公有读私有写）用于程序内自动更新和安装器下载，包含以下清单文件（JSON 格式）：

- `version.json`：本体更新清单，`{"version": "x.y.z", "url": "<COS 本体安装包地址>", "size": <字节数>, "notes": "<更新说明>"}`
- `runtime.json`：运行库下载清单，`{"version": "1.0", "url": "<COS 运行库安装包地址>", "size": <字节数>}`
- `bootstrapper.json`：安装器下载清单，`{"version": "1.0", "url": "<COS 安装器地址>", "size": <字节数>, "notes": "<说明>"}`（固定名，当前无程序读取，保留供外部下载页使用）

`build.ps1` 构建完成后自动执行：
- 上传本体安装包、安装器与清单 JSON 到 COS（`size` 字段已自动填入实际文件大小）。
- 运行库安装包与 `runtime.json` 固定留在 COS，构建不再重复上传；只有加 `-RebuildRuntime` 重建运行库时才覆盖上传。
- COS 密钥通过环境变量 `COS_SECRET_ID` / `COS_SECRET_KEY` 传入，只在本地使用，不写进安装器。
- 不想上传时加 `-SkipCosUpload`。

安装器不变时只需构建本体（`build.ps1` 会跳过运行库和源码未变更的安装器），COS 同步自动完成。

以上只覆盖自动化能验证的部分；真实播放器与直播伴侣捕获仍需按 `docs/regression-checklist.md` 人工回归。

不要在 `build/installer.nsi` 或程序 API 中另外维护当前版本号。README 的版本示例只用于说明命名；CHANGELOG 和发布说明中的版本文字是发布与历史记录，不是程序或构建的版本来源。

## 6. 改动约定

- Python 文件保留 `# -*- coding: utf-8 -*-`，优先标准库，不新增运行时依赖。
- 保持控制台 300ms、浮窗 100ms 轮询及重入保护，不重复注册定时器或事件监听。
- 配置默认值、校验、派生规则集中在 `core/config.py`；文件读写集中在 `core/ipc.py`。
- 播放器差异放在 `players.py`，歌词时间轴和显示层断句不得互相修改数据。
- 歌词线路统一为「自定义歌词目录 → 本播放器本地缓存 → 本播放器在线接口 → lrclib」；
  自定义目录（`config.local_lyric_dir`，全播放器共用）统一走 `lyrics/custom_dir.py`，不要在各处另拼路径。
- 前端资源使用相对路径，shared 文件先于页面专属文件加载。
- 小步修改、独立验证；不做与任务无关的架构重写、视觉调整或兼容别名。
