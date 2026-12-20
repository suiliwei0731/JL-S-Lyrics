# 动效页（`src/frontend/motion/<特效>/`）

每套动效是一个**自包含目录**：pywebview 以页面所在目录为根起本地 HTTP 服务，
页面里 `../` 一类的越界相对路径会 404，所以每个目录（含自己的三方库）必须完整独立。

目录内有两类渲染：`cloud-song` 走「引擎 + 主题」（`engine.js` + `theme.js`，见下表）；
`splendid-chapter` 是摆位台导出的「图层 + 粒子 + 歌词」多图层场景，自带 `layer-motion.js` /
`particle-layer.js` / `lyric-layer.js` + `layout.js` + `scene.js`，**不复用 `engine.js`**，两者互不影响。

## 文件分工：引擎与主题分离

同一套渲染逻辑被多款动效复用，只有「主题」不同，因此拆成两层（下面的分工与流程只适用于这类动效）：

| 文件 | 职责 | 做相似款时 |
| --- | --- | --- |
| `engine.js` | 渲染逻辑：缎带曲面、流光、边缘光、浮尘、歌词排版与逐字浮现。只认 `THEME` | **不动** |
| `theme.js` | 主题：色板、缎带轨迹、贴图烘焙、装饰层、歌词样式。导出 `window.CB_THEME` | 重写 |
| `bridge.js` | pywebview 桥接：轮询 `get_state()` → `split()` → `setLine()` / `applyFont()` | 照抄 |
| `index.html` | 透明底页面，只含 `<div id="stage"><canvas></canvas></div>` 与三个脚本 | 改 `<title>` |
| `style.css` | 满屏透明画布，不参与绘制 | 照抄 |

引擎入口：`window.CB.brocade(THEME)` → `{ setLine(line, posMs), split(lines), applyFont(family), stop(), paint(t) }`，
并自带 `requestAnimationFrame` 主循环（标签页不可见或 `prefers-reduced-motion` 时自动停）。
`bridge.js` 里把返回的实例挂到 `window.__fx`，供调试与离屏截图取用。

`split(lines)` 把超过每行字数的长句按「词 / 字」边界拆成**后续的句子**（规则同基础浮窗 `js/overlay.js` 的 `expandLines`），
拆出的段各带自己的起止时间、各自走动效入场，而不是在一句里折行；`bridge.js` 在取当前句之前调用它。
引擎另有 `CB.splitLines(lines, per)` 这个纯函数版本，供不经过 `brocade()` 的场景复用。

引擎绘制顺序固定：`T.behind → 缎带(衬带在下、主带在上) → 浮尘 → 辉光 → T.front → 歌词 → 左右各 2.4% 渐隐蒙版`。
装饰层落在这一步的哪一侧，决定它在缎带之下还是之上。

## THEME 契约

| 字段 | 含义 |
| --- | --- |
| `size` | `[W, H]` 逻辑画布尺寸，须与 `config.py` 里登记的窗口尺寸一致 |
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
| `lyric` | 歌词：`font/y/tilt/skew/big/small/gap/per/in`、`gold/goldGlow`、`first{halo,halo2,beamWide,beamCore,body,core,rim}`。`per` 是**每行固定字数**（含空格，也把行首那个大字算在内），超出的长句由 `split()` 拆成**后续的句子**（不折行）；单行字数与字号是这套动效的版式，不随歌词长短变化 |
| `behind(t,g,art,api)` / `front(t,g,art,api)` | 装饰层回调，`api = {W, H, ribbons, trajY(u, i)}` |

**随机数约定**：主题在 `cloth()` / `build()` 里用 `CB.brush.rnd`（固定种子）烘贴图，
引擎的浮尘与流光颗粒随后才撒。这套顺序决定随机数怎么分，**装饰层回调（每帧调用）里不可再调 `rnd`**，
需要随机量的贴图或数组一律在 `build()` 里烘好。

## 新增一套相似款动效

1. 复制整个目录：`cloud-song` → `<新特效 id>`。
2. 重写 `theme.js`：色板、`ribbons` 轨迹、`cloth()`/`build()` 贴图、`behind`/`front` 装饰层、`lyric` 样式。
   `engine.js` / `bridge.js` / `style.css` 不动，`index.html` 只改 `<title>`。
3. 三处登记（缺一不可）：
   - `src/core/config.py` 的 `MOTION_EFFECTS` 加一项（`page` + 固定窗口 `size`，与 `THEME.size` 一致）；
   - `src/frontend/js/console.js` 的 `MOTION_EFFECTS` 数组加 id；
   - `src/frontend/console.html` 加一张 `.fx-card`（截图放 `src/frontend/img/effects/<id>.png`）。
4. 出卡片截图：离屏渲染落地页面（透明底，`.fx-card` 会给黑底），见下。
5. 验证：`python src\app.py` → 控制台切到动效模式选中新卡片 → 开浮窗看实际效果。

## 验证

- **离屏截图**（核对单帧画面、抓页面报错）：headless Chrome + `puppeteer-core`，
  脚本见 `motion-lab/card-shot.js`（沙盒目录 `motion-lab/` 不入库）。停掉主循环 → `split()`（需要时）→ `setLine` → `paint(t)` → 截 `#stage`。
- **真透明窗口**（核对实际透明与尺寸）：`motion-lab/refs/打开透明窗口.py`。
  pywebview / WebView2 会把 `file://` 的 `?` 转义成 `%3F`，参数只能写在 `#` 后。
- 结论按 `lyric-tool-engineering` 规范标注（代码已确认 / 实际运行已验证 / 尚待验证）。
