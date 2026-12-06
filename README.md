# 简流 个性化歌词（酷狗版）

> 抖音直播伴侣实时歌词浮窗 · **v0.9.3 公测版**

![版本](https://img.shields.io/badge/version-0.9.3--beta-orange)
![平台](https://img.shields.io/badge/platform-Windows%2010%2F11%20x64-lightgrey)
![Python](https://img.shields.io/badge/python-3.12-green)
![License](https://img.shields.io/badge/license-MIT-blue)

读取酷狗音乐当前歌曲、歌手、播放状态与实时进度，把歌词以「当前句放大高亮、上下句预览」的形式显示在独立浮窗里，供抖音直播伴侣进行窗口捕获。

> **公测说明**：0.9.3 新增扇形字幕，优化 KTV 逐字扫光流畅度，并完善预览自适应与控制台布局；界面、配置项和交互仍可能随版本调整，欢迎通过 Issues 反馈。

---

## 界面预览

![控制台界面](assets/screenshots/console.png)

> 控制台默认尺寸为 1400×1000，三列布局：左侧为歌词预览与播放同步，中间为配色预设与歌词样式，右侧为布局、浮窗输出与鼠标模式。

---

## 下载与安装

### 方式一：直接安装（推荐普通用户）

打开本仓库的 [Releases](../../releases) 页面，下载以下文件：

| 文件 | 用途 |
| --- | --- |
| `TiktokLiveBroadcast-PersonalizedLyricsTool-Runtime-Setup.exe` | WebView2 运行库，只需安装一次 |
| `TiktokLiveBroadcast-PersonalizedLyricsTool-Setup-0.9.3.exe` | 主程序安装包 |
| `INSTALL-STEPS-0.9.3.txt` | 安装与使用说明（即安装步骤.txt） |

> 受 GitHub 附件命名限制，安装步骤文件在下载列表中显示为 `INSTALL-STEPS-0.9.3.txt`，内容即安装步骤.txt。

安装顺序：

1. 先运行 `TiktokLiveBroadcast-PersonalizedLyricsTool-Runtime-Setup.exe`（系统已安装 WebView2 会提示无需重复安装）；
2. 再运行 `TiktokLiveBroadcast-PersonalizedLyricsTool-Setup-0.9.3.exe`，按提示点击“下一步”；
3. 安装完成后，桌面会出现“简流 个性化歌词（酷狗版）”快捷方式。

<img src="assets/screenshots/desktop-shortcut.png" alt="桌面快捷方式" width="120">

两个安装包放在同一目录时，主程序安装包会自动调用运行库安装包。安装按用户级别进行，无需管理员权限。

### 方式二：下载源码自己研究

在 Releases 页面最下方的 **Source code (zip)** 下载源码压缩包，或直接克隆仓库：

```powershell
git clone https://github.com/suiliwei0731/Tiktok-live-broadcast---personalized-lyrics-tool.git
cd Tiktok-live-broadcast---personalized-lyrics-tool
pip install -r requirements.txt
python kugou\app.py
```

也可以双击 `run.bat` 启动。

源码运行要求：Windows 10/11 x64，已安装 WebView2 Runtime（Win11 与新版 Win10 默认自带），并打开酷狗音乐播放歌曲。

---

## 功能特性

- 读取酷狗音乐当前歌曲、歌手、播放状态与实时进度
- 当前句放大高亮，上下句预览，已播 / 预备行数各 0–3 行可调
- 当前歌词字号与上下歌词字号独立设置：当前行单独调节，上下行以设定字号为起点逐行递减 12px（最低 12px）
- 浮窗与控制台预览共用同一字体设置与字重（非加粗），所见即所得
- 全新赛博 HUD 控制台：三列布局、实时歌词预览、无边框窗口、内置最小化 / 关闭、顶部拖拽
- 5 套配色预设：简约白 / 金色 / 青色 / 粉色 / 绿色，一键同步当前与上下歌词颜色
- KTV 逐字扫光独立开关，扫光颜色可调；动画帧驱动提升流畅度；KRC 有逐字时间戳时按字填充，LRC 无逐字数据时回退为整行渐进填充
- 播放进度延迟补偿（±3000ms），手动校准音画同步
- 单行最大字数限制 6–24 字，超出自动折行（仅显示层，不影响歌词时间，KTV 开启时同样折行）
- 歌词浮窗支持**绿幕**与**真透明**两种背景模式，供直播伴侣捕获
- 控制台可切换**移动模式 / 穿透模式**：移动模式可按住浮窗拖动；穿透模式点击落到下方窗口，浮窗不遮挡直播操作
- 支持**平行 / 扇形**两种歌词模式：扇形按对齐方向收拢，左对齐圆心在左、向右发散，右对齐圆心在右、向左发散，居中与平行一致；半径与行距成反比，行距越大弧越弯
- 当前行左侧 ▶ 三角箭头，内联对齐（跟随左/中/右），大小 8–60px 可调，可隐藏
- 浮窗高度按可见行实测高度固定，滚动时预留一行避免裁切
- 控制台与浮窗分离为两个进程、不同 exe 名（`TiktokLiveBroadcast-PersonalizedLyricsTool.exe` / `TiktokLiveBroadcast-PersonalizedLyricsTool-Overlay.exe`），直播伴侣可分别捕获
- 酷狗识别不依赖安装路径：进程名、窗口标题、系统媒体会话三重匹配
- 自动搜索歌词（酷狗 KRC → lrclib 兜底 → 本地缓存），支持手动导入 LRC

---

## 当前版本限制（公测）

- **LRC 歌词没有逐字时间戳**：此时 KTV 扫光回退为整行渐进填充；酷狗 KRC 歌词可逐字/逐词扫光。
- 透明背景能否被直播伴侣识别，取决于其“窗口捕获”是否支持透明通道；不支持时请使用绿幕模式 + 色度键。
- 部分酷狗版本或窗口状态下，UIAutomation 读取进度可能延迟或失败；请保持酷狗主窗口不要最小化到托盘。
- 控制台默认尺寸为 1400×1000；较小视口下自动压缩间距，避免设置项重叠。
- 公测期间配置项、默认值和界面细节可能继续调整。

---

## 使用说明

### 快速开始

1. 打开酷狗音乐并播放歌曲（主窗口不要最小化到托盘）；
2. 启动本程序，点击控制台右上角“开启歌词窗口”；
3. 在抖音直播伴侣中：添加素材 → 窗口 → 选择 **简流 个性化歌词 · 歌词浮窗** 对应的浮窗进程；
4. 在控制台调整字体、颜色、字号、行数、单行字数、滚动速度、背景模式、KTV 扫光与延迟补偿。

### 操作界面分区

| 区域 | 位置 | 作用 |
| --- | --- | --- |
| 顶部状态栏 | 窗口顶端 | 当前歌曲、歌手、LIVE 播放状态、播放进度；右上角“开启歌词窗口”与最小化 / 关闭 |
| 歌词预览 | 左上 | 实时预览浮窗效果，显示缩放比例与当前背景；底部汇总配色、字号、行距、对齐 |
| 播放与同步 | 左下 | 播放进度、延迟补偿（-3000 ~ +3000 ms）、酷狗连接与歌词加载状态、重新搜索歌词、导入 LRC |
| 配色预设 | 中上 | 简约白 / 金色 / 青色 / 粉色 / 绿色五套配色，一键同时设置当前与上下歌词颜色 |
| 歌词样式 | 中 | 全局字体、当前歌词颜色与字号、上下歌词颜色与字号、KTV 逐字扫光开关与颜色 |
| 滚动与换行 | 中下 | 切行滚动速度（0.10–1.50 s）、单行最大字数（6–24 字，超出自动折行） |
| 布局与输出 | 右上 | 对齐方式、平行 / 扇形歌词模式、三角标记与箭头大小、行间距、已播 / 预备行数、浮窗进程名与实测高度 |
| 背景与鼠标 | 右下 | 绿幕 / 透明背景与背景色；鼠标移动 / 穿透模式 |

### 操作与快捷键

> 当前版本未提供全局键盘快捷键，界面操作全部通过鼠标完成。

| 操作 | 方式 |
| --- | --- |
| 移动控制台 | 窗口无边框，按住顶部品牌名或当前歌曲区域拖动 |
| 最小化 / 关闭控制台 | 右上角“—”“×”按钮 |
| 显示 / 隐藏歌词浮窗 | 点击“开启歌词窗口”，显示后按钮变为“关闭歌词窗口” |
| 移动歌词浮窗 | 鼠标模式切到“移动”，按住浮窗拖动 |
| 点击穿透浮窗 | 鼠标模式切到“穿透”，点击落到下方窗口，不遮挡直播操作 |
| 微调数值 | 拖动滑块；延迟补偿也可在数字框中直接输入 |
| 重新获取歌词 | 点击“重新搜索歌词” |
| 使用本地歌词 | 点击“导入 LRC”，选择 `.lrc` 文件 |

**数据目录**：`%LOCALAPPDATA%\TiktokLiveBroadcast-PersonalizedLyricsTool\Kugou`

旧版 `%LOCALAPPDATA%\DouyinLiveSing\Kugou` 与 `%LOCALAPPDATA%\GCLyrics` 的数据会在首次启动时自动迁移；卸载时保留配置与歌词缓存。

---

## 技术栈

| 模块 | 技术 |
| --- | --- |
| 桌面容器 | [pywebview](https://github.com/r0x0r/pywebview) 6（WinForms + WebView2） |
| .NET 互操作 | pythonnet / .NET Framework WinForms |
| 酷狗播放状态 | Windows GSMTC（`winsdk`）+ UI Automation（`uiautomation` / `comtypes`） |
| 歌词来源 | 酷狗 KRC 在线接口 → lrclib 兜底 → 本地 JSON 缓存 |
| 前端 | 原生 HTML / CSS / JavaScript |
| 进程模型 | 控制台进程 + 独立歌词浮窗进程 + 独立采集子进程（看门狗重启，避免 UIA 卡死冻结界面） |
| 打包 | PyInstaller（onedir）+ NSIS 3 + WebView2 Evergreen 离线安装包 |
| 运行环境 | Python 3.12 / Windows 10、11 x64 |

---

## 目录结构

```text
.
├─ kugou/                      # 酷狗版
│  ├─ app.py                   # 主程序：控制台 + 歌词浮窗（独立进程）+ 采集子进程入口
│  ├─ app_paths.py             # 资源/用户数据路径与旧版迁移
│  ├─ kugou_state.py           # GSMTC + UIA 酷狗状态采集
│  ├─ lyric_provider.py        # 歌词获取、KRC/LRC 解析与缓存
│  ├─ state_worker.py          # 采集子进程（看门狗可重启）
│  ├─ public/                  # console.html / overlay.html / 品牌图标
│  ├─ build/                   # PyInstaller spec、NSIS 脚本、图标、打包脚本
│  ├─ dist/                    # PyInstaller 产物（自动生成，已 gitignore）
│  └─ release/                 # NSIS 安装包（自动生成，已 gitignore）
├─ assets/                     # 品牌图标等素材
├─ run.bat                     # 源码运行脚本
├─ requirements.txt
├─ CHANGELOG.md
├─ LICENSE
└─ README.md
```

---

## 打包安装包

```powershell
powershell -ExecutionPolicy Bypass -File kugou\build\build.ps1
```

- 主程序安装包：`kugou\release\TiktokLiveBroadcast-PersonalizedLyricsTool-Setup-0.9.3.exe`
- 运行库安装包：`kugou\release\TiktokLiveBroadcast-PersonalizedLyricsTool-Runtime-Setup.exe`（WebView2，约 280MB）
  - 依赖不变，产物名固定，已存在时自动跳过；需要重建加 `-RebuildRuntime`
- 打包使用本机 Python 依赖与本地 NSIS，不联网下载 Electron/npm 包
- 打包后自动复制主 exe 为 `TiktokLiveBroadcast-PersonalizedLyricsTool-Overlay.exe`，保证两个窗口 exe 名不同

---

## 版本与命名规范

| 项目 | 规则 | 示例 |
| --- | --- | --- |
| 产品主名 | 简流 个性化歌词 | — |
| 源码目录 | 小写平台名 | `kugou/` |
| 可执行文件 | 主程序名 | `TiktokLiveBroadcast-PersonalizedLyricsTool.exe` |
| 浮窗独立进程 | 主程序名 + `-Overlay` | `TiktokLiveBroadcast-PersonalizedLyricsTool-Overlay.exe` |
| 安装包 | 主程序名 + `-Setup-<version>` | `TiktokLiveBroadcast-PersonalizedLyricsTool-Setup-0.9.3.exe` |
| 运行库安装包 | 主程序名 + `-Runtime-Setup` | `TiktokLiveBroadcast-PersonalizedLyricsTool-Runtime-Setup.exe` |
| Release 标签 | `v<version>` | `v0.9.3` |
| 桌面快捷方式 | 简流 个性化歌词（<平台>版） | 简流 个性化歌词（酷狗版） |

> 主程序名与仓库名对齐；酷狗版标识保留在中文显示名与数据子目录 `Kugou`。  
> 公测版从 `v0.9.0` 起重新编号；早期内部 1.0.x 构建不再沿用。

---

## 常见问题

- **提示未连接酷狗**：确认酷狗正在播放，且主窗口未最小化到托盘；程序按进程名、窗口标题和系统媒体会话匹配，不依赖安装路径。
- **没有歌词**：优先读取酷狗在线歌词，失败时使用 lrclib；仍无结果可在控制台点击“导入 LRC”。
- **界面空白 / 无法启动**：先安装运行库包（WebView2）；源码运行请确认系统已安装 WebView2 Runtime。
- **透明背景不生效**：直播伴侣的窗口捕获需支持透明通道；不支持时改用绿幕模式 + 色度键。
- **直播伴侣只能看到一个窗口**：确认使用的是 `TiktokLiveBroadcast-PersonalizedLyricsTool-Overlay.exe` 对应的浮窗窗口，而不是控制台。
- **KTV 没有逐字效果**：确认歌词来自酷狗 KRC（有逐字时间戳）；手动导入的 LRC 没有逐字数据，只能整行填充。

---

## 版本记录

见 [CHANGELOG.md](CHANGELOG.md)。

## 许可证

[MIT](LICENSE)
