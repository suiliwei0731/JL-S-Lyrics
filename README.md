# 抖音直播伴侣-个性化歌唱

> 实时歌词浮窗，让直播间的歌词“按句滚动、可调节奏”。  
> 当前版本：**酷狗版 v1.0.3**

![版本](https://img.shields.io/badge/version-1.0.3-blue)
![平台](https://img.shields.io/badge/platform-Windows%2010%2F11%20x64-lightgrey)
![Python](https://img.shields.io/badge/python-3.12-green)

## 版本规划

| 版本 | 状态 | 说明 |
| --- | --- | --- |
| 酷狗版 | `v1.0.3` | 当前发布，读取酷狗音乐播放状态与歌词 |
| 网易云版 | 规划中 | 复用公共 UI 与歌词框架，新增网易云数据源 |
| QQ 音乐版 | 规划中 | 复用公共 UI 与歌词框架，新增 QQ 音乐数据源 |

## 下载

1. 打开本仓库的 [Releases](../../releases/latest) 页面；
2. 首次使用先安装运行库 `DouyinLiveSing-Kugou-Runtime-Setup.exe`（WebView2，只需安装一次）；
3. 再安装主程序 `DouyinLiveSing-Kugou-Setup-1.0.3.exe`，桌面会出现"抖音直播伴侣-个性化歌唱（酷狗版）"快捷方式。

> 两个安装包放在同一目录时，主程序安装包检测到缺少运行库会自动调用运行库安装包。

想研究源码的用户，可以直接 `Code → Download ZIP`，或 `git clone` 后按"源码运行"操作。

## 功能特性

- 读取酷狗音乐当前歌曲、歌手、播放状态与实时进度
- 当前句放大高亮，上下句预览，可配置保留行数（已播/预备各 0–5 行）
- 播放进度延迟补偿（±3000ms），手动校准音画同步
- 单行最大字数限制，超出自动折行（仅显示层，不影响歌词时间）
- 逐字扫光（KTV）皮肤、6 套配色预设
- 歌词浮窗支持**绿幕**与**真透明**两种背景模式，供直播伴侣捕获
- 切换动画：进入时颜色即刻、字号与位移慢速过渡；离开时先变色，再慢慢缩小字号
- 当前行左侧 ▶ 三角箭头，内联对齐（跟随左/中/右自动调整），大小 8–60px 可调，可隐藏
- 浮窗高度按「可见行数」固定计算，顶部预留空白；只绘制已播/当前/预备行，未配置的行不显示
- 控制台可切换**移动模式 / 穿透模式**：移动模式下按住浮窗任意位置拖动；穿透模式下鼠标点击穿透到下方窗口，浮窗不遮挡直播操作
- 酷狗识别不依赖安装路径：进程名、窗口标题、系统媒体会话三重匹配
- **控制台与浮窗分离**：两个独立进程、不同 exe 名（`DouyinLiveSing-Kugou.exe` / `DouyinLiveSing-Kugou-Overlay.exe`），直播伴侣可分别捕获
- 控制台顶部显示版本号、播放状态、进度、皮肤名

## 技术栈

| 模块 | 技术 |
| --- | --- |
| 桌面容器 | [pywebview](https://github.com/r0x0r/pywebview) 6（WinForms + WebView2） |
| .NET 互操作 | pythonnet / .NET Framework WinForms |
| 酷狗播放状态 | Windows GSMTC（`winsdk`）+ UI Automation（`uiautomation` / `comtypes`） |
| 歌词来源 | 酷狗 KRC 在线接口 → lrclib 兜底 → 本地 JSON 缓存 |
| 前端 | 原生 HTML / CSS / JavaScript |
| 进程模型 | 控制台进程 + 独立歌词浮窗进程（不同 exe 名）+ 独立采集子进程（看门狗重启，避免 UIA 卡死冻结界面） |
| 打包 | PyInstaller（onedir）+ NSIS 3 + WebView2 Evergreen 离线安装包 |
| 运行环境 | Python 3.12 / Windows 10、11 x64 |

## 目录结构

```text
.
├─ kugou/                      # 酷狗版（未来：netease/、qqmusic/）
│  ├─ app.py                   # 主程序：控制台 + 歌词浮窗（独立进程）+ 采集子进程入口
│  ├─ app_paths.py             # 资源/用户数据路径与旧版迁移
│  ├─ lyric_provider.py        # 歌词获取、解析与缓存
│  ├─ state_worker.py          # 采集子进程（UIA 读取酷狗播放状态）
│  ├─ public/                  # console.html / overlay.html
│  ├─ build/                   # PyInstaller spec、NSIS 脚本、图标
│  ├─ dist/                    # PyInstaller 产物（自动生成，已 gitignore）
│  └─ release/                 # NSIS 安装包（自动生成，已 gitignore）
├─ assets/                     # 图标等素材
├─ run.bat                     # 源码运行脚本
├─ requirements.txt
└─ README.md
```

## 源码运行

```powershell
pip install -r requirements.txt
python kugou\app.py
```

或直接双击 `run.bat`。

运行要求：Windows 10/11 x64，已安装 WebView2 Runtime（Win11 与新版 Win10 默认自带），并打开酷狗音乐播放歌曲。

## 打包安装包

```powershell
powershell -ExecutionPolicy Bypass -File kugou\build\build.ps1
```

- 主程序安装包：`kugou\release\DouyinLiveSing-Kugou-Setup-1.0.3.exe`（每次发版生成，约 25MB）
- 运行库安装包：`kugou\release\DouyinLiveSing-Kugou-Runtime-Setup.exe`（WebView2，约 280MB）
  - 依赖不变，产物名固定，已存在时自动跳过；需要重建加 `-RebuildRuntime`
- 离线打包：使用本机 Python 依赖与本地 NSIS，不联网下载 Electron/npm 包
- 浮窗独立进程：打包后自动复制主 exe 改名为 `DouyinLiveSing-Kugou-Overlay.exe`，两个 exe 名不同 → 直播伴侣能分别捕获
- WebView2 离线安装包缓存在 `kugou\build\webview2\`，首次构建会自动下载一次
- 安装包按用户安装（`%LOCALAPPDATA%\Programs\DouyinLiveSing-Kugou`），不需要管理员权限

## 使用说明

1. 打开酷狗音乐并播放歌曲（主窗口不要最小化到托盘）；
2. 启动本程序，点击"开启歌词窗口"；
3. 在抖音直播伴侣中：添加素材 → 窗口 → **可以看到两个独立的窗口条目**（控制台 + 歌词浮窗），选浮窗那个；
4. 按需要设置字体、颜色、字号、行数、单行字数、滚动速度、背景模式、箭头大小与延迟补偿。

**数据目录**：`%LOCALAPPDATA%\DouyinLiveSing\Kugou`  
旧版 `%LOCALAPPDATA%\GCLyrics` 的数据会在首次启动时自动迁移；卸载时保留配置与歌词缓存。

## 版本与命名规范

为保证后续网易云版、QQ 音乐版风格统一，统一采用以下命名：

| 项目 | 规则 | 示例 |
| --- | --- | --- |
| 产品主名 | 抖音直播伴侣-个性化歌唱 | — |
| 源码目录 | 小写平台名 | `kugou/`、`netease/`、`qqmusic/` |
| 可执行文件 | `DouyinLiveSing-<Edition>.exe` | `DouyinLiveSing-Kugou.exe` |
| 浮窗独立进程 | `DouyinLiveSing-<Edition>-Overlay.exe`（由 build.ps1 自动生成） | `DouyinLiveSing-Kugou-Overlay.exe` |
| 安装包 | `DouyinLiveSing-<Edition>-Setup-<version>.exe` | `DouyinLiveSing-Kugou-Setup-1.0.3.exe` |
| 运行库安装包 | `DouyinLiveSing-<Edition>-Runtime-Setup.exe`（不带版本，复用） | `DouyinLiveSing-Kugou-Runtime-Setup.exe` |
| Release 标签 | `v<version>` | `v1.0.3` |
| 桌面快捷方式 | 抖音直播伴侣-个性化歌唱（<平台>版） | 抖音直播伴侣-个性化歌唱（酷狗版） |

GitHub 仓库名使用英文 slug（平台不支持中文仓库名），中文主名体现在 README、Release 标题与安装包显示名中。

## 常见问题

- **提示未连接酷狗**：确认酷狗正在播放，且主窗口未最小化到托盘；程序按进程名/窗口标题/媒体会话匹配，不依赖安装路径。
- **没有歌词**：优先读取酷狗在线歌词，失败时使用 lrclib；仍无结果可在控制台"手动导入 LRC"。
- **界面空白/无法启动**：安装版请先安装运行库包（内置 WebView2）；源码运行请确认系统已安装 WebView2 Runtime。
- **透明背景**：浮窗透明模式是否被直播伴侣识别，取决于其"窗口捕获"是否支持透明通道；不支持时请切回绿幕模式。
- **直播伴侣只能看到一个窗口**：确认安装的是 v1.0.0 及以上版本，浮窗进程名已独立为 `-Overlay.exe`。

## 许可证

[MIT](LICENSE)
