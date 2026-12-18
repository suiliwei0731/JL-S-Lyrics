/* L3 · 音符元素：沿曲线运动 + 上下浮动 + 旋转缩放 + 独立辉光脉动 */
(function () {
  const LM = window.LM;

  LM.NoteLayer = class NoteLayer {
    constructor(engine) {
      this.engine = engine;
      this.root = new PIXI.Container();
      this.root.eventMode = 'none';

      const F = LM.GLYPH_FONT;
      const GLYPHS = ['\u266A', '\u266B', '\u2669', '\u266C']; // ♪ ♫ ♩ ♬
      const BASE = 150;
      this.kits = GLYPHS.map((ch) => ({
        core: LM.glyphTexture(ch, BASE, F, '#fff6e0', 0),
        glow: LM.glyphTexture(ch, BASE, F, 'rgba(255,214,140,0.92)', BASE * 0.22),
      }));

      const C = LM.CONFIG;
      this.notes = [];
      for (let i = 0; i < C.counts.notes; i++) {
        const c = engine.curves[i % engine.curves.length];
        const kit = this.kits[i % this.kits.length];

        const glow = new PIXI.Sprite(kit.glow.tex);
        glow.anchor.set(0.5); glow.blendMode = 'add';
        const core = new PIXI.Sprite(kit.core.tex);
        core.anchor.set(0.5); core.blendMode = 'add';

        const cont = new PIXI.Container();
        cont.addChild(glow, core);
        this.root.addChild(cont);

        const k = LM.rand(0.34, 0.72);           // 相对 BASE 字形尺寸
        this.notes.push({
          cont, core, glow, c, kit, k,
          s: LM.rand(0, c.m.total),
          speed: LM.rand(48, 118),
          floatAmp: LM.rand(6, 18),
          floatSpd: LM.rand(0.45, 1.05),
          floatPh: Math.random() * LM.TAU,
          rotAmp: LM.rand(0.08, 0.20),
          rotSpd: LM.rand(0.25, 0.6),
          rotPh: Math.random() * LM.TAU,
          glowBase: LM.rand(0.30, 0.62),
          glowSpd: LM.rand(0.55, 1.35),
          glowPh: Math.random() * LM.TAU,
        });
      }
    }

    pickCurve() {
      const cs = this.engine.curves;
      return cs[(Math.random() * cs.length) | 0];
    }

    update(dt, t) {
      const sp = this.engine.params.speed;
      const mo = this.engine.params.motion;
      const g = this.engine.params.glow;
      const k0 = 1 / LM.GLYPH_DPR;

      for (const n of this.notes) {
        n.s += n.speed * sp * dt;
        if (n.s > n.c.m.total + 90) {
          n.s = -90 - Math.random() * 260;
          n.c = this.pickCurve();
        }

        const m = n.c.m;
        const p = LM.at(m, LM.clamp(n.s, 0, m.total));
        const ang = Math.atan2(p.ty, p.tx);

        const float = Math.sin(t * n.floatSpd + n.floatPh) * n.floatAmp * mo;
        const rot = ang * 0.30 + Math.sin(t * n.rotSpd + n.rotPh) * n.rotAmp * mo;
        const pulse = 1 + 0.06 * Math.sin(t * n.glowSpd * 0.8 + n.glowPh) * mo;
        const edge = Math.min(1, Math.max(0, n.s) / 90) * Math.min(1, Math.max(0, (m.total - n.s)) / 130);
        const glowA = n.glowBase * (0.6 + 0.4 * Math.sin(t * n.glowSpd + n.glowPh)) * g * edge;

        const sc = n.k * pulse;
        n.cont.position.set(p.x, p.y + float);
        n.cont.rotation = rot;
        n.cont.alpha = edge;

        n.core.scale.set(k0 * sc);
        const gs = k0 * sc * 1.55;
        n.glow.scale.set(gs);
        n.glow.alpha = glowA;
      }

      this.root.alpha = 1;
    }
  };
})();
