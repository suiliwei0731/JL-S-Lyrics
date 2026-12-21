/* L5 · 落雨歌词：单句散字逐字清晰化 + 每字如雨滴砸落水面的跳动与涟漪
   按演唱顺序点亮二维字组：每个字从上方加速落下，砸到水面时字号最大并从字底激起一圈涟漪
   （椭圆压扁、大小随机、由亮到无），再向上弹一下落定；落定后静止，不再持续浮动。
   即将唱到的字是模糊暗影，最近唱到的两个字保留辉光，更早的字保持可读，
   视线自然落在当前字上；换句时旧句就地模糊淡出，与下一句的逐字浮现重叠，不留空档。
   本图层自包含：只依赖 util.js 的贴图与数学工具，不触碰其它动效的 PixiJS 实例。 */
(function () {
  const LM = window.LM;

  const GHOST_ALPHA = 0.38;
  const GHOST_LEAD = 0.12;   // 暗影只在落点附近短暂预现
  const PEAK_MS = 130;       // 唱到后达到最大字号，再平滑收回
  const SETTLE_MS = 200;
  const EXIT = 0.30;         // 旧句退场时长（秒）
  const SOFT_Q = 0.34;       // 模糊层（暗影 / 辉光）渲染倍率：它本来就是糊的，不需要高分辨率
  // 单字字号：先按「下大上小」定行基准（落在下半区的大、上半区的小），
  // 再在行内叠一层 ±15% 的随机，让同排字也有大小起伏，仍是这套散字版式的观感。
  const SIZE_LOW = 1.42;     // 下半区（y>0）行的字号系数
  const SIZE_UP = 1.10;      // 上半区（y<0）行的字号系数
  const SIZE_RAND_LO = 0.88; // 行内随机下限（±12%）
  const SIZE_RAND_SPAN = 0.24;
  // 坐标是字格中心：先铺开，再回填另一层的空位。两种路径避免每句同一走向。
  const PATHS = [
    [[0, 0], [1, 0.65], [1.65, -0.45], [2, 0.75], [3.1, 0.6], [2.95, -0.6]],
    [[0, -0.4], [1.1, -0.65], [1.3, 0.55], [2.45, 0.65], [2.3, -0.6], [-0.15, 0.8]],
  ];
  const FILL = LM.INK_CSS;
  const FONT_WEIGHT = 'normal';  // 保留所选字体的原始笔画，不对粗体字形再请求加粗
  const SOFT_COLOR = 'rgba(206,220,246,0.95)';

  /* 落雨涟漪：每个字出现时叠 1～3 圈水波，像一滴雨落入水面。
     每滴的直径、时长、亮度、圈数都由字位确定性随机派生，大小不一，
     不像声波那样整齐等强；椭圆压扁模拟水面透视。 */
  const RIPPLE = {
    color: LM.INK,        // 与歌词同色（暖米白），半透明叠加，只做水波不抢字
    alpha: 0.40,          // 峰值透明度上限（add 混合，宁可克制）
    life: [560, 1020],    // 单圈扩散时长范围（毫秒），每滴随机
    to: [2.2, 2.5],       // 终止直径范围（直接乘字号：大字大涟漪、小字小涟漪，随机只做轻微浮动）
    from: 0.30,           // 起始直径（相对字号）
    squash: 0.38,         // 椭圆压扁：高度/宽度，越小越扁——接近俯视水面的透视
    decay: 2.1,           // 透明度衰减指数：>1 表示前段快速掉亮、后段拖尾，像涟漪而非等强声波
    maxRings: 3,          // 最多圈数，实际每滴随机取 1～3
    gap: 130,             // 相邻两圈的时间错开（毫秒）
    lag: 0.22,            // 相邻两圈的直径错开（相对字号）
  };

  /* 落雨跳动：字从上方加速落下，砸到水面（DROP_LAND）时字号最大、涟漪开始扩散，
     随后小幅回弹落定。出现是一次性的落下+回弹，落定后不再持续浮动。 */
  const DROP_MS = 420;    // 从上方落下到弹跳落定的总时长（毫秒）
  const DROP_LAND = 190;  // 砸到水面的时刻（毫秒）：字号峰值、涟漪起点、字位最低点
  const HOP = 0.18;       // 落地后向上弹起的高度（相对字号），要看得见的"跳"一下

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
      // 涟漪环贴图全字共享一张，只 tint 上色；在 constructor 建时 PIXI 已就绪。
      this.rippleTex = LM.ringTexture(256);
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

      // 落雨涟漪：每滴的圈数 / 直径 / 时长 / 亮度由字位确定性随机派生，大小强弱不一，
      // 像一滴滴大小不同的雨，而不是每字发一个同样大的声波。
      // 涟漪精灵独立挂在 root（不随 box 的字号脉冲缩放），且在 box 之前加入，让字盖在涟漪之上。
      const seed = t * 131 + ch.codePointAt(0) * 17 + Math.round(x);
      const rng = (k) => seeded(seed + k * 7919);
      const ringCount = 1 + Math.floor(rng(1) * RIPPLE.maxRings);   // 1～3 圈
      const dropTo = RIPPLE.to[0] + (RIPPLE.to[1] - RIPPLE.to[0]) * rng(2);
      const dropLife = RIPPLE.life[0] + (RIPPLE.life[1] - RIPPLE.life[0]) * rng(3);
      const dropAlpha = RIPPLE.alpha * (0.65 + 0.35 * rng(4));
      const ripples = [];
      for (let i = 0; i < ringCount; i++) {
        const r = new PIXI.Sprite(this.rippleTex);
        r.anchor.set(0.5);
        r.tint = RIPPLE.color;
        r.blendMode = 'add';
        r.alpha = 0;
        r.position.set(x, y);
        this.root.addChild(r);
        ripples.push(r);
      }
      this.root.addChild(box);
      // 贴图单独留引用：销毁时先销毁容器（连带精灵），再按引用销毁贴图，
      // 避免对着已被容器销毁的精灵二次 destroy。
      return {
        box, glow, ghost, body, ripples, softTex: soft.tex, bodyTex: crisp.tex,
        t, x, y, size, side: seeded(t + ch.codePointAt(0)) < 0.5 ? -1 : 1,
        lead: Math.min(GHOST_LEAD * 1000, Math.max(0, t - this.line.start_ms)),
        drop: { to: dropTo, life: dropLife, alpha: dropAlpha, squash: RIPPLE.squash * (0.9 + 0.2 * rng(6)) },
        state: 'pending', k: 0,
      };
    }

    /* 基准字号由引擎的 params.fontSize 固定；每个字先看它落在 PATHS 的上半区还是下半区
       （y<0 上排 / y>0 下排），按「下大上小」取行系数，再叠一层行内随机（±15%），
       让整句有明显的大小层次、同排又不至于齐刷刷一样大；
       只有整句宽度超过 lyricMaxW 的长句（单句上限见 config.js 的 layout.lyricPer）
       才整体乘 k 等比缩小，保证不越出歌词区、也不压到右侧高音谱号。 */
    layout(text, base) {
      const C = LM.CONFIG;
      const seed = (Number(this.line.start_ms) || 0) * 31;
      const variant = Math.floor(seeded(seed) * PATHS.length);
      const items = [];
      let i = 0;
      for (const ch of text) {
        const index = i;
        i += ch.length;  // 时间表索引以 UTF-16 为单位，不拆开补充平面字形
        if (!ch.trim()) continue;
        const n = items.length;
        // 先由字格在字组里的行位置决定上下（与下面摆位用的是同一条 PATHS 路径）
        const group = Math.floor(n / 6);
        const py = PATHS[(variant + group) % PATHS.length][n % 6][1];
        const rowK = py < 0 ? SIZE_UP : SIZE_LOW;
        const rnd = SIZE_RAND_LO + SIZE_RAND_SPAN * seeded(seed + i * 977 + 11);
        const size = base * rowK * rnd;
        const w = LM.measureText(ch, this.family, size, FONT_WEIGHT);
        items.push({ i: index, ch, size, w });
      }
      if (!items.length) return items;
      const pitch = items.reduce((p, it) => Math.max(p, it.w, it.size), base) * 1.12;
      let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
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
      for (const r of c.ripples) r.destroy();   // 涟漪精灵各自销毁；共享的 ringTex 不在此销毁
      c.box.destroy({ children: true, texture: false, textureSource: false });
      c.softTex.destroy(true);   // 暗影与辉光共用这一张模糊贴图，只销毁一次
      c.bodyTex.destroy(true);
    }

    update(dt) {
      const now = this.engine.now();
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
          for (const r of c.ripples) r.alpha *= 1 - e;   // 旧句涟漪随退场淡出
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
        // 落雨跳动：字号在落水瞬间最大，随后收回；显形仍由 rise 驱动，更亮更清晰。
        const grow = LM.clamp(age / DROP_LAND, 0, 1);
        c.box.scale.set(this.reducedMotion.matches ? 1
          : 0.76 + 0.36 * LM.easeOut(grow) - 0.12 * settle);
        // 从上方加速落下 → 砸到水面 → 向上弹一下（跳水的小动作）→ 落定静止。
        let jumpX = 0, jumpY = 0;
        if (!this.reducedMotion.matches && age < DROP_MS) {
          if (age < DROP_LAND) {
            const f = LM.clamp(age / DROP_LAND, 0, 1);
            const e = f * f;                          // 加速下落，带重力感
            jumpY = -c.size * 0.66 * (1 - e);         // 从上方约 0.66 字高落下
            jumpX = c.side * c.size * 0.10 * (1 - e); // 落点侧偏随之收拢
          } else {
            // 落地后向上弹一个可见的小跳，快速回落；sin 半波让起落圆滑、首尾都在水面。
            const f = LM.clamp((age - DROP_LAND) / (DROP_MS - DROP_LAND), 0, 1);
            jumpY = -c.size * HOP * Math.sin(Math.PI * f);
          }
        }
        c.box.position.set(c.x + jumpX, c.y + jumpY);

        // 落雨涟漪：字砸到水面（age = DROP_LAND）的那一刻才开始扩散，与落位同步。
        // 每滴用自己的直径/时长/亮度，圈与圈错开时间与半径；透明度按 pow(1-p) 快速衰减
        // （前段掉亮、后段拖尾）；椭圆压扁模拟俯视水面的透视。中心固定在落点，不随回弹晃动。
        if (this.reducedMotion.matches) {
          for (const r of c.ripples) r.alpha = 0;
        } else {
          const d = c.drop;
          for (let k = 0; k < c.ripples.length; k++) {
            const r = c.ripples[k];
            const ringFade = 1 - k * 0.28;                          // 越外的圈越淡
            const p = (age - DROP_LAND - k * RIPPLE.gap) / d.life;   // 落水后才开始，0..1 进度
            if (p < 0 || p > 1) { r.alpha = 0; continue; }
            const grow = LM.easeOut(p);                             // 先快后慢地扩散
            const diameter = c.size * (RIPPLE.from + (d.to - RIPPLE.from) * grow + k * RIPPLE.lag);
            r.width = diameter;
            r.height = diameter * d.squash;                         // 椭圆：俯视水面透视，更扁
            r.position.set(c.x, c.y + c.size * 0.42);               // 涟漪落在字的底部（水面落点）
            r.alpha = d.alpha * ringFade * Math.pow(1 - p, RIPPLE.decay) * this.engine.params.glow;
          }
        }
      }
    }
  };
})();
