/* L5 · 双行歌词：上句金色大字 + 下句银色小字，整句呈现（无逐字效果）
   换句时三件事同时发生：
   - 旧上句（金色）向后淡出：原地缩小、模糊、透明消失；
   - 原下句（银色小字）沿竖直方向滚上去变成上句，颜色与背发光由银转金；
   - 新下句（银色）等上句升上去之后从后方由小到大、模糊透明到清晰入场。
   所有文字整行渲染，不因歌词自带逐字时间戳而做逐字动画；不加跳动与浮动。
   要求：歌词切换只更新本图层，不触碰曲线 / 音符 / 粒子 / PixiJS 实例。 */
(function () {
  const LM = window.LM;

  const FONT_WEIGHT = 'normal';   // 保留所选字体的原始笔画，不对粗体字形再请求加粗
  const WHITE = '#ffffff';        // 贴图统一白色，靠 tint 在做银 / 金之间插值

  // 各段时长（秒）：入场慢一点更柔和，换句的三段互相搭接
  const T = {
    MAIN_IN: 0.60,    // 首句（无上句可继承时）作为金色大字入场
    SUB_IN: 0.62,     // 银色下句从后方入场
    PROMOTE: 0.68,    // 银色下句滚上去变成金色上句
    EXIT: 0.55,       // 金色上句向后淡出
    OUT_SUB: 0.30,    // 跳句时旧下句直接淡出
    SUB_DELAY: 0.26,  // 新下句等上句升上去之后再入场
  };

  // 亮度层级：主体字心 1，背发光由 glow 参数缩放
  const GLOW_MAIN = 0.46;
  const GLOW_SUB = 0.24;

  function smoothstep(a, b, x) {
    const t = LM.clamp((x - a) / (b - a || 1e-6), 0, 1);
    return t * t * (3 - 2 * t);
  }

  function lerpColor(a, b, t) {
    const ar = (a >> 16) & 255, ag = (a >> 8) & 255, ab = a & 255;
    const br = (b >> 16) & 255, bg = (b >> 8) & 255, bb = b & 255;
    const r = Math.round(ar + (br - ar) * t);
    const g = Math.round(ag + (bg - ag) * t);
    const bl = Math.round(ab + (bb - ab) * t);
    return (r << 16) | (g << 8) | bl;
  }

  LM.LyricsLayer = class LyricsLayer {
    constructor(engine) {
      this.engine = engine;
      this.root = new PIXI.Container();
      this.root.eventMode = 'none';
      this.entries = [];   // 当前上句 + 下句 + 正在退场的旧句
      this.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    }

    get family() { return this.engine.params.fontCss; }
    get colors() {
      const c = LM.CONFIG.colors;
      return {
        gold: c.lyricMain, goldGlow: c.lyricMainGlow,
        silver: c.lyricSub, silverGlow: c.lyricSubGlow,
      };
    }

    /* 一行歌词 = 一个容器，内含三个共用同一排版函数的精灵：
       - crisp：清晰字心（不透明白字，tint 决定银 / 金）
       - soft ：模糊字影（正常混合），用于入场“模糊→清晰”与退场“清晰→模糊”的过渡
       - glow ：背发光（叠加混合），颜色随银 / 金一起变化
       字号统一按上句大字渲染，下句通过容器缩放变小，这样滚动变身时只动位置 / 缩放 / 颜色。 */
    makeEntry(text) {
      const L = LM.CONFIG.layout;
      const size = L.lyricMainSize;
      const maxW = L.lyricMaxW * LM.CONFIG.design.w;
      const crisp = LM.textTexture(text, this.family, size, FONT_WEIGHT, WHITE, 0);
      const soft = LM.textTexture(text, this.family, size, FONT_WEIGHT, WHITE, size * 0.092);

      const glow = new PIXI.Sprite(soft.tex);
      const blur = new PIXI.Sprite(soft.tex);
      const body = new PIXI.Sprite(crisp.tex);
      for (const s of [glow, blur, body]) { s.anchor.set(0.5); s.alpha = 0; }
      glow.blendMode = 'add';
      // 背光横向收窄、纵向拉高：光晕只在字的上下方露出，不再横向连成一条光带
      glow.width = soft.w * 1.02; glow.height = soft.h * 1.18;
      blur.width = soft.w; blur.height = soft.h;
      body.width = crisp.w; body.height = crisp.h;

      const box = new PIXI.Container();
      box.addChild(glow, blur, body);
      this.root.addChild(box);

      const w = crisp.textW;
      return {
        text, box, crisp: body, soft: blur, glow,
        crispTex: crisp.tex, softTex: soft.tex,
        // 上句按可用宽度等比缩小（长句不越出歌词区）；下句再乘字号比例后同样受宽度约束
        mainScale: Math.min(1, maxW / w),
        subScale: Math.min(L.lyricSubSize / size, maxW / w),
        role: 'idle', k: 0, delay: 0, dur: 1,
        y0: 0, s0: 1, a0: 0, b0: 0, g0: 0,
      };
    }

    dropEntry(e) {
      e.box.destroy({ children: true, texture: false, textureSource: false });
      e.softTex.destroy(true);
      e.crispTex.destroy(true);
    }

    destroyAll() {
      for (const e of this.entries) this.dropEntry(e);
      this.entries.length = 0;
    }

    /* 切换某句的角色并记下起点，让被中途打断的动画也从当前状态自然接上 */
    toRole(e, role, dur, delay) {
      e.role = role;
      e.k = 0;
      e.dur = dur;
      e.delay = delay || 0;
      e.y0 = e.box.y;
      e.s0 = e.box.scale.x;
      e.a0 = e.crisp.alpha;
      e.b0 = e.soft.alpha;
      e.g0 = e.glow.alpha;
    }

    makeMainEnter(text) {
      const e = this.makeEntry(text);
      const C = LM.CONFIG.layout, D = LM.CONFIG.design;
      e.box.position.set(C.centerX * D.w, C.lyricMainY * D.h);
      e.role = 'enter-main'; e.k = 0; e.dur = T.MAIN_IN;
      this.entries.push(e);
      return e;
    }

    makeSubEnter(text, delay) {
      const e = this.makeEntry(text);
      const C = LM.CONFIG.layout, D = LM.CONFIG.design;
      e.box.position.set(C.centerX * D.w, C.lyricSubY * D.h);
      e.box.visible = !(delay > 0);
      e.role = 'enter-sub'; e.k = 0; e.dur = T.SUB_IN; e.delay = delay || 0;
      this.entries.push(e);
      return e;
    }

    /* cur / next 为相邻两句；hard=true 直接重建（换字体 / 初始化） */
    setLines(cur, next, hard) {
      const curText = cur && cur.text ? String(cur.text).trim() : '';
      const nextText = next && next.text ? String(next.text).trim() : '';

      if (hard) this.destroyAll();

      if (!curText) {
        for (const e of this.entries) {
          if (e.role !== 'exit' && e.role !== 'exit-sub') this.toRole(e, 'exit-sub', T.OUT_SUB);
        }
        return;
      }

      const main = this.entries.find(e => e.role === 'main' || e.role === 'enter-main' || e.role === 'promote');
      const sub = this.entries.find(e => e.role === 'sub' || e.role === 'enter-sub');

      // 初次上屏（或上次已全部退完）
      if (!main) {
        for (const e of this.entries) {
          if (e !== sub) this.toRole(e, 'exit-sub', T.OUT_SUB);
        }
        if (sub && sub.text !== nextText) {
          this.toRole(sub, 'exit-sub', T.OUT_SUB);
        } else if (sub && sub.text === nextText) {
          // 已在场的下句若刚好等于新下句，保留
        }
        this.makeMainEnter(curText);
        if (nextText && !(sub && sub.text === nextText)) this.makeSubEnter(nextText, T.SUB_DELAY);
        return;
      }

      // 上句没变，只有下句变化
      if (main.text === curText) {
        if (sub && sub.text === nextText) return;
        if (sub) this.toRole(sub, 'exit-sub', T.OUT_SUB);
        if (nextText) this.makeSubEnter(nextText, 0);
        return;
      }

      // 换句：正常推进时，原下句正好是新上句 → 滚上去变身
      if (sub && sub.text === curText) {
        this.toRole(main, 'exit', T.EXIT);
        this.toRole(sub, 'promote', T.PROMOTE);
        if (nextText) this.makeSubEnter(nextText, T.SUB_DELAY);
        return;
      }

      // 跳句（拖动进度等）：旧句退场，新上句直接入场，下句随后
      this.toRole(main, 'exit', T.EXIT);
      if (sub) this.toRole(sub, 'exit-sub', T.OUT_SUB);
      this.makeMainEnter(curText);
      if (nextText) this.makeSubEnter(nextText, T.SUB_DELAY * 0.6);
    }

    update(dt) {
      const C = LM.CONFIG.layout, D = LM.CONFIG.design;
      const cx = C.centerX * D.w;
      const mainY = C.lyricMainY * D.h;
      const subY = C.lyricSubY * D.h;
      const col = this.colors;
      const glowK = this.engine.params.glow;
      const still = this.reducedMotion.matches;

      for (let i = this.entries.length - 1; i >= 0; i--) {
        const e = this.entries[i];
        if (e.delay > 0) {
          e.delay -= dt;
          e.box.visible = false;
          continue;
        }
        e.box.visible = true;
        e.k += dt / e.dur;
        const p = still ? 1 : LM.clamp(e.k, 0, 1);   // 减少动态：直接落到终态

        const goldTint = () => {
          e.crisp.tint = col.gold;
          e.soft.tint = col.gold;
          e.glow.tint = col.goldGlow;
        };
        const silverTint = () => {
          e.crisp.tint = col.silver;
          e.soft.tint = col.silver;
          e.glow.tint = col.silverGlow;
        };
        const mixedTint = (m) => {
          const c = lerpColor(col.silver, col.gold, m);
          e.crisp.tint = c;
          e.soft.tint = c;
          e.glow.tint = lerpColor(col.silverGlow, col.goldGlow, m);
        };

        switch (e.role) {
          case 'enter-main': {
            const u = LM.easeOut(p);
            e.box.position.set(cx, mainY);
            e.box.scale.set(e.mainScale * LM.lerp(0.86, 1, u));
            e.crisp.alpha = smoothstep(0, 0.75, p);
            e.soft.alpha = 0.85 * (1 - smoothstep(0.15, 0.9, p));
            e.glow.alpha = GLOW_MAIN * glowK * smoothstep(0.15, 1, p);
            mixedTint(smoothstep(0.05, 0.85, p));
            if (p >= 1) { e.role = 'main'; e.k = 1; }
            break;
          }
          case 'main': {
            e.box.position.set(cx, mainY);
            e.box.scale.set(e.mainScale);
            e.crisp.alpha = 1;
            e.soft.alpha = 0;
            e.glow.alpha = GLOW_MAIN * glowK;
            goldTint();
            break;
          }
          case 'enter-sub': {
            // 从后方由小到大：只放大、不越冲；模糊影淡出、清晰字心淡入，全程银色
            const u = LM.easeOut(p);
            e.box.position.set(cx, subY);
            e.box.scale.set(e.subScale * LM.lerp(0.58, 1, u));
            e.crisp.alpha = smoothstep(0.10, 0.78, p);
            e.soft.alpha = 0.9 * (1 - smoothstep(0.18, 0.95, p));
            e.glow.alpha = GLOW_SUB * glowK * smoothstep(0.1, 1, p);
            silverTint();
            if (p >= 1) { e.role = 'sub'; e.k = 1; }
            break;
          }
          case 'sub': {
            e.box.position.set(cx, subY);
            e.box.scale.set(e.subScale);
            e.crisp.alpha = 1;
            e.soft.alpha = 0;
            e.glow.alpha = GLOW_SUB * glowK;
            silverTint();
            break;
          }
          case 'promote': {
            // 原下句滚上去：位置、大小、字色、背发光一起从「银色小字」过渡到「金色大字」
            const u = LM.easeInOut(p);
            e.box.position.set(cx, LM.lerp(subY, mainY, u));
            e.box.scale.set(LM.lerp(e.subScale, e.mainScale, u));
            e.crisp.alpha = 1;
            e.soft.alpha = 0.35 * Math.sin(Math.PI * p);   // 升格途中带一点柔和拖影，结束时归零
            mixedTint(smoothstep(0.12, 0.82, p));
            e.glow.alpha = LM.lerp(GLOW_SUB, GLOW_MAIN, u) * glowK;
            if (p >= 1) { e.role = 'main'; e.k = 1; }
            break;
          }
          case 'exit': {
            // 金色上句向后淡出：原地缩小、由清晰渐变模糊、连同背发光一起消失
            const u = LM.easeInOut(p);
            e.box.position.set(cx, mainY);
            e.box.scale.set(e.s0 * LM.lerp(1, 0.74, u));
            e.crisp.alpha = e.a0 * (1 - smoothstep(0.05, 1, p));
            e.soft.alpha = Math.max(e.b0 * (1 - p), 0.85 * Math.sin(Math.PI * p));
            e.glow.alpha = e.g0 * (1 - u);
            goldTint();
            if (p >= 1) { this.dropEntry(e); this.entries.splice(i, 1); }
            break;
          }
          case 'exit-sub': {
            const u = LM.easeInOut(p);
            e.box.scale.set(e.s0 * LM.lerp(1, 0.86, u));
            e.crisp.alpha = e.a0 * (1 - p);
            e.soft.alpha = e.b0 * (1 - p);
            e.glow.alpha = e.g0 * (1 - p);
            if (p >= 1) { this.dropEntry(e); this.entries.splice(i, 1); }
            break;
          }
          default:
            break;
        }
      }
    }
  };
})();
