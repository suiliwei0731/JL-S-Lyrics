# 动效页（`src/frontend/motion/`）

> **本文件是 SDK / 皮肤接口契约定稿**（字段、时钟规则、THEME 契约、验证工具）。
> **新增或维护皮肤的开发流程、必须/禁止项与验收标准以 [`docs/skin-development.md`](../../../docs/skin-development.md) 为准**，
> 该文件是唯一对外标准，同时面向 AI 协作工具与社区开发者；两者内容不一致时以契约定稿与实际实现为准并先提出修订。

每套动效保留自己的目录、页面与资源。第一阶段架构统一后：

- 全项目唯一的 SDK：`sdk/jl-sdk.js`（各皮肤用 `<script src="../sdk/jl-sdk.js"></script>` 引入）。
- 每套皮肤有自己的 `effect.json`（页面/接口配置唯一来源）、`index.html`、`skin.js`（`window.JL_SKIN` 生命周期接口）与原有引擎资源；卡片展示元数据集中在 `motion/catalog.json`。
- 公共能力（宿主数据、拆句、播放时钟、生命周期、窗口拖动）由 SDK 统一负责；皮肤只负责自身展示与动画。

## 基础原则：渲染技术自主

SDK 统一的是宿主通信、数据结构、歌词拆句、播放时钟和生命周期，**不统一皮肤内部的渲染技术**。

- 皮肤可以使用 HTML/CSS、Canvas、PixiJS、WebGL、SVG 或自定义渲染引擎，也可以组合使用多种技术。
- 不得为了满足 SDK 接口而删除原有特殊视觉逻辑、动画实现、渲染资源或改变原有视觉表现。
- 只要遵守统一数据接口和生命周期约束，皮肤内部的实现方式不受限制。

这是所有皮肤开发的基础原则；本文件后续各节的接口说明都不构成对渲染技术栈的限制。

## 页面加载方式（S0 真浮窗 Spike 已验证）

`app.py` 用 `Path(...).as_uri()` 生成 `file://` URL 交给 `webview.create_window`；pywebview 的
`is_local_url()` 对 `file://` 返回 False，不会为该窗口启动内置 HTTP 服务，因此冷启动与
`overlay_api.py` 运行时换肤（`CoreWebView2.Navigate(file://)`）**都是 `file://` 直载**，
`../sdk/jl-sdk.js` 可正常加载。Spike 实测：冷启动与换肤两条路径下 SDK 脚本 200、
`window.pywebview.api`（`get_state` / `begin_drag`）注入正常、透明背景与窗口尺寸正常。

旧文档里「pywebview 以页面目录为 HTTP 根、`../` 一律 404、目录必须自包含」是旧机制遗留约束：
只有当 `original_url` 是普通本地路径（或 `about:blank` 等值）时 pywebview 才会起 HTTP 服务，
那种情况下皮肤目录为根确实会让 `../sdk` 404（Spike 对照组已复现），但当前项目未使用该路径。

## SDK 与皮肤接口契约（第一阶段定稿）

> **对外以本文件与实际实现为准**：本文件是第一阶段的接口定稿；开发流程与硬约束见
> `docs/skin-development.md`，有歧义时以 `sdk/jl-sdk.js` 与 `core/config.py` 的实际行为为准。

### 目录与配置

```
motion/
├── sdk/jl-sdk.js          # 全项目唯一
├── catalog.json           # 控制台卡片展示元数据集中表（名称/作者/售价/风格/标签/时间/推荐位）
└── <皮肤 id>/
    ├── effect.json        # 页面/接口配置唯一声明来源
    ├── index.html         # 引入 ../sdk/jl-sdk.js 与 skin.js（经典脚本）
    ├── skin.js            # window.JL_SKIN
    └── 原有引擎/主题/图片/字体资源
```

`effect.json` 字段：

| 字段 | 说明 |
| --- | --- |
| `id` | 皮肤 ID，必须与目录名一致 |
| `name` | 展示名，与控制台卡片一致（云歌 / 拾光 / 星弦 / 落雨 / 华章 / 黑金 / 幻脉） |
| `api` | SDK 接口版本，当前只能为 `1` |
| `size` | `[w, h]` 窗口逻辑尺寸 |
| `entry` | 皮肤目录内页面相对路径，不得越界 |
| `lineFeed` | `current` / `pair` / `words` |
| `splitPer` | 正整数，当前皮肤拆句字数 |
| `params` | v1 固定 `{}`，由 SDK 透传到 `ctx.params`；视觉参数继续留在 `theme.js` / `config.js` / `layout.js` |

`name` / `author` / `price` / `style` / `tags` / `uploaded_at` / `recommended` 等展示元数据由两份表承载
（随安装包分发，改表即改线上展示）：

- 每套皮肤的 `effect.json`：**作者的设置**，写 `name` / `author` / `price` / `style` / `tags` / `uploaded_at`（不写 `recommended`），方便后续数据同步；
- `motion/catalog.json`：**工具收集表**，`effects.<皮肤 id>` 下记录同样字段并额外维护 `recommended`（「热门」推荐位）。

当前阶段卡片显示以 `catalog.json` 为准，catalog 没有该皮肤条目时才回退 `effect.json` 的同名字段。

| catalog 字段 | 说明 |
| --- | --- |
| `name` | 可选，控制台卡片与悬浮详情显示的动效名称；不写则沿用 `effect.json` 的 `name` |
| `author` | 可选，来源/作者（当前六套均为 `官方制作`），缺省 `"匿名"`；控制台悬浮详情最多显示前 8 个字，超出用「…」截断 |
| `price` | 可选，`0.00`–`9.99`（只有个位 + 两位小数），缺省 `0.0`；只写价格数字（`0.00` 即免费；写 `"3.50"` 或 `3.5` 都按 `3.50` 显示），超上限钳到 `9.99`，不会变免费 |
| `style` | 可选，`红歌` / `简约` / `朴素` / `复古`；留空或写错都不参与风格筛选 |
| `tags` | 可选，最多 6 项、每项 1–4 字的字符串数组；空项/超 4 字的项不显示，悬浮详情「标签」只显示前 3 个 |
| `uploaded_at` | 可选，`YYYY.MM.DD HH:MM`（如 `2026.12.21 09:51`），供「上传时间最新」排序与悬浮详情「发布时间」（同一样式），后端另派生 `upload_ts` |
| `recommended` | 仅 `catalog.json` 维护（工具侧「热门」推荐位），布尔，缺省 `false`；卡片左上角红底白字「Hot」三角角标；「热门推荐」排序 = 热门在前，同一档位（同为热门或同为非热门）按发布时间最新排序 |

> `hot` 字段已停用（暂无真实热度数据），两份表里都不写。

表里没有条目时回退读 `effect.json` 的同名字段（兼容旧写法）；单个字段写错只回退该字段默认值并记日志，
不丢整条、不影响皮肤加载。前端不直接读取这两份文件，展示字段由 `console_api.get_state().motion_effects` 下发。

当前七套皮肤配置（写入各自 `effect.json`）：

| id | size | lineFeed | splitPer |
| --- | --- | --- | ---: |
| cloud-song | [672, 252] | current | 7 |
| shiguang | [672, 378] | current | 10 |
| star-strings | [672, 378] | pair | 16 |
| falling-rain | [672, 378] | current | 22 |
| splendid-chapter | [672, 378] | current | 7 |
| black-gold-dj | [672, 378] | current | 12 |
| huanmai | [880, 468] | current | 2 |
| christmas | [672, 378] | current | 7 |

`black-gold-dj` 的 `perRow: 6` 是双行排版参数，不是拆句参数。

配置校验与生效：坏 JSON / 字段缺失或类型不合法 / `id` 与目录名不一致 / `api != 1` /
`entry` 越界 / 非法 `lineFeed`、`splitPer`、`size` 一律跳过该皮肤并记录日志，不阻塞启动、
不进入可选列表。`splitPer` / `lineFeed` 变更在下一次成功的 `get_state()` 时生效，SDK 立即按新配置
重拆当前歌词；`size` / `entry` 仅在切换皮肤时生效。

### 宿主数据通道

- `overlay_api.get_state()` 原有顶层字段不变（`title` / `artist` / `lines` / `position_ms` / `ts` /
  `playing` / `lyric_status` 等），新增 `motion`，**只放当前皮肤配置**（上表字段），不复制运行数据；
  `layout_zone=basic` 时仍返回当前所选皮肤配置。
- 缓存键 `(id, mtime)`（展示元数据表 `catalog.json` 按 `(路径, mtime)` 另行缓存）；`config.py` 与控制台都从扫描结果读取，不再各自硬编码。
- `console_api.get_state()` 提供 `motion_effects: [{id, name, author, price, style, tags, uploaded_at, upload_ts, recommended}, ...]`，
  控制台卡片、付费/顺序/风格筛选与悬浮详情均按这份清单生成；截图仍为 `src/frontend/img/effects/<id>.png`。
- 前端不得自行读 `effect.json` / `catalog.json`，不得用 `fetch` / XHR 读宿主文件。

### `window.JL`

```
window.JL.api = 1
window.JL.version
window.JL.splitLines(lines, per)
```

`splitLines` 是纯函数，按现有六份实现原样迁移，保留 `wordList` 校验、空格边界 `sliceByChars`、
`sliceByWords`、`retime`、最后一段收口及原有数据兼容行为；只能用 `effect.json.splitPer` 作参数，
不得写死字数。拆句结果缓存以「歌词完整内容 + `splitPer` + `lineFeed`」变化失效；
`splitPer` 缺失 / 0 / 负数 / 非数字时不拆句、保留原始歌词并 `console.warn`（含皮肤 ID 与原因）。

### 统一播放时钟

SDK 是唯一播放时间基准，皮肤引擎内不再保留第二套时钟。规则：

- 以宿主 `playing` 判定暂停，不用「位置没变」推断；`ts` 为采样时刻。
- `lag = now - ts < 2s` 才允许采样外推；`lag >= 2s` 冻结在最后有效位置，不得用本地 rAF 绕过。
- 两次轮询之间的本地 rAF 外推封顶 1 秒。
- 正向 Seek 立即跟随；反向回退 <600ms 视为抖动忽略，≥600ms 视为 Seek 立即跟随。
- offset 只应用一次；`title|artist` 变化（切歌）清除旧外推状态并重建基准。
- 皮肤在自己的 rAF 中读取 `ctx.clock.position()`；`cloud-song/engine.js` 的 tick 内推进、
  `LM.Engine.now()` 的 `posBase + now - posAt`、`LyricLayer` 的 anchor 外推都要改为读该接口。
  **`position()` 的结果已包含一次 `offset_ms`**，皮肤与引擎不得再加偏移，也不得再维护第二套时钟。

### `ctx` 与 `frame`

SDK 在 `DOMContentLoaded` 后确认 `window.JL_SKIN` 再 `mount(ctx)`（`jl-sdk.js` 在 `skin.js` 之前加载）。

```
ctx.env      = { id, width, height, splitPer, lineFeed, fontFamily }
ctx.clock.position()   // 当前播放位置（ms）
ctx.status()           // 最近一次成功快照的运行状态只读对象
ctx.params             // motion.params 原样透传

frame = {
  status,              // 宿主 lyric_status 字符串
  track: { title, artist },
  lines,               // SDK 拆句处理后的歌词行
  line,                // 当前句；无歌词为 null
  next,                // current/words 为 null；pair 为下一句
  pos,                 // SDK 时钟位置（ms）
  playing,             // 宿主播放状态
  fontFamily           // 宿主字体配置
}
```

`lineFeed=words` 时皮肤通过 `frame.line.words` 取逐字数据；`lines` / `line.words` 沿用现有歌词数据结构，
不重新设计。

### 生命周期与渲染调度

```
window.JL_SKIN = {
    async mount(ctx) {},   // 可返回 Promise，SDK await 后才 render
    render(frame) {},      // 每次成功 get_state 后调用一次（约 10Hz）
    dispose() {}           // pagehide 时调用一次
};
```

- 轮询约 10Hz 且带重入保护；SDK 不按 rAF 调用 `render`，帧间平滑由皮肤自己的 rAF 读时钟完成。
- 只初始化一次；异步 `mount` 未完成时收到 `dispose`、或 `dispose` 之后，均不得再 `render`。
- `dispose()` 必须停 rAF / WAAPI / 定时器 / Observer、移除监听、释放渲染资源并清理 DOM；
  `scene.js` 由「加载即执行」改为 `mount` 内构建，保留 `window.__fx` / `window.__lm` 调试句柄。
- **清理只在销毁路径生效**：`dispose()` 不得改变正常播放期间的动画调度与渲染结果；
  为满足 `dispose` 而新增的 stop/destroy 钩子不得顺带重构引擎主循环、改变渲染顺序或动画触发时机。
- **初始化顺序约束**：`scene.js` 改为 `mount` 内构建时只移动**执行时机**（脚本加载时 → `mount` 内），
  原初始化代码整体搬进入口，不改变场景内部的创建顺序、随机数调用顺序、资源生成顺序和渲染顺序，
  不重排 / 拆分 / 合并其中步骤，调试句柄仍按原时机暴露。
- 本阶段只补「接入 SDK 必需」的生命周期适配，与 SDK 无关的引擎内部优化不做（范围控制见 S0 报告 §5）。
- 窗口拖动由 SDK 统一处理（调用 `pywebview.api.begin_drag()`），皮肤不再各自实现。
- 字体切换保留各皮肤现有写法（`fx.applyFont` / `engine.params.fontCss + refreshLyric` / `fx.setFont`），
  SDK 只提供 `fontFamily`。

脚本限制：经典脚本，禁止 `type="module"` / `import` / `import()` / `fetch` / `XMLHttpRequest`；
皮肤资源用自身目录相对路径，SDK 用 `../sdk/jl-sdk.js`；透明窗口、尺寸、置顶、鼠标穿透、背景模式
仍由宿主控制，皮肤不得覆盖整个窗口的不透明背景。

## 文件分工：引擎与主题分离

同一套渲染逻辑被多款动效复用，只有「主题」不同，因此拆成两层（下面的分工与流程只适用于这类动效）：

| 文件 | 职责 | 做相似款时 |
| --- | --- | --- |
| `engine.js` | 渲染逻辑：缎带曲面、流光、边缘光、浮尘、歌词排版与逐字浮现。只认 `THEME` | **不动** |
| `theme.js` | 主题：色板、缎带轨迹、贴图烘焙、装饰层、歌词样式。导出 `window.CB_THEME` | 重写 |
| `skin.js` | `window.JL_SKIN` 生命周期适配：把 `frame` 交给引擎、在 `dispose` 中停引擎 | 照抄 |
| `index.html` | 透明底页面，引入 `../sdk/jl-sdk.js` 与本皮肤脚本 | 改 `<title>` |
| `style.css` | 满屏透明画布，不参与绘制 | 照抄 |

目录内另有两类渲染：`cloud-song` 走「引擎 + 主题」（`engine.js` + `theme.js`）；
`splendid-chapter` 是摆位台导出的「图层 + 粒子 + 歌词」多图层场景，自带 `layer-motion.js` /
`particle-layer.js` / `lyric-layer.js` + `layout.js` + `scene.js`，**不复用 `engine.js`**，两者互不影响。

引擎入口：`window.CB.brocade(THEME)` → `{ setLine(line, posMs), split(lines), applyFont(family), stop(), paint(t) }`，
并自带 `requestAnimationFrame` 主循环（标签页不可见或 `prefers-reduced-motion` 时自动停）。
`skin.js` 在 `mount` 里把返回的实例挂到 `window.__fx`，供调试与离屏截图取用。

`split(lines)` 把超过每行字数的长句按「词 / 字」边界拆成**后续的句子**（规则同基础浮窗 `js/overlay.js` 的 `expandLines`），
拆出的段各带自己的起止时间、各自走动效入场，而不是在一句里折行。
引擎另有 `CB.splitLines(lines, per)` 这个纯函数版本；还有 `LM.splitLines`（star/shiguang/falling）与
`LyricLayer.splitLines`（splendid/black-gold）。迁移后 `window.JL.splitLines(lines, per)` 是**唯一的生产拆句实现**，
皮肤不得再调用自己的 `split()` / `splitLines()` 重复拆句。

### 旧拆句接口的处理边界（迁移前明确）

旧接口共四处：`CB.splitLines` / `engine.split` / `LM.splitLines` / `LyricLayer.splitLines`。
本阶段对它们的处置逐项定死：

| 问题 | 结论 |
| --- | --- |
| 是否彻底删除 | **否**。本阶段不删除引擎内的旧函数，避免为统一接口做无关重构，也避免破坏改造前基线与离屏调试链路。 |
| 是否保留为兼容接口供皮肤调用 | **否**。生产页面、`skin.js`、生产引擎链路一律不得调用 `split()` / `splitLines()`；`bridge.js` 删除后不再有生产调用点。 |
| 是否仅保留供历史基线和调试工具 | **是**。`motion-lab/tools/*` 等离屏截图与调试脚本可继续调用旧接口生成单帧、复现改造前基线，属沙盒工具的兼容能力，**不进入正式生产链路**、不构成第二套生产拆句逻辑。 |

> 措辞澄清：这里说的「不进入正式生产链路」只限定旧接口的**使用位置**——生产页面、`skin.js`、
> 生产引擎链路不得依赖它们。调试工具可以保留、维护并提交；`motion-lab/` 目录被 `.gitignore`
> 忽略是项目既有约定，不是对调试工具本身能否提交到仓库的限制。

边界要求：

- SDK 之外不得把旧算法复制、重命名或包装成新的生产拆句实现；`render(frame)` 只消费 SDK 处理好的
  `frame.lines` / `frame.line`。
- 改造后视觉对照若仍由工具调用旧 `split()`，必须在报告标注「工具兼容路径，非生产链路」，
  并以同一份宿主快照 + `window.JL.splitLines` 的结果为准。
- 验收：全仓 grep 确认生产皮肤目录内无 `split(` / `splitLines(` 调用（`sdk/jl-sdk.js` 除外）。

引擎绘制顺序固定：`T.behind → 缎带(衬带在下、主带在上) → 浮尘 → 辉光 → T.front → 歌词 → 左右各 2.4% 渐隐蒙版`。
装饰层落在这一步的哪一侧，决定它在缎带之下还是之上。

## THEME 契约

| 字段 | 含义 |
| --- | --- |
| `size` | `[W, H]` 逻辑画布尺寸，须与 `effect.json` 的 `size` 一致 |
| `cloth()` | 烘织锦贴图，返回一张横向可回绕的 canvas |
| `build()` | 烘装饰贴图，返回 `art`（引擎只读 `art.web` 作首字字身纹理） |
| `ribbons` | `[{pts, ph, wid, tex}]`：`pts` 是 `[[u, y/H]]` 控制点，`ph` 相位、`wid` 幅宽倍数、`tex` 织纹取样偏移 |
| `ripple` | `[w1,w2,w3]` 叠在轨迹上的细波三档 |
| `shade` | `{rgb, min, swing}` 逐列暗压 |
| `alpha` | `[主带, 衬带]` 透明度（能透出底下的直播画面） |
| `tint` | 合成 CSS filter，半透明缎带提彩度用 |
| `beams` | `[{u, off, hwm, strength, speed}]` 流光，长度须等于 `ribbons` 数 |
| `beamColors` | `[cEnd, cMid, cCore]`，各是 `(alpha) => 'rgba(...)'` |
| `dust` | `{rgb}` 流光颗粒颜色 |
| `rims` | `[{lum:'blue'\|'gold', rgb, mul, add, width}]` 边缘光分层 |
| `mist` | `{waves, count, spread, colors}` 浮尘 |
| `lyric` | 歌词：`font/y/tilt/skew/big/small/gap/per/in`、`gold/goldGlow`、`first{halo,halo2,beamWide,beamCore,body,core,rim}`。`per` 是**每行固定字数**（含空格，也把行首那个大字算在内），超出的长句由 SDK 按 `splitPer` 拆成**后续的句子**（不折行）；单行字数与字号是这套动效的版式，不随歌词长短变化 |
| `behind(t,g,art,api)` / `front(t,g,art,api)` | 装饰层回调，`api = {W, H, ribbons, trajY(u, i)}` |

**随机数约定**：主题在 `cloth()` / `build()` 里用 `CB.brush.rnd`（固定种子）烘贴图，
引擎的浮尘与流光颗粒随后才撒。这套顺序决定随机数怎么分，**装饰层回调（每帧调用）里不可再调 `rnd`**，
需要随机量的贴图或数组一律在 `build()` 里烘好。

## 新增一套相似款动效

1. 复制整个目录：`<现有特效>` → `<新特效 id>`。
2. 重写 `theme.js`：色板、`ribbons` 轨迹、`cloth()`/`build()` 贴图、`behind`/`front` 装饰层、`lyric` 样式。
   `engine.js` / `skin.js` / `style.css` 不动，`index.html` 只改 `<title>`。
3. 写 `effect.json`：按「目录与配置」一节声明 `id` / `name` / `size` / `lineFeed` / `splitPer` 等。
   **这是唯一登记来源**：`config.py` 与控制台都从扫描结果读取，不再需要改 `MOTION_EFFECTS`、
   `console.js` 数组或 `console.html` 卡片。
4. 出卡片截图：离屏渲染落地页面（透明底，`.fx-card` 会给黑底），截图放 `src/frontend/img/effects/<id>.png`，见下。
5. 验证：`python src\app.py` → 控制台切到动效模式选中新卡片 → 开浮窗看实际效果。

## 验证

- **S0 Spike（已通过）**：真实 WebView2 透明浮窗验证冷启动 / 换肤两条路径下
  `../sdk/jl-sdk.js` 200、`pywebview.api` 注入、透明背景与尺寸；对照 HTTP 根场景复现 `../sdk` 404。
  探针在 `motion-lab/spike-load/`（该目录按既有 `.gitignore` 不纳入版本库）。
- **改造前基线图**：`motion-lab/spike-load/s0_baseline.js` 用同一份宿主快照给六套皮肤离屏截图，
  产物在 `motion-lab/out/s0-baseline/<id>.png`；迁移后按同状态重截对照。
- **离屏截图**（核对单帧画面、抓页面报错）：headless Chrome + `puppeteer-core`，
  脚本见 `motion-lab/tools/card-shot.js`（`motion-lab/` 按既有 `.gitignore` 不纳入版本库）。停掉主循环 →
  `split()`（需要时）→ `setLine` → `paint(t)` → 截 `#stage`。
- **真透明窗口**（核对实际透明与尺寸）：`motion-lab/refs/打开透明窗口.py`。
  pywebview / WebView2 会把 `file://` 的 `?` 转义成 `%3F`，参数只能写在 `#` 后。
- 结论按 `lyric-tool-engineering` 规范标注（代码已确认 / 实际运行已验证 / 尚待验证）。
