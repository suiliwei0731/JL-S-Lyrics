# 皮肤开发标准（Skin Development Standard）

适用版本：`v1.1.6` 起，SDK 接口版本 `api: 1`。

本文档是**新增 / 维护动效皮肤的唯一对外标准**，同时面向两类读者：

- **AI 协作工具**：把「硬约束」与「验收门禁」两节当作必须遵守的规则，不要凭已有皮肤的实现推测契约。
- **社区开发者**：按「开发流程」一节逐步操作，「最小骨架」与 `skin.js` 模板可直接复制使用。

第一阶段架构统一（唯一 SDK、`effect.json` 唯一页面配置来源 + `catalog.json` 集中展示元数据、
宿主数据通道统一、控制台动态清单、统一生命周期 / 时钟 / 拆句）已经完成。**后续任何新皮肤都必须
接入这套架构，不得另起一套 bridge、时钟或拆句实现。**

## 0. 权威来源与优先级

| 内容 | 权威来源（路径） | 是否纳入版本库 |
| --- | --- | --- |
| 开发流程、必须/禁止项、验收标准 | **本文档** `docs/skin-development.md` | 是 |
| `ctx` / `frame` 字段、时钟规则、THEME 契约、验证工具 | `src/frontend/motion/README.md` | 是 |
| 接口的实际行为（有歧义时以此为准） | `src/frontend/motion/sdk/jl-sdk.js` | 是 |
| 配置校验的实际行为 | `src/core/config.py` 的 `_validate_effect()` | 是 |
| 静态门禁的实际判定 | `tests/test_motion_migration.py` | 是 |

### 与忽略清单的对照

上表「是否纳入版本库」指**不被 `.gitignore` 忽略、随源码同步到 GitHub**；复核命令为
`git check-ignore -v <路径>` 与 `git ls-files <路径>`。本标准与三个 `tests/test_motion_*.py`
均为第一阶段架构统一时新增，提交后方进入版本库，但都未被忽略。

当前被忽略、不随仓库分发的项目自有文档与资料：`AGENTS.md`、
`.agents/skills/`、`motion-lab/`（含 `motion-lab/spike-load/S0报告.md`）、
`docs/ui-proposal.md`、`docs/regression-checklist.md`。前三类是本机 AI 协作规范、技能与沙盒，
后两类是 `docs/` 下的内部评审稿与本机发版人工回归清单（本地保留，不公开）。

**对外标准不依赖上述任何被忽略文件**；本文档已把其中与皮肤开发相关的约束自包含地写出。
若实现与本标准冲突，以实现为准并先提出修订，不要默默复制旧皮肤的做法。

## 1. 架构总览：SDK 统一什么，皮肤负责什么

```
宿主（Python）                      浮窗页面（file:// 经典脚本）
state.json ← worker 0.3s 写         index.html
config.json ← 控制台写               ├─ ../sdk/jl-sdk.js   （全项目唯一，先加载）
  │                                 └─ skin.js            （window.JL_SKIN，后加载）
  └─ overlay_api.get_state()  ←──── SDK 每 100ms 轮询一次
        ├─ 顶层运行数据：title/artist/lines/position_ms/ts/playing/lyric_status/font_family...
        └─ motion：当前皮肤配置（effect.json 内容）
                    │
        SDK 内部：拆句 splitLines / Clock / frameOf / 生命周期 / 窗口拖动
                    │
                    └─→ window.JL_SKIN.mount(ctx) → render(frame) → dispose()
```

SDK 统一的是**宿主通信、数据结构、歌词拆句、播放时钟、生命周期和窗口拖动**。

**基础原则：渲染技术自主。** SDK 不统一皮肤内部的渲染技术。皮肤可用 HTML/CSS、Canvas、PixiJS、
WebGL、SVG、自定义引擎或其组合；只要遵守统一数据接口与生命周期约束，内部实现不受限制。
现有六套皮肤分别用了 PixiJS、Canvas 缎带引擎、多图层场景等完全不同技术，就是这一原则的结果。

## 2. 最小骨架

```
src/frontend/motion/
├── catalog.json      # 控制台卡片展示元数据集中表（名称/作者/售价/风格/标签/时间/推荐位）
└── <皮肤 id>/
    ├── effect.json   # 必需：页面/接口配置唯一声明来源
    ├── index.html    # 必需：引入 SDK 与 skin.js
    ├── skin.js       # 必需：window.JL_SKIN
    └── <自有资源>    # 引擎、主题、图片、字体、vendor 等，路径以本目录为根
```

`src/frontend/motion/sdk/jl-sdk.js` 是全项目唯一 SDK，**不要复制、不要修改、不要在皮肤目录内放第二份**。

`build/app.spec` 已用 `datas = [(os.path.join(SRC, "frontend"), "frontend")]` 整目录打包，
新增皮肤及其资源会自动进入安装包，无需改动构建脚本。

皮肤目录名按 `sorted()` 排序决定控制台卡片顺序；展示名取 `effect.json.name`，
卡片截图固定为 `src/frontend/img/effects/<id>.png`。

## 3. `effect.json`：页面/接口配置唯一来源

### 3.1 字段表

| 字段 | 类型 | 规则 |
| --- | --- | --- |
| `id` | string | **必须等于皮肤目录名** |
| `name` | string | 非空，控制台卡片显示名 |
| `api` | int | 只能为 `1`（当前 SDK 接口版本） |
| `size` | `[w, h]` | 两个正整数，窗口逻辑尺寸；须与渲染主题的尺寸一致 |
| `entry` | string | 皮肤目录内页面相对路径，指向的文件必须存在 |
| `lineFeed` | string | `current` \| `pair` \| `words` |
| `splitPer` | int | 正整数，SDK 拆句字数 |
| `params` | object | 透传到 `ctx.params`；`api 1` 固定写 `{}` |

名称、作者、价格、风格、标签、发布时间、推荐位等**展示元数据由两份表承载**（见 3.3）：
每套皮肤的 `effect.json` 存作者侧设置，`src/frontend/motion/catalog.json` 是工具收集表并维护「热门」推荐位；
当前阶段卡片显示以集中表为准。

示例：

```json
{
  "id": "my-skin",
  "name": "示例皮肤",
  "api": 1,
  "size": [672, 378],
  "entry": "index.html",
  "lineFeed": "current",
  "splitPer": 12,
  "params": {}
}
```

### 3.2 校验规则（对齐 `core/config.py::_validate_effect`）

任一不满足即**跳过该皮肤**并写 `logger.warning`，不阻塞程序启动、不进入可选列表：

- 顶层必须是 JSON 对象；文件不可读 / 非法 JSON 同样跳过。
- `id != 目录名`、`api != 1`、`name` 非非空字符串、`size` 不是两个正整数、
  `splitPer` 非正整数、`params` 非对象 → 跳过。布尔值不算正整数。
- `entry` 不得为绝对路径、盘符路径、含 `..` 段、含空段；解析后的绝对路径必须仍在皮肤目录内；
  目标文件必须存在。
- `lineFeed` 必须属于 `current` / `pair` / `words`。

### 3.3 展示元数据集中表 `catalog.json`

控制台卡片上显示的名称、作者、售价、风格标签、发布时间与「Hot」推荐角标属于**展示元数据**，由两份表共同承载：

- **每套皮肤的 `effect.json`**：作者侧设置，写 `name` / `author` / `price` / `style` / `tags` / `uploaded_at`
  （除「热门」`recommended` 外的同名字段），方便后续做数据同步；"作者的设置" 不在皮肤里写 `recommended`。
- **`src/frontend/motion/catalog.json`**：工具收集表，`effects.<皮肤 id>` 下记录同样字段并额外维护
  `recommended`（热门推荐位）。该文件位于 `src/frontend/` 内，随安装包整目录打包，改表后重新封装发版即所有用户同步。

当前阶段**卡片显示以 `catalog.json` 为准**（表里有该皮肤条目就整条采用）；catalog 没有该皮肤条目时，
回退读取 `effect.json` 的同名字段。后端对两份表的字段用同一套校验规则，单字段写错只回退该字段并记 warning。

| 字段 | 类型 | 规则 |
| --- | --- | --- |
| `author` | string | 可选，来源/作者，缺省 `"匿名"`；悬浮详情「作者」最多显示前 8 个字，超出用「…」截断 |
| `price` | number | 可选，`0.00`–`9.99`（只有个位 + 两位小数），缺省 `0.0`；**只写数字，`0.00` 即免费，不另写「免费」字段，免费/收费由价格派生**；也接受数字字符串（如 `"3.50"`），超过 `9.99` 钳到 `9.99` 并记 warning，不会误变免费；非法值按 `0.00` 并记 warning |
| `style` | string | 可选，`红歌` \| `简约` \| `朴素` \| `复古`；缺省 `""`，留空或写错都不参与「风格」筛选 |
| `tags` | string[] | 可选，最多 6 项、每项 1–4 字的自由标签；空项或超过 4 字的项不显示，悬浮详情「标签」只显示前 3 个 |
| `uploaded_at` | string | 可选，`YYYY.MM.DD HH:MM`（如 `2026.12.21 09:51`），缺省 `""`；「上传时间最新」排序用，后端派生 `upload_ts`，悬浮详情「发布时间」按同一样式显示；非法值置空并记 warning |
| `recommended` | bool | 仅 `catalog.json` 维护（工具侧「热门」推荐位），缺省 `false`；卡片左上角显示红底白字「Hot」三角角标；「热门推荐」排序 = 热门在前，同一档位（同为热门或同为非热门）按发布时间最新排序 |

> `name` 同样由两份表承载：catalog 里写了 `name` 则覆盖 `effect.json` 的 `name`（卡片与运行配置都用它），不写则沿用 `effect.json` 的 `name`。
> `hot` 字段已停用（暂无真实热度数据），两份表里都不写；`recommended` 与发布时间承担「热门推荐」排序。

```json
{
  "effects": {
    "my-skin": {
      "name": "示例皮肤",
      "author": "官方制作",
      "price": 0.0,
      "style": "简约",
      "tags": ["民族风", "蓝色"],
      "uploaded_at": "2026.12.21 09:51",
      "recommended": false
    }
  }
}
```

- 表里没有该皮肤条目时，回退读取 `effect.json` 的同名字段（兼容旧写法），再缺省取默认值。
- 表里单个字段写错（如 `price: -1`）只回退该字段默认值并记 `logger.warning`，**不丢整条、不影响皮肤本身加载**；
  整个文件坏 JSON 同理，回退 `effect.json` / 默认值，不阻塞启动。
- 表按 `(路径, mtime)` 缓存，修改后下一次成功的 `get_state()` 生效。
- 价格一律为数值，免费由 `price <= 0` 判定，不得写「免费」标签。

### 3.4 生效时机与回退

- 扫描按目录名稳定排序，缓存键为 `(id, mtime)`；修改 `effect.json` 后 mtime 变化才会重读。
- `splitPer` / `lineFeed` 变更在**下一次成功的 `get_state()`** 生效，SDK 立即按新配置重拆当前歌词。
- `size` / `entry` 仅在**切换到该皮肤**（浮窗 Navigate）时生效。
- 选中的 id 无效时，回退到 `star-strings`（若有效）否则有效列表第一项；全部无效时动效模式安全降级。
- 前端**不得自行读取 `effect.json` 或 `catalog.json`**；配置由 `get_state().motion` 下发，
  控制台清单由 `console_api.get_state().motion_effects` 下发。

`splitPer` 缺失 / 0 / 负数 / 非数字时 SDK 不拆句、保留原始歌词并 `console.warn`（含皮肤 ID 与原因），
不允许静默使用一个默认字数。

## 4. `index.html`：加载规则

1. 经典脚本：禁止 `type="module"`、`import`、`import()`、`fetch`、`XMLHttpRequest`。
2. 必须包含 `<script src="../sdk/jl-sdk.js"></script>` 和 `<script src="skin.js"></script>`，
   且 **SDK 在 `skin.js` 之前**；自有脚本可放在这两者之前（现有皮肤都这么做）。
3. 页面是 `file://` 直载：冷启动与运行时换肤都由宿主以 `as_uri()` 生成 `file://` URL 交给 WebView2，
   `../sdk/jl-sdk.js` 可正常加载。资源一律用**本目录相对路径**。
4. 透明窗口、尺寸、置顶、鼠标穿透、背景模式由宿主控制；皮肤**不得覆盖整个窗口的不透明背景**。

```html
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>示例皮肤 · 简流个性化歌词窗口</title>
<link rel="stylesheet" href="style.css">
</head>
<body>
  <div id="stage"></div>

  <script src="engine.js"></script>          <!-- 自有资源，可选 -->
  <script src="../sdk/jl-sdk.js"></script>   <!-- 必需，且先于 skin.js -->
  <script src="skin.js"></script>            <!-- 必需 -->
</body>
</html>
```

## 5. `skin.js`：生命周期契约

```js
window.JL_SKIN = {
    async mount(ctx) {},   // 可返回 Promise，SDK await 后才 render
    render(frame) {},      // 每次成功 get_state 后调用一次（约 10Hz）
    dispose() {}           // pagehide 时调用一次
};
```

- SDK 在 `DOMContentLoaded` 后等待 `pywebview.api` 注入（每 50ms 探测），确认 `window.JL_SKIN` 后
  先取一次数据构造 `ctx` 与时钟基准（**这次不 render**），再 `await mount(ctx)`，完成后立即 `tick()` 出首帧，
  之后每 100ms 轮询且带重入保护。
- `render(frame)` 每次成功 `get_state()` 后调用一次；SDK **不按 rAF 调用 render**。
  帧间平滑由皮肤自己的 rAF 读 `ctx.clock.position()` 完成。
- `dispose()` 在 `pagehide` 触发一次；异步 `mount` 未完成时收到 dispose 会延后到 mount 完成再清理；
  `disposed` 之后不得再 render。
- `dispose()` 必须停 rAF / WAAPI / 定时器 / Observer、移除监听、释放渲染资源并清理 DOM。
  **清理只在销毁路径生效**：不得改变正常播放期间的动画调度与渲染结果；为 dispose 新增的 stop/destroy
  钩子不得顺带重构引擎主循环、改渲染顺序或动画触发时机。
- 初始化顺序约束：把「加载即执行」的场景构建搬进 `mount` 时**只移动执行时机**，
  不改场景内部的创建顺序、随机数调用顺序、资源生成顺序和渲染顺序，不重排 / 拆分 / 合并步骤。
- 建议保留 `window.__fx` / `window.__lm` 等调试句柄，供离屏截图与排查使用。

### 最小可用模板

```js
(function () {
  'use strict';
  let engine = null;
  let lastFont = '';
  let disposed = false;

  window.JL_SKIN = {
    async mount(ctx) {
      if (disposed) return;
      engine = createMyEngine({ host: document.getElementById('stage'), clock: ctx.clock });
      window.__fx = engine;
      await engine.init();               // 无异步初始化时可去掉 await
    },

    render(frame) {
      if (disposed || !engine || !engine.ready) return;
      const fam = String(frame.fontFamily || '');
      if (fam && fam !== lastFont) { lastFont = fam; engine.applyFont(fam); }
      engine.setLyric(frame.line, frame.pos, frame.playing);
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      if (engine && typeof engine.destroy === 'function') engine.destroy();
      engine = null;
    },
  };
})();
```

`pair` 模式用 `frame.next` 取下一句（如 `star-strings`）；`words` 模式从 `frame.line.words` 取逐字数据。
`current` / `words` 模式下 `frame.next` 恒为 `null`。

### `ctx` 与 `frame`

```
ctx.env      = { id, width, height, splitPer, lineFeed, fontFamily }
ctx.clock.position()   // 当前播放位置（ms），已包含一次 offset_ms
ctx.status()           // 最近一次成功快照的只读对象
ctx.params             // motion.params 原样透传

frame = {
  status, track: { title, artist }, lines, line, next,
  pos, playing, fontFamily
}
```

`frame.lines` / `frame.line` 已是 SDK 按 `splitPer` 拆句后的结果；`frame.pos` 来自统一时钟。
完整契约与时钟规则见 `src/frontend/motion/README.md`。

## 6. 硬约束（AI 必须遵守，编号便于引用）

| 编号 | 约束 |
| --- | --- |
| R1 | 不新增 / 复制 / 修改 `sdk/jl-sdk.js`；皮肤只通过 `window.JL` 与 `window.JL_SKIN` 接入 |
| R2 | `effect.json` 是页面/接口配置与登记的唯一来源，展示元数据集中在 `motion/catalog.json`；不改 `core/config.py`、`console.js`、`console.html` 的清单 |
| R3 | 无 `bridge.js`；不在皮肤内实现 `api.get_state` 轮询、`livePos()`、`findIdx()` 或第二套播放时钟 |
| R4 | `frame.pos` / `ctx.clock.position()` 已含 `offset_ms`；皮肤与引擎不得再加偏移，不得再维护时钟 |
| R5 | 不调用 `splitLines()` / `split()` 二次拆句；`window.JL.splitLines` 是唯一生产拆句实现 |
| R6 | 只读 `get_state().motion` 拿配置；不 `fetch` / XHR / `import` / `import()` / `type="module"` |
| R7 | `index.html` 中 SDK 脚本必须先于 `skin.js`；资源用本目录相对路径 |
| R8 | `mount` / `render` / `dispose` 三者齐全；`mount` 可返回 Promise；disposed 后不 render |
| R9 | `dispose()` 只做销毁清理，不改变正常播放期间的动画调度与渲染结果 |
| R10 | 场景初始化搬入 `mount` 只改执行时机，不改内部创建 / 随机数 / 资源生成 / 渲染顺序 |
| R11 | 窗口拖动由 SDK 统一（`pywebview.api.begin_drag()`），皮肤不自己实现 |
| R12 | 不覆盖整个窗口的不透明背景；透明 / 尺寸 / 置顶 / 穿透 / 背景模式由宿主控制 |
| R13 | 渲染技术自主：不为满足接口删除或重写皮肤已有的特殊视觉逻辑与动画实现 |
| R14 | 不为接入 SDK 顺带重构与接入无关的引擎代码、改名或调整其它皮肤参数 |
| R15 | 发现必须突破上述约束才能完成时**先暂停并说明原因**，不自行扩大范围 |
| R16 | 每套皮肤迁移 / 新增后都必须单独回归，不能以「SDK 能加载」作为完成标准 |

R1–R5、R7–R8 已有对应静态门禁：`tests/test_motion_migration.py`、
`tests/test_sdk_contract.py`、`tests/test_motion_config.py`。

## 7. 开发流程

### 路径 A：本仓库内开发（AI 协作，有 `AGENTS.md` 与 `motion-lab/`）

1. **沙盒先行**：新动效的素材、工作台、原型和测试产物只放 `motion-lab/`；
   未获落地许可前不得写入 `src/`、登记控制台卡片、改正式配置或打包。
2. **用户摆静态**：以平台为准，在 `motion-lab/stage.html` 导入 PNG、摆好静态并保存
   `effects/<动效>/layout.json`；AI 只依据这份布局做动效，不代替用户摆静态。
3. **沙盒内测试通过 + 用户明确同意落地**，两项缺一即停，才可接入正式项目。
4. 按路径 B 的第 1–6 步落地；落地后补一轮真浮窗回归。

### 路径 B：社区开发者（克隆仓库，直接从 `src/` 开始）

1. 在 `src/frontend/motion/` 下建目录，id 用小写英文 + 连字符，且全局唯一。
2. 写 `effect.json`（按第 3 节），确认 `id` 与目录名一致、`entry` 指向存在的页面；卡片展示元数据
   统一加到 `src/frontend/motion/catalog.json` 的 `effects.<id>`（不写时取默认值，不影响加载）。
3. 写 `index.html`（按第 4 节）与自有资源；引用 `../sdk/jl-sdk.js`。
4. 写 `skin.js`（按第 5 节模板），实现自己的渲染引擎，`mount` 内建场景、`render` 消费 `frame`、
   `dispose` 清理。
5. 出卡片截图放 `src/frontend/img/effects/<id>.png`（透明底，控制台 `.fx-card` 会给黑底）。
6. 跑第 8 节门禁，再按第 9 节做真浮窗验收。

不需要改：Python 配置注册表、控制台前端、`build/*.spec`、SDK。

## 8. 验收门禁

提交前执行：

```powershell
python -m ruff check src tests
python -m pytest -q
node --check src\frontend\motion\<皮肤 id>\skin.js   # 有 Node.js 时
```

静态门禁会自动检查（见 `tests/test_motion_migration.py`）：唯一 SDK、各皮肤引用顺序、
无 `bridge.js`、生命周期三函数、`effect.json` 字段与配置值、无第二套时钟/轮询、皮肤不调用旧拆句 helper。

> **新增皮肤必须先更新门禁清单，否则 `pytest` 直接失败。**
> `test_all_six_effects_valid()` 里 `assert set(specs) == set(IDS)` 是全量集合断言，
> 新增一个 `effect.json` 就会让扫描结果多出一项。落地时同步改
> `tests/test_motion_migration.py` 的 `IDS` 与 `test_effect_json_matches_declared_split_and_linefeed()`
> 的 `expect` 表（`splitPer` / `lineFeed`）。`tests/test_sdk_contract.py` 与
> `tests/test_motion_config.py` 不按皮肤 id 枚举，无需改动。

人工 / 真浮窗验收（不可用静态检查替代）：

- `python src\app.py` → 控制台「版式与动效」切到动效模式 → 新卡片出现且名称正确 → 选中后开歌词窗口。
- 核对冷启动与运行时换肤两条路径：`../sdk/jl-sdk.js` 正常加载、`pywebview.api` 注入、
  透明背景与 `effect.json.size` 尺寸正确。
- 播放中确认当前句 / 下一句 / 逐字效果符合声明的 `lineFeed`；切歌、暂停、拖动进度、Seek 后时钟正确。
- 确认页面关闭 / 换肤后无残留 rAF、定时器与进程；`dispose()` 未改变正常播放时的画面。
- 视觉对照：同状态截图与基线比对，动画相位差异（文字抗锯齿、流光、粒子、均衡器）属正常。

结论按 `lyric-tool-engineering` 规范标注证据等级：**代码已确认 / 实际运行已验证 / 尚待验证**。

## 9. 常见错误与排查

| 现象 | 先查哪里 |
| --- | --- |
| 卡片不出现 / 名称不对 | `effect.json` 是否被校验跳过（看日志 warning）、`id` 是否等于目录名、`api` 是否为 1；`motion_specs()` 扫描结果 |
| 卡片出现但浮窗空白 | `entry` 指向的文件是否存在、`index.html` 是否引了 SDK 且顺序正确、`skin.js` 是否定义 `window.JL_SKIN` |
| 歌词不更新 / 位置不动 | `skin.js` 是否消费 `frame.line` / `frame.pos`；引擎是否读 `ctx.clock.position()`；不要去改时间戳 |
| 歌词重复拆句 / 断句错乱 | 是否调用了 `splitLines()` / `split()`；`splitPer` 与 `lineFeed` 声明是否正确 |
| 换肤 / 关闭后动画还在跑 | `dispose()` 是否停了 rAF / 定时器 / Observer 并清 DOM |
| 窗口不能拖 / 背景不透明 | 拖动应由 SDK 处理；皮肤不得画满不透明背景、不得自己注册拖动 |
| `splitPer` 改了不生效 | 缓存键含 mtime，确认文件确实被写入；生效在下一次成功 `get_state()` |

先区分「配置 / 数据问题」与「渲染问题」，只改第一次偏离预期的那一处，不要两处一起改着试。

## 10. 版本与兼容

- `effect.json.api` 表示 SDK 接口版本，当前只允许 `1`。SDK 升级到 api 2 时须先更新本标准、
  `src/frontend/motion/README.md` 与校验规则，再逐套皮肤迁移，不得让不同 api 的皮肤混跑。
- `window.JL.api` / `window.JL.version` 供皮肤读取；`window.JL.splitLines(lines, per)` 是纯函数。
- 旧拆句接口（`CB.splitLines` / `engine.split` / `LM.splitLines` / `LyricLayer.splitLines`）
  **不删除、不供生产皮肤调用**，仅供历史基线与调试工具使用，不进入正式生产链路，
  也不构成第二套生产拆句逻辑。

## 11. 给 AI 的约束摘要

在本仓库处理「新增 / 改造动效皮肤」类任务时，把下面这段当作执行前提：

> 先读 `docs/skin-development.md` 与 `src/frontend/motion/README.md`；页面/接口配置以 `effect.json` 为唯一来源、
> 展示元数据以 `motion/catalog.json` 为唯一来源，
> 以 `skin.js` 的 `window.JL_SKIN`（mount / render / dispose）为唯一入口，通过 SDK 拿宿主数据、
> 拆句、时钟与拖动。不复制 SDK、不写 bridge、不二次拆句、不建第二套时钟、不改无关引擎代码，
> 不改场景内部初始化顺序与随机数顺序，不改正常播放期间的动画调度与渲染结果。
> 沙盒未测试通过且用户未明确同意落地前，不写入 `src/`。每套完成后必须单独回归并标注证据等级。
