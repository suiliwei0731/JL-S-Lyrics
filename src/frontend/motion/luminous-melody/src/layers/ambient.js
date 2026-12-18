/* L1 · 环境光效：局部冷蓝 / 暖金柔和辉光，提供空间氛围 */
(function () {
  const LM = window.LM;

  LM.AmbientLayer = class AmbientLayer {
    constructor(engine) {
      this.engine = engine;
      this.root = new PIXI.Container();
      this.root.eventMode = 'none';

      const cool = LM.radialTexture(512, [
        [0, 'rgba(123,168,232,0.50)'],
        [0.35, 'rgba(110,150,220,0.20)'],
        [0.7, 'rgba(90,130,210,0.05)'],
        [1, 'rgba(80,120,200,0)'],
      ]);
      const gold = LM.radialTexture(512, [
        [0, 'rgba(255,224,160,0.42)'],
        [0.4, 'rgba(255,210,140,0.13)'],
        [1, 'rgba(255,200,120,0)'],
      ]);
      const white = LM.radialTexture(512, [
        [0, 'rgba(255,246,224,0.30)'],
        [0.45, 'rgba(255,240,210,0.08)'],
        [1, 'rgba(255,236,200,0)'],
      ]);

      // 只贴在歌词带（y≈0.28~0.38）和五线谱轨迹（沿曲线）附近做局部氛围，
      // 尺寸收紧到 620~980px，避免大范围叠加后在透明浮窗上形成整幅淡雾。
      const W = LM.CONFIG.design.w, H = LM.CONFIG.design.h;
      const defs = [
        { tex: cool,  x: 0.32, y: 0.31, size: 980, a: 0.34, ax: 0.018, ay: 0.011, sx: 0.055, sy: 0.041, ph: 0.0 },
        { tex: gold,  x: 0.53, y: 0.33, size: 820, a: 0.30, ax: 0.013, ay: 0.014, sx: 0.038, sy: 0.050, ph: 3.1 },
        { tex: cool,  x: 0.79, y: 0.34, size: 760, a: 0.26, ax: 0.016, ay: 0.012, sx: 0.047, sy: 0.048, ph: 1.7 },
        { tex: gold,  x: 0.88, y: 0.30, size: 620, a: 0.34, ax: 0.020, ay: 0.012, sx: 0.061, sy: 0.037, ph: 4.6 },
        { tex: cool,  x: 0.17, y: 0.61, size: 720, a: 0.26, ax: 0.017, ay: 0.016, sx: 0.049, sy: 0.052, ph: 2.9 },
        { tex: white, x: 0.55, y: 0.66, size: 700, a: 0.18, ax: 0.018, ay: 0.016, sx: 0.044, sy: 0.052, ph: 2.4 },
        { tex: gold,  x: 0.84, y: 0.44, size: 680, a: 0.24, ax: 0.019, ay: 0.013, sx: 0.053, sy: 0.044, ph: 5.4 },
      ];

      this.blobs = [];
      for (const d of defs) {
        const sp = new PIXI.Sprite(d.tex);
        sp.anchor.set(0.5);
        sp.blendMode = 'add';
        sp.width = d.size; sp.height = d.size;
        this.root.addChild(sp);
        this.blobs.push({ sp, d, bx: d.x * W, by: d.y * H });
      }
    }

    update(dt, t) {
      const g = this.engine.params.glow;
      for (const b of this.blobs) {
        const d = b.d;
        b.sp.x = b.bx + Math.sin(t * d.sx + d.ph) * d.ax * LM.CONFIG.design.w;
        b.sp.y = b.by + Math.sin(t * d.sy + d.ph * 1.3) * d.ay * LM.CONFIG.design.h;
        b.sp.alpha = d.a * g * (0.82 + 0.18 * Math.sin(t * 0.35 + d.ph));
      }
    }
  };
})();
