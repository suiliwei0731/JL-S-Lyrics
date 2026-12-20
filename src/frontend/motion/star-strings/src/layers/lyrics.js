/* L5 · 歌词排版：单句散字逐字清晰化
   按演唱顺序点亮二维字组，落点可以回到先前留出的空位。
   即将唱到的字是模糊暗影，最近唱到的两个字保留辉光，更早的字保持可读，
   视线自然落在当前字上；换句时旧句就地模糊淡出，与下一句的逐字浮现重叠，不留空档。
   要求：歌词切换只更新本图层，不触碰曲线 / 音符 / 粒子 / PixiJS 实例。 */
(function () {
  const LM = window.LM;

  const GHOST_ALPHA = 0.38;
  const GHOST_LEAD = 0.12;   // 暗影只在落点附近短暂预现
  const PEAK_MS = 130;       // 唱到后达到最大字号，再平滑收回
  const SETTLE_MS = 200;
  const EXIT = 0.30;         // 旧句退场时长（秒）
  const SOFT_Q = 0.34;       // 模糊层（暗影 / 辉光）渲染倍率：它本来就是糊的，不需要高分辨率
  const SIZE_LO = 0.84;      // 单字字号随机范围：字与字之间大小不一，是这套散字版式的观感
  const SIZE_SPAN = 0.44;
  // 坐标是字格中心：先铺开，再回填另一层的空位。两种路径避免每句同一走向。
  const PATHS = [
    [[0, 0], [1, 0.65], [1.65, -0.45], [2, 0.75], [3.1, 0.6], [2.95, -0.6]],
    [[0, -0.4], [1.1, -0.65], [1.3, 0.55], [2.45, 0.65], [2.3, -0.6], [-0.15, 0.8]],
  ];
  const FILL = '#fff3d8';
  const FONT_WEIGHT = 'normal';  // 保留所选字体的原始笔画，不对粗体字形再请求加粗
  const SOFT_COLOR = 'rgba(206,220,246,0.95)';

  /* 每字的演唱时间（绝对毫秒）：words 能拼回整行时用逐字时间戳，
     否则（纯 LRC）按整行时长均分，缺时长时每字退让 160ms。 */
  function charTimes(line, text) {
    const s = Number(line.start_ms) || 0;
    let ws = (Array.isArray(line.words) ? line.words : [])
      .filter((w) => w && typeof w.text === 'string' && w.text);
    if (ws.length) {
      ws = ws.slice();
      // 整行首尾的空白只落在首尾 word 上，先对齐再去空白，保证能拼回整行
      while (ws.length && !ws[0].text.trim()) ws.shift();
      while (ws.length && !ws[ws.length - 1].text.trim()) ws.pop();
      if (ws.length) {
        ws[0] = Object.assign({}, ws[0], { text: ws[0].text.replace(/^\s+/, '') });
        ws[ws.length - 1] = Object.assign({}, ws[ws.length - 1], {
          text: ws[ws.length - 1].text.replace(/\s+$/, ''),
        });
      }
      if (ws.map((w) => w.text).join('') === text) {
        const out = [];
        for (const w of ws) {
          const t = w.text;
          const w0 = Number(w.start_ms) || 0;
          const span = Math.max(0, (Number(w.end_ms) || w0) - w0);
          for (let j = 0; j < t.length; j++) out.push(w0 + (span * j) / t.length);
        }
        return out;
      }
    }
    const e = Number(line.end_ms) || 0;
    const span = e > s ? e - s : text.length * 160;
    return Array.from({ length: text.length }, (_, i) => s + (span * i) / text.length);
  }

  /* 由「行起始时间 + 字序号 + 用途」派生的确定性随机数（0–1）：
     一句之内每个字的位置与大小是固定的，换字体 / 重建时不会重新洗牌。 */
  function seeded(n) {
    let h = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
    h ^= h >>> 13;
    h = Math.imul(h, 0xc2b2ae35);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  }

  LM.LyricsLayer = class LyricsLayer {
    constructor(engine) {
      this.engine = engine;
      this.root = new PIXI.Container();
      this.root.eventMode = 'none';
      this.chars = [];   // 当前句的字 + 正在退场的上一句的字
      this.line = null;  // 最后上屏的句子（换字体时按同一时钟重建）
      this.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    }

    get family() { return this.engine.params.fontCss; }

    /* 一个字＝三个精灵：辉光（唱到的瞬间闪一下）/ 模糊暗影（未唱到）/ 主体（已唱到）。
       暗影与辉光共用同一张低倍率模糊贴图，只靠 tint 区分冷暖。 */
    makeChar(ch, x, y, t, size) {
      const soft = LM.textTexture(ch, this.family, size * SOFT_Q, FONT_WEIGHT,
        SOFT_COLOR, size * 0.14 * SOFT_Q);
      const crisp = LM.textTexture(ch, this.family, size, FONT_WEIGHT, FILL, 0);

      const glow = new PIXI.Sprite(soft.tex);
      const ghost = new PIXI.Sprite(soft.tex);
      const body = new PIXI.Sprite(crisp.tex);
      glow.tint = 0xffe1ab;
      glow.blendMode = 'add';
      for (const s of [glow, ghost, body]) { s.anchor.set(0.5); s.alpha = 0; }
      ghost.width = soft.w / SOFT_Q; ghost.height = soft.h / SOFT_Q;
      glow.width = ghost.width * 1.12; glow.height = ghost.height * 1.12;
      body.width = crisp.w; body.height = crisp.h;

      const box = new PIXI.Container();
      box.position.set(x, y);
      box.addChild(glow, ghost, body);
      this.root.addChild(box);
      // 贴图单独留引用：销毁时先销毁容器（连带精灵），再按引用销毁贴图，
      // 避免对着已被容器销毁的精灵二次 destroy。
      return {
        box, glow, ghost, body, softTex: soft.tex, bodyTex: crisp.tex,
        t, x, y, size, side: seeded(t + ch.codePointAt(0)) < 0.5 ? -1 : 1,
        lead: Math.min(GHOST_LEAD * 1000, Math.max(0, t - this.line.start_ms)),
        state: 'pending', k: 0,
      };
    }

    /* 基准字号由引擎的 params.fontSize 固定，逐字在 SIZE_LO～SIZE_LO+SIZE_SPAN 之间随机
       （字与字大小不一，是这套散字版式的观感）；
       只有整句宽度超过 lyricMaxW 的长句（单句上限见 config.js 的 layout.lyricPer）
       才整体乘 k 等比缩小，保证不越出歌词区、也不压到右侧高音谱号。 */
    layout(text, base) {
      const C = LM.CONFIG;
      const seed = (Number(this.line.start_ms) || 0) * 31;
      const items = [];
      let i = 0;
      for (const ch of text) {
        const index = i;
        i += ch.length;  // 时间表索引以 UTF-16 为单位，不拆开补充平面字形
        if (!ch.trim()) continue;
        const size = base * (SIZE_LO + SIZE_SPAN * seeded(seed + i * 977 + 11));
        const w = LM.measureText(ch, this.family, size, FONT_WEIGHT);
        items.push({ i: index, ch, size, w });
      }
      if (!items.length) return items;
      const pitch = items.reduce((p, it) => Math.max(p, it.w, it.size), base) * 1.12;
      let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
      const variant = Math.floor(seeded(seed) * PATHS.length);
      items.forEach((it, n) => {
        const group = Math.floor(n / 6);
        const [x, y] = PATHS[(variant + group) % PATHS.length][n % 6];
        it.x = (group * 4.4 + x) * pitch;
        it.y = y * pitch;
        left = Math.min(left, it.x - it.w / 2);
        right = Math.max(right, it.x + it.w / 2);
        top = Math.min(top, it.y - it.size / 2);
        bottom = Math.max(bottom, it.y + it.size / 2);
      });
      const k = Math.min(1, C.layout.lyricMaxW * C.design.w / (right - left));
      for (const it of items) {
        it.size *= k;
        it.x = C.layout.centerX * C.design.w + (it.x - (left + right) / 2) * k;
        it.y = C.layout.lyricMainY * C.design.h + (it.y - (top + bottom) / 2) * k;
      }
      return items;
    }

    /* hard=true 时直接丢弃旧句（换字体重建），否则旧句就地模糊淡出 */
    setLine(line, hard) {
      this.line = line && line.text ? line : null;
      if (hard) this.destroyAll();
      else this.exitAll();

      const text = this.line ? String(this.line.text) : '';
      if (!text) return;

      const times = charTimes(this.line, text);
      for (const it of this.layout(text, this.engine.params.fontSize)) {
        const c = this.makeChar(it.ch, it.x, it.y, times[it.i], it.size);
        this.chars.push(c);
      }
    }

    /* 旧句就地模糊淡出：主体消散成模糊暗影再一起退去 */
    exitAll() {
      for (const c of this.chars) {
        if (c.state === 'out') continue;
        c.state = 'out';
        c.k = 0;
        c.outBody = c.body.alpha;
        c.outGlow = c.glow.alpha;
        c.outGhost = c.ghost.alpha;
        c.outY = c.box.y;
      }
    }

    destroyAll() {
      for (const c of this.chars) this.dropChar(c);
      this.chars.length = 0;
    }

    dropChar(c) {
      c.box.destroy({ children: true, texture: false, textureSource: false });
      c.softTex.destroy(true);   // 暗影与辉光共用这一张模糊贴图，只销毁一次
      c.bodyTex.destroy(true);
    }

    update(dt) {
      const now = this.engine.now();
      // 全句共用播放时钟：换句不重启摆动，暂停不漂移。672px 宽浮窗约为 ±1.7 / ±1.1px。
      const seconds = this.reducedMotion.matches ? 0 : now * 0.001;
      // 相位速度在 0.28～1.72 倍间连续变化：短促轻推之后慢下来，不放大位移。
      const phase = seconds + 0.60 * Math.sin(seconds * 1.2);
      this.root.position.set(6 * Math.sin(phase * 1.8), 4 * Math.sin(phase * 2.3));
      let rank = 0;  // 倒序只数本句已经唱到的可见字，与位置、帧率和字间时长无关
      for (let i = this.chars.length - 1; i >= 0; i--) {
        const c = this.chars[i];

        if (c.state === 'out') {
          c.k += dt / EXIT;
          const e = LM.easeInOut(Math.min(1, c.k));
          c.body.alpha = c.outBody * (1 - e);
          c.glow.alpha = c.outGlow * (1 - e);
          c.ghost.alpha = c.outGhost * (1 - e) + 0.2 * c.outBody * Math.sin(Math.PI * Math.min(1, c.k));
          c.box.y = c.outY - (this.reducedMotion.matches ? 0 : e * 8);
          if (c.k >= 1) { this.dropChar(c); this.chars.splice(i, 1); }
          continue;
        }

        const age = now - c.t;
        const rise = LM.clamp((age + c.lead) / (PEAK_MS + c.lead), 0, 1);
        const settle = LM.easeInOut(LM.clamp((age - PEAK_MS) / SETTLE_MS, 0, 1));
        const reveal = LM.easeOut(LM.clamp(age / PEAK_MS, 0, 1));
        const focus = age < 0 ? 0 : ++rank === 1 ? 1 : rank === 2 ? 0.8 : 0;
        c.state = reveal === 1 ? 'shown' : 'pending';
        c.body.alpha = reveal * (focus ? 1 : 0.72);
        c.glow.alpha = 0.70 * focus * reveal * this.engine.params.glow;
        // 近层柔光托住清晰字心，远层光晕在放大时最强，回落后仍保留双字余光。
        c.ghost.alpha = GHOST_ALPHA * LM.easeOut(rise) * (1 - reveal)
          + focus * reveal * (0.38 - 0.23 * settle) * this.engine.params.glow;
        const u = this.reducedMotion.matches ? 1 : LM.easeInOut(rise);
        const v = 1 - u;
        c.box.scale.set(this.reducedMotion.matches ? 1 : 0.76 + 0.36 * u - 0.12 * settle);
        // 参考「受」：字心基本原地显形，只保留不足十分之一字高的浅弧。
        c.box.position.set(c.x + c.side * c.size * (0.04 * v * v + 0.10 * v * u),
          c.y + c.size * (0.05 * v * v - 0.10 * v * u));
      }
    }
  };
})();
