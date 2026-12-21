/* L6 · 装饰元素：高音谱号 + 少量辅助符号，右侧焦点，不与歌词重叠 */
(function () {
  const LM = window.LM;

  LM.OrnamentLayer = class OrnamentLayer {
    constructor(engine) {
      this.engine = engine;
      this.root = new PIXI.Container();
      this.root.eventMode = 'none';

      const C = LM.CONFIG, F = LM.GLYPH_FONT;
      const BASE = 256;
      const clefCore = LM.glyphTexture('\u{1D11E}', BASE, F, '#fff4dc', 0);
      const clefGlow = LM.glyphTexture('\u{1D11E}', BASE, F, 'rgba(255,208,132,0.95)', BASE * 0.24);
      const clefFar = LM.glyphTexture('\u{1D11E}', BASE, F, 'rgba(180,205,255,0.75)', BASE * 0.42);

      const cx = C.layout.clefX * C.design.w;
      const cy = C.layout.clefY * C.design.h;
      const k0 = 1 / LM.GLYPH_DPR;
      const s = C.layout.clefSize / BASE;

      const far = new PIXI.Sprite(clefFar.tex);
      far.anchor.set(0.5); far.blendMode = 'add';
      far.scale.set(k0 * s * 1.35);

      const glow = new PIXI.Sprite(clefGlow.tex);
      glow.anchor.set(0.5); glow.blendMode = 'add';
      glow.scale.set(k0 * s * 1.08);

      const core = new PIXI.Sprite(clefCore.tex);
      core.anchor.set(0.5); core.blendMode = 'add';
      core.scale.set(k0 * s);

      // 谱号旁点缀的小音符
      const dCore = LM.glyphTexture('\u266A', 128, F, '#ffeecb', 0);
      const dGlow = LM.glyphTexture('\u266A', 128, F, 'rgba(255,206,136,0.9)', 128 * 0.24);

      this.clefBox = new PIXI.Container();
      this.clefBox.addChild(far, glow, core);
      this.clefBox.position.set(cx, cy);
      this.root.addChild(this.clefBox);

      // ── 左侧点缀：双梁连音符 ♬（两横两豆，与谱上的音符同款字形），与右侧高音谱号呼应 ──
      const bassCore = LM.glyphTexture('\u266C', BASE, F, '#fff4dc', 0);
      const bassGlow = LM.glyphTexture('\u266C', BASE, F, 'rgba(255,208,132,0.95)', BASE * 0.24);
      const bassFar = LM.glyphTexture('\u266C', BASE, F, 'rgba(180,205,255,0.75)', BASE * 0.42);
      const bx = C.layout.bassClefX * C.design.w;
      const by = C.layout.bassClefY * C.design.h;
      const bs = C.layout.bassClefSize / BASE;

      const bFar = new PIXI.Sprite(bassFar.tex);
      bFar.anchor.set(0.5); bFar.blendMode = 'add';
      bFar.scale.set(k0 * bs * 1.35);

      const bGlow = new PIXI.Sprite(bassGlow.tex);
      bGlow.anchor.set(0.5); bGlow.blendMode = 'add';
      bGlow.scale.set(k0 * bs * 1.08);

      const bCore = new PIXI.Sprite(bassCore.tex);
      bCore.anchor.set(0.5); bCore.blendMode = 'add';
      bCore.scale.set(k0 * bs);

      this.bassBox = new PIXI.Container();
      this.bassBox.addChild(bFar, bGlow, bCore);
      this.bassBox.position.set(bx, by);
      this.root.addChild(this.bassBox);
      this.bFar = bFar; this.bGlow = bGlow; this.bCore = bCore;

      const mkDot = (x, y, k, ph, amp) => {
        const gl = new PIXI.Sprite(dGlow.tex); gl.anchor.set(0.5); gl.blendMode = 'add';
        const co = new PIXI.Sprite(dCore.tex); co.anchor.set(0.5); co.blendMode = 'add';
        const box = new PIXI.Container();
        box.addChild(gl, co);
        const kk = (1 / LM.GLYPH_DPR) * k * (128 / 256);
        gl.scale.set(kk * 1.5); co.scale.set(kk);
        box.position.set(x * C.design.w, y * C.design.h);
        this.root.addChild(box);
        return { box, gl, co, bx: x * C.design.w, by: y * C.design.h, ph, amp: amp || 9 };
      };

      this.sparks = [
        mkDot(0.808, 0.222, 2.4, 0.0),
        mkDot(0.968, 0.402, 2.0, 2.6),
        // 连音符左上方远处的点缀音符：比连音符小一号，浮动幅度略大、相位错开，像在旁边轻轻荡着
        mkDot(0.126, 0.396, 2.3, 4.1, 15),
      ];

      this.far = far; this.glow = glow; this.core = core;
    }

    update(dt, t) {
      const g = this.engine.params.glow;
      const mo = this.engine.params.motion;
      const bob = Math.sin(t * 0.5) * 7 * mo;
      const rot = Math.sin(t * 0.33) * 0.02 * mo;

      this.clefBox.position.set(
        LM.CONFIG.layout.clefX * LM.CONFIG.design.w,
        LM.CONFIG.layout.clefY * LM.CONFIG.design.h + bob
      );
      this.clefBox.rotation = rot;

      this.far.alpha = 0.36 * g * (0.8 + 0.2 * Math.sin(t * 0.7));
      this.glow.alpha = 0.60 * g * (0.82 + 0.18 * Math.sin(t * 1.1));
      this.core.alpha = 0.95 * g;

      // 左侧连音符 ♬：与高音谱号错开相位轻浮，呼吸更慢，像浮在谱表左端
      const bbob = Math.sin(t * 0.42 + 1.7) * 5 * mo;
      this.bassBox.position.set(
        LM.CONFIG.layout.bassClefX * LM.CONFIG.design.w,
        LM.CONFIG.layout.bassClefY * LM.CONFIG.design.h + bbob
      );
      this.bassBox.rotation = Math.sin(t * 0.28 + 0.9) * 0.018 * mo;
      this.bFar.alpha = 0.36 * g * (0.8 + 0.2 * Math.sin(t * 0.6 + 1.1));
      this.bGlow.alpha = 0.60 * g * (0.82 + 0.18 * Math.sin(t * 0.95 + 2.3));
      this.bCore.alpha = 0.95 * g;

      for (const s of this.sparks) {
        s.box.position.set(s.bx, s.by + Math.sin(t * 0.6 + s.ph) * s.amp * mo);
        s.box.rotation = Math.sin(t * 0.45 + s.ph * 1.3) * 0.06 * mo;
        s.gl.alpha = 0.35 * g * (0.5 + 0.5 * Math.sin(t * 1.3 + s.ph));
        s.co.alpha = 0.85 * g;
      }
    }
  };
})();
