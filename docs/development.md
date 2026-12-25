# 本地开发

简流歌词工具是面向唱歌直播的歌词美化工具，主打多赛道主题歌词皮肤与专属吸睛歌词效果。本文档说明源码运行、开发自检与改动约定；安装包构建与发布工具由维护者本地维护，不随仓库分发。

## 1. 环境要求

- Windows 10/11 x64；Python 3.12。
- Microsoft Edge WebView2 Runtime。
- 酷狗音乐 / 网易云音乐 / QQ 音乐 / 汽水音乐 / 酷我音乐 / 全民K歌，用于播放器与歌词联调。
- Node.js 仅用于可选的 `node --check` JS 语法检查，不是运行依赖。

本项目使用 pywebview + 原生 HTML/CSS/JavaScript，不使用 npm、React、Vue、Vite 或 Webpack。不要把用户配置、日志或歌词缓存写入源码目录或安装目录。

## 2. 安装与运行

在仓库根目录执行：

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
# 需要 ruff 等开发检查工具时再装
python -m pip install -r requirements-dev.txt
python src\app.py
```

正常开发只启动控制台；worker 由控制台自动拉起，浮窗由“开启歌词窗口”按钮拉起。不要单独重复启动浮窗，否则可能产生多个实例。

运行数据和日志位于：

```text
%LOCALAPPDATA%\TiktokLiveBroadcast-PersonalizedLyricsTool\Standard
```

排查问题先查看 `state.json`、`worker.err.log`、`overlay.err.log` 和控制台日志。结论应区分“代码已确认”“实际运行已验证”和“尚待验证”。

## 3. 自检

修改前端 JavaScript 后，如本机有 Node.js，执行：

```powershell
node --check src\frontend\js\shared.js
node --check src\frontend\js\console.js
node --check src\frontend\js\overlay.js
```

修改 Python 后可执行 `python -m ruff check src`（先装 `requirements-dev.txt`）。静态检查不能替代歌词、窗口和直播伴侣捕获的人工回归。

## 4. 构建与发布

安装包构建、COS 上传与版本发布由维护者在本地发版工具中完成，相关脚本不随本仓库分发。公开仓库需要遵守的约定：

- `src/_version.py` 中的 `VERSION` 是版本号唯一来源（程序显示与 `pyproject.toml` 动态元数据都读它）；
- 新增皮肤与资源放在 `src/frontend/` 下即可随打包整体进入安装包，无需改构建脚本；
- 不要手工改 README 的版本号与皮肤名单（发布流程会回写）。

自动化只覆盖能验证的部分；静态检查不能替代真实播放器与直播伴侣捕获的人工回归。

## 5. 改动约定

- Python 文件保留 `# -*- coding: utf-8 -*-`，优先标准库，不新增运行时依赖。
- 保持控制台 300ms、浮窗 100ms 轮询及重入保护，不重复注册定时器或事件监听。
- 配置默认值、校验、派生规则集中在 `core/config.py`；文件读写集中在 `core/ipc.py`。
- 播放器差异放在 `players.py`，歌词时间轴和显示层断句不得互相修改数据。
- 歌词线路统一为「自定义歌词目录 → 本播放器本地缓存 → `players.py` 登记的在线来源 → lrclib」。
  在线来源默认是本播放器自己的接口；全民K歌没有自己的在线接口，未命中本地 QRC 时登记为酷狗 / QQ / 网易云，这是唯一例外，不要在 `provider.py` 再写 `if player == ...`。
  自定义目录（`config.local_lyric_dir`，全播放器共用）统一走 `lyrics/custom_dir.py`，不要在各处另拼路径。
- 前端资源使用相对路径，shared 文件先于页面专属文件加载。
- 小步修改、独立验证；不做与任务无关的架构重写、视觉调整或兼容别名。

## 6. 新增动效皮肤

新增或维护 `src/frontend/motion/<皮肤>/` 下的动效皮肤，遵循
[皮肤开发标准](skin-development.md)：`effect.json` 是页面配置来源，展示元数据集中在
`src/frontend/motion/catalog.json`（当前阶段卡片显示以集中表为准）；`skin.js` 通过
`window.JL_SKIN` 接入唯一 SDK，控制台清单与打包产物由既有机制自动纳入，无需改 Python 或控制台前端。
接口字段与验证工具的权威说明见 `src/frontend/motion/README.md`。
