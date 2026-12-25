# 系统架构

简流歌词工具是歌词美化工具，以多赛道主题歌词皮肤为核心，为唱歌直播提供专属吸睛的歌词浮窗；歌词读取、渲染与捕获是支撑这套皮肤体系的底层管线。

## 1. 进程模型

程序保留三个进程，通过用户数据目录中的 JSON 文件松耦合通信：

```text
python src/app.py（或安装后的控制台 exe）
├─ 控制台进程
│  ├─ pywebview + frontend/console.html
│  ├─ 每 300ms 读取一次聚合状态
│  ├─ 每 1s 检查 worker；快照超过 4s 未更新则重启 worker
│  └─ 按需拉起浮窗进程：--overlay <控制台 PID>
├─ 采集 worker 进程
│  ├─ player/state.py：GSMTC 元数据 + UIA / timeline 进度
│  ├─ 每 0.3s 原子写入 state.json
│  └─ 父进程退出后自动结束
└─ 歌词浮窗进程
   ├─ pywebview + frontend/overlay.html
   ├─ 每 100ms 读取配置与播放状态，带重入保护
   └─ 父进程退出后自动结束
```

UIA/COM 调用只放在 worker 进程，避免系统调用阻塞控制台。看门狗只负责重启 worker，不把采集逻辑搬回主进程。控制台关闭时必须连带结束 worker 和浮窗，不能留下孤儿进程。

## 2. 源码职责

| 路径 | 职责 |
| --- | --- |
| `src/app.py` | 程序入口、控制台/浮窗/worker 模式分派 |
| `src/app_paths.py` | 只读资源路径、用户数据路径、旧数据目录迁移 |
| `src/_version.py` | 应用、项目元数据与安装包的版本号单一来源 |
| `src/core/config.py` | 配置默认值、字段校验、历史迁移、行型派生规则、`effect.json` 页面配置扫描与 `catalog.json` 展示元数据合并校验 |
| `src/core/ipc.py` | JSON 读取与“临时文件 + fsync + os.replace”原子写 |
| `src/core/logging_setup.py` | 控制台、浮窗、worker 日志配置与轮转 |
| `src/players.py` | 酷狗、网易云、QQ 音乐、汽水音乐、酷我、全民K歌的注册表与播放器差异配置（进度 / 歌词线路按这里的字段决定） |
| `src/player/state.py` | 播放状态采样、进度锚点、切歌检测、歌词搜索触发 |
| `src/player/uia_value_progress.py` | 全民K歌 UIA `ValuePattern` 千分数进度、时间文本总时长与停滞判暂停 |
| `src/player/wesing_log_meta.py` | 全民K歌诊断日志（UTF-16LE）只读解析 `StartKSong` 的歌名/歌手，按窗口标题交叉验证 |
| `src/lyrics/wesing_cache.py` | 全民K歌本地 QRC 逐字歌词缓存（跳过 `[offset:0]\n` 明文头后复用 `qrc_decoder`） |
| `src/player/audio_progress.py` | 酷我 / 网易云回环音频与本地缓存频谱匹配进度 |
| `src/player/worker.py` | 独立采集进程、命令处理、状态写盘、父进程守卫 |
| `src/lyrics/` | 歌词线路编排（自定义目录 → 本播放器本地缓存 → `players.py` 登记的在线来源 → lrclib）与 KRC/QRC/LRC 解析。全民K歌没有自己的在线接口，未命中本地 QRC 时在线来源是酷狗 / QQ / 网易云 |
| `src/lyrics/custom_dir.py` | 自定义歌词目录：读取、匹配「歌手 - 歌名」/「歌名」、拖入导入 |
| `src/lyrics/soda_cache.py` | 汽水音乐本地歌词缓存 `entries.db` 的只读解析 |
| `src/qrc_decoder.py` | QQ 音乐本地 QRC 解码：QMC 异或 + 三段 DES + zlib |
| `src/ui/console_api.py` | 配置 setter、状态聚合、worker 看门狗、浮窗进程管理 |
| `src/ui/screen_pick.py` | 屏幕取色（全屏透明取色层 + 十字光标 + GDI GetPixel），供取色器吸管使用 |
| `src/ui/overlay_api.py` | 浮窗状态聚合、鼠标模式、窗口尺寸调整、按 `layout_zone` / 动效切换页面 |
| `src/ui/window.py` | pywebview/Win32 窗口辅助 |
| `src/frontend/` | 页面 HTML、页面专属 CSS/JS、最小共用资源和图标；`motion/<特效>/` 是各动效自成一体的独立页面 |

控制台当前不渲染歌词预览；真实歌词渲染只在浮窗页面。`frontend/css/shared.css` 和 `frontend/js/shared.js` 只保存两页真正共用的内容，页面特有的 `livePos`、主题变量和渲染逻辑不强行合并。

浮窗页面由 `app.py` 用 `as_uri()` 生成 `file://` URL 交给 pywebview 直载，运行时换肤同理用
`CoreWebView2.Navigate(file://)`；pywebview 对 `file://` 不会启动内置 HTTP 服务，因此跨皮肤目录的
`../sdk/jl-sdk.js` 可正常加载（S0 真浮窗 Spike 已验证）。pywebview 只在 `original_url` 是普通本地路径
（或 `about:blank` 等值）时才以窗口 URL 的公共目录为根起本地 HTTP 服务，那种情况下 `../` 越界相对路径会 404；
当前项目未使用该路径，旧「目录必须完全自包含」的约束不再适用。

动效页里公共能力（宿主数据、拆句、播放时钟、生命周期、窗口拖动）由唯一 SDK
`frontend/motion/sdk/jl-sdk.js` 提供，每套皮肤保留自己的 `effect.json`（只写页面/接口配置）、`index.html`、`skin.js` 与原有资源；
展示元数据（名称/作者/价格/风格/标签/时间/热门）只存在 `frontend/motion/catalog.json`，effect.json 不写这些字段（写了会被忽略并记 warning）。
接口契约见 `frontend/motion/README.md`。

皮肤配置不再硬编码：`core/config.py` 动态扫描各皮肤目录的 `effect.json`（稳定排序、`(id, mtime)` 缓存、
校验跳过与默认回退），`FIELD_RULES["motion_effect"]` 的枚举随扫描结果生成；
`overlay_api.get_state()` 用 `motion` 只下发当前皮肤配置（运行数据仍在顶层字段），
`console_api.get_state()` 用 `motion_effects` 下发卡片清单，控制台卡片由前端按接口生成。
各皮肤的旧 `bridge.js` 已删除，取句、时钟、轮询、拖动全部收口到 SDK。

## 3. 文件 IPC

可写数据统一位于：

```text
%LOCALAPPDATA%\TiktokLiveBroadcast-PersonalizedLyricsTool\Standard
```

| 文件 | 写入方 | 读取方 | 用途 |
| --- | --- | --- | --- |
| `config.json` | 控制台 | 控制台、浮窗 | 字体、颜色、布局、背景、鼠标模式等配置 |
| `state.json` | worker | 控制台、浮窗 | 播放快照、歌词行、歌词状态、快照时间 |
| `cmd.json` | 控制台 | worker | 带 `seq` 的命令，例如重新搜索歌词。worker 只认更大的序号，不删除文件 |
| `cache/` | 歌词提供器 | 歌词提供器 | 歌词磁盘缓存 |
| `lyrics/` | 用户 / 控制台 | 歌词提供器 | 自定义歌词目录（`local_lyric_dir` 可指向别处），所有播放器共用 |
| `*.log` | 各进程 | 维护人员 | 运行与异常证据 |

所有 JSON 写盘必须经过 `core.ipc.atomic_write_json`，读取失败时调用方沿用最后一次有效快照，避免配置或歌词闪烁。新增配置字段必须同时更新 `DEFAULTS`、`FIELD_RULES`、读取端和保存端。

`state.json` 的关键字段包括：

- `title`、`artist`、`player`、`connected`、`playing`；
- `position_ms`、`duration_ms`、`ts`；
- `lyric_status`、`lyric_error`、`lines`；
- 每行歌词包含 `start_ms`、`end_ms`、`text`，逐字歌词还包含 `words`。

`position_ms` 是采集快照位置，不是前端实时时钟。基础页 `overlay.js` 的 `livePos` 只在播放中且快照滞后小于 2 秒时按 `ts` 外推，`offset_ms` 只应用一次；动效页由唯一 SDK 的 `Clock` 承担同一职责，`ctx.clock.position()` 的结果已包含一次 `offset_ms`，皮肤不得再加偏移或自建第二套时钟。两者都遵守「反向回退 <600ms 视为抖动忽略，≥600ms 立即跟随」。动效页另有「两次轮询之间本地外推封顶 1s」；基础页没有这条 1 秒封顶，这是有意保留的播放手感，不要为对齐去改基础页。

## 4. 歌词与渲染链路

```text
播放器状态
  → player/state.py 检测歌曲与进度
  → lyrics/provider.py 自定义歌词目录 → 本播放器本地缓存 → players.py 登记的在线来源 → lrclib
    全民K歌没有自己的在线接口：本地 QRC 未命中时，在线来源是酷狗 / QQ / 网易云（原唱时间轴，可能和伴奏对不齐；对不齐走自定义目录，架构层不另行拦截）
  → 解析为统一 lines / words 并写入 state.json
  ├─ 基础页：overlay.js 的 livePos + findIdx 定位当前行
  │           → 行样式、滚动、尺寸测量、逐字扫光（基础模式可选）或逐字模糊
  └─ 动效页：SDK 的 Clock + splitLines + findIdx 组装 frame
              → skin.js 的 render(frame) → 皮肤自绘（渲染技术自主）
```

歌词时间戳只能由解析层生成；单句字数（超长句在显示层拆成多句）、对齐、扇形和信笺只改变显示层，不改 `start_ms`、`end_ms` 或 `words`。浮窗高度通过隐藏测量盒按真实字体和宽度测量，不能按字符数估算。

## 5. 资源与版本

- 源码运行：`app_paths.py` 从 `src/` 定位 `frontend/`。
- 版本号唯一来源是 `src/_version.py`；程序显示与 `pyproject.toml` 动态元数据都读取它。
- 安装包与自动更新由维护者在本地发版工具中构建上传，构建 / 发布脚本不随仓库分发。
- 打包时会把 `src/frontend/` 整目录收集进程序资源目录，新增皮肤与资源无需改构建脚本。
