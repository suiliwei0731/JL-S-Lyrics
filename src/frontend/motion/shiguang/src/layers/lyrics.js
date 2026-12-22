/* L3 · 歌词：一句内容拆成上下两行（上行先排满 5 字，剩余放下行，最多 5 字）。
   上行：两侧字号大、中间小，两侧略微抬高，带一点手写的轻微歪斜；
   下行：字号统一，整体向右错开（与上行形成错落）。
   逐字入场（从下往上、由模糊到清晰）：未扫光的字为深灰蓝色，扫光后上行金色（暖白字 + 暖金光晕）、下行银色；
   定格后整行持续缓慢轻晃（上下浮沉 + 左右微移 + 轻微摇摆，上下两行相位错开，行内各字不单独动）；
   换句时整句轻轻上浮淡出。整句渲染，不依赖歌词是否带逐字时间戳（没有时按整句时长均摊）。 */
(function () {
  const LM = window.LM;

  const FONT_WEIGHT = 'normal';
  const WHITE = '#ffffff';
  const ROW_MAX = 5;   // 每行最多 5 字（与 effect.json splitPer=10 的一半一致）

  const T = {
    IN: 0.62,          // 整句入场时长（秒）
    OUT: 0.42,         // 退场时长
    STAGGER: 0.048,    // 逐字入场间隔（秒）
    CHAR_IN: 0.42,     // 单个字入场时长
  };

  function smoothstep(a, b, x) {
    const t = LM.clamp((x - a) / (b - a || 1e-6), 0, 1);
    return t * t * (3 - 2 * t);
  }

  function lerpColor(a, b, t) {
    const ar = (a >> 16) & 255, ag = (a >> 8) & 255, ab = a & 255;
    const br = (b >> 16) & 255, bg = (b >> 8) & 255, bb = b & 255;
    return (Math.round(ar + (br - ar) * t) << 16) |
      (Math.round(ag + (bg - ag) * t) << 8) |
      Math.round(ab + (bb - ab) * t);
  }

  /* 由文本派生的确定性随机数：让每个字的轻微歪斜稳定不变 */
  function hash(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995); h ^= h >>> 15;
    return (h >>> 0) / 4294967296;
  }

  /* 每个字的时间区间：有逐字时间戳就按字映射，否则整句时长均摊 */
  function charTimes(line, chars) {
    const n = chars.length;
    const start = Number(line.start_ms) || 0;
    let end = Number(line.end_ms);
    if (!Number.isFinite(end) || end <= start) end = start + Math.max(1200, n * 260);
    const out = new Array(n);
    const ws = Array.isArray(line.words) ? line.words : null;
    if (ws && ws.length && ws.map(w => w.text || '').join('') === chars.join('')) {
      let ci = 0;
      for (const w of ws) {
        const text = String(w.text || '');
        const a = Number(w.start_ms), b = Number(w.end_ms), len = text.length;
        for (let k = 0; k < len; k++) {
          if (ci >= n) break;
          if (Number.isFinite(a) && Number.isFinite(b)) {
            out[ci] = { start: a + (b - a) * (k / len), end: a + (b - a) * ((k + 1) / len) };
          } else {
            out[ci] = null;
          }
          ci++;
        }
      }
    }
    const span = end - start;
    for (let i = 0; i < n; i++) {
      if (out[i]) continue;
      out[i] = { start: start + span * (i / n), end: start + span * ((i + 1) / n) };
    }
    return out;
  }

  LM.LyricsLayer = class LyricsLayer {
    constructor(engine) {
      this.engine = engine;
      this.root = new PIXI.Container();
      this.root.eventMode = 'none';
      this.entries = [];
      this.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    }

    get family() { return this.engine.params.fontCss; }
    get colors() {
      const c = LM.CONFIG.colors;
      return {
        topMain: c.topMain, topGlow: c.topGlow,
        bottomMain: c.bottomMain, bottomGlow: c.bottomGlow,
        unsung: c.unsung, unsungGlow: c.unsungGlow,
      };
    }

    makeChar(ch, size) {
      const crisp = LM.textTexture(ch, this.family, size, FONT_WEIGHT, WHITE, 0);
      const soft = LM.textTexture(ch, this.family, size, FONT_WEIGHT, WHITE, size * 0.20);
      const node = new PIXI.Container();
      const glow = new PIXI.Sprite(soft.tex);
      const body = new PIXI.Sprite(crisp.tex);
      for (const s of [glow, body]) { s.anchor.set(0.5); s.alpha = 0; }
      glow.blendMode = 'add';
      glow.width = soft.w; glow.height = soft.h;
      body.width = crisp.w; body.height = crisp.h;
      node.addChild(glow, body);
      return {
        node, glow, crisp: body,
        crispTex: crisp.tex, softTex: soft.tex,
        textW: crisp.textW, h: crisp.h,
      };
    }

    /* 生成一行：layoutRow(container, chars, sizes, lifts, rots, gap) 返回该行总宽 */
    buildRows(text, line) {
      const C = LM.CONFIG.layout, D = LM.CONFIG.design;
      const chars = Array.from(text);
      const n = chars.length;
      // 上行先排满 5 字，剩余放下一行（不超过 5 字）；超出的部分已由 SDK 拆到下一句
      const topN = Math.min(ROW_MAX, n);
      const topChars = chars.slice(0, topN);
      const botChars = chars.slice(topN);
      const times = charTimes(line, chars);

      const box = new PIXI.Container();
      this.root.addChild(box);
      const topRow = new PIXI.Container();
      const botRow = new PIXI.Container();
      topRow.position.set(C.topCx * D.w, C.topY * D.h);
      botRow.position.set(C.bottomCx * D.w, C.bottomY * D.h);
      box.addChild(topRow, botRow);

      const list = [];
      let gIdx = 0;

      // ── 上行：两侧大、中间小；两侧略微抬高 + 轻微手写歪斜 ──
      const kt = topChars.length;
      const half = (kt - 1) / 2 || 1;
      const topItems = [];
      topChars.forEach((ch, i) => {
        const d = kt > 1 ? Math.abs(i - half) / half : 0;      // 0=正中，1=最外侧
        const factor = LM.lerp(C.topMidFactor, 1, Math.pow(d, 1.15));
        const size = Math.round(C.topEdgeSize * factor);
        const lift = -d * C.topEdgeSize * C.topLift;            // 外侧微抬：底线越往中间越高，但不归为中线对齐
        const h = hash(text + '|' + i);
        const rot = (h - 0.5) * 0.055;                          // ±1.6° 左右的手写倾斜
        topItems.push({ ch, size, lift, rot, advGap: C.topGap, time: times[gIdx], idx: gIdx, row: 'top' });
        gIdx++;
      });
      this.fillRow(topRow, topItems, list);

      // ── 下行：字号统一、不歪不抬，整体向右错开 ──
      const botItems = [];
      botChars.forEach((ch) => {
        botItems.push({ ch, size: C.bottomSize, lift: 0, rot: 0, advGap: C.bottomGap, time: times[gIdx], idx: gIdx, row: 'bottom' });
        gIdx++;
      });
      this.fillRow(botRow, botItems, list);
      botRow.visible = botItems.length > 0;

      // 宽度约束：任一行超出 maxW 时整句等比缩小（两行同比例，保持相对大小）
      const maxW = C.maxW * D.w;
      const maxRowW = this._lastRowWidth || 1;
      const fit = Math.min(1, maxW / maxRowW);
      topRow.scale.set(fit);
      botRow.scale.set(fit);
      // 整行向右上角倾斜（右端高、左端低），两行角度略有差别，像手写板书
      topRow.rotation = C.tiltTop != null ? C.tiltTop : -0.05;
      botRow.rotation = C.tiltBottom != null ? C.tiltBottom : -0.045;

      return {
        text, box, topRow, botRow, chars: list,
        // 整行晃动以这两组基准位 / 基准角为中心（update 里逐帧叠加）
        topBase: { x: topRow.x, y: topRow.y, rot: topRow.rotation },
        botBase: { x: botRow.x, y: botRow.y, rot: botRow.rotation },
        topWidth: maxRowW, fit,
        role: 'enter', age: 0, k: 0, dur: T.OUT,
        startMs: Number(line.start_ms) || 0,
      };
    }

    /* 把一行字摆好：按测量宽度累加居中，逐字节点挂进 row；同时把每个字记进 list 供逐帧更新 */
    fillRow(row, items, list) {
      const nodes = items.map(it => {
        const c = this.makeChar(it.ch, it.size);
        c.node.rotation = it.rot;
        c.node.y = it.lift;
        c.crisp.alpha = 0; c.glow.alpha = 0;
        c.node.alpha = 0;
        row.addChild(c.node);
        return c;
      });
      const advs = items.map((it, i) => nodes[i].textW + it.advGap);
      const total = advs.reduce((s, v) => s + v, 0) - (items.length ? items[items.length - 1].advGap : 0);
      let cursor = -total / 2;
      items.forEach((it, i) => {
        const adv = advs[i];
        const x = cursor + (adv - it.advGap) / 2;
        cursor += adv;
        const c = nodes[i];
        c.node.x = x;
        list.push({
          node: c.node, crisp: c.crisp, glow: c.glow,
          crispTex: c.crispTex, softTex: c.softTex,
          baseX: x, baseY: it.lift, rot: it.rot, row: it.row,
          tStart: it.time.start, tEnd: it.time.end,
          idx: it.idx,
        });
      });
      this._lastRowWidth = Math.max(this._lastRowWidth || 0, total);
      return total;
    }

    dropEntry(e) {
      for (const c of e.chars) {
        c.softTex.destroy(true);
        c.crispTex.destroy(true);
      }
      e.box.destroy({ children: true, texture: false, textureSource: false });
    }

    destroyAll() {
      for (const e of this.entries) this.dropEntry(e);
      this.entries.length = 0;
    }

    setLine(line, hard) {
      if (hard) this.destroyAll();
      const text = line && line.text ? String(line.text).trim() : '';
      if (!text) {
        for (const e of this.entries) {
          if (e.role !== 'exit') { e.role = 'exit'; e.k = 0; }
        }
        return;
      }
      const startMs = Number(line.start_ms) || 0;
      // 同一句重复同步（非强制重建）直接忽略，避免动画重头播
      if (!hard) {
        const cur = this.entries.find(e => e.role !== 'exit');
        if (cur && cur.text === text && cur.startMs === startMs) return;
      }
      for (const e of this.entries) {
        if (e.role !== 'exit') { e.role = 'exit'; e.k = 0; }
      }
      this._lastRowWidth = 0;
      const e = this.buildRows(text, line);
      this.entries.push(e);
    }

    update(dt, t) {
      const glowK = this.engine.params.glow;
      const still = false;   // 动效页始终播放动画，不受系统“减少动画”设置影响
      const col = this.colors;
      const now = this.engine.now();
      const wt = Number.isFinite(t) ? t : now / 1000;

      for (let i = this.entries.length - 1; i >= 0; i--) {
        const e = this.entries[i];
        if (e.role === 'exit') {
          e.k += dt / (e.dur || T.OUT);
          const p = still ? 1 : LM.clamp(e.k, 0, 1);
          const u = LM.easeInOut(p);
          e.box.alpha = 1 - smoothstep(0, 1, p);
          e.box.position.y = -16 * u;
          e.box.scale.set(1 + 0.015 * u);
          if (p >= 1) { this.dropEntry(e); this.entries.splice(i, 1); }
          continue;
        }

        e.age += dt;
        // 整行晃动：以上下两行为单位各自慢速轻晃（上下浮沉 + 左右微移 + 轻微左右摇摆），
        // 两行频率 / 相位错开，像两张手写卡片悬在光里；行内各字保持固定相对位置不动。
        {
          const k = still ? 0 : 1;
          const at = e.topBase, ab = e.botBase;
          e.topRow.position.set(
            at.x + Math.sin(wt * 0.54 + 2.30) * 3.4 * k,
            at.y + Math.sin(wt * 0.70 + 1.10) * 6.0 * k
          );
          e.topRow.rotation = at.rot + Math.sin(wt * 0.62 + 0.40) * 0.017 * k;
          e.botRow.position.set(
            ab.x + Math.sin(wt * 0.48 + 4.10) * 2.8 * k,
            ab.y + Math.sin(wt * 0.63 + 0.20) * 5.2 * k
          );
          e.botRow.rotation = ab.rot + Math.sin(wt * 0.55 + 2.60) * 0.015 * k;
        }
        // 逐字入场（位置只叠入场时的上浮位移，不再逐字各自晃动）
        for (const c of e.chars) {
          const local = still ? 1 : LM.clamp((e.age - c.idx * T.STAGGER) / T.CHAR_IN, 0, 1);
          const rev = smoothstep(0, 1, local);
          const rise = (1 - LM.easeOut(local)) * 24;
          // 未扫光的字为灰蓝色；唱到的字：上行变金色，下行变银色
          const s = still ? 1 : smoothstep(0, 1, LM.clamp((now - c.tStart + 150) / 480, 0, 1));
          const mainCol = c.row === 'top' ? col.topMain : col.bottomMain;
          const glowCol = c.row === 'top' ? col.topGlow : col.bottomGlow;
          c.node.alpha = rev;
          c.node.x = c.baseX;
          c.node.y = c.baseY + rise;
          c.crisp.alpha = 0.94 + 0.06 * s;
          c.crisp.tint = lerpColor(col.unsung, mainCol, s);
          c.glow.alpha = (0.48 + 0.88 * s) * glowK;
          c.glow.tint = lerpColor(col.unsungGlow, glowCol, s);
        }
        // 整句入场结束 → 稳定态
        if (e.role === 'enter') {
          const total = T.IN + e.chars.length * T.STAGGER;
          if (e.age >= total) { e.role = 'main'; e.age = total; }
        }
      }
    }
  };
})();
