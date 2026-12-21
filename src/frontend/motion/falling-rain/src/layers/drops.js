/* L0 · 雨沫点缀：稀疏的冷蓝微光点，像镜头前的细雨 / 水面微光。
   极淡、缓慢飘落并明灭，只填补空白，不与歌词抢视线。
   自包含：只依赖 util.js 的 dotTexture 与数学工具。 */
(function () {
  const LM = window.LM;

  const DROPS = {
    count: 30,            // 微光点数量（稀疏）
    color: LM.INK,        // 与歌词同色（暖米白），低透明度微光
    alpha: [0.16, 0.38],  // 峰值透明度范围（add 混合，看得见但克制）
    size: [6, 14],        // 光点直径范围（设计坐标，屏上约 ×0.28）
    fall: [10, 34],       // 下落速度范围（设计坐标/秒）
    sway: [6, 20],        // 横向摆幅范围（设计坐标）
  };

  LM.DropsLayer = class DropsLayer {
    constructor(engine) {
      this.engine = engine;
      this.root = new PIXI.Container();
      this.root.eventMode = 'none';
      this.tex = LM.dotTexture(48, 'rgba(255,243,216,0.9)');
      this.dots = [];
      this.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
      const D = LM.CONFIG.design;
      for (let i = 0; i < DROPS.count; i++) {
        const s = new PIXI.Sprite(this.tex);
        s.anchor.set(0.5);
        s.tint = DROPS.color;
        s.blendMode = 'add';
        s.alpha = 0;
        const a = LM.rand(DROPS.alpha[0], DROPS.alpha[1]);
        const sz = LM.rand(DROPS.size[0], DROPS.size[1]);
        s.width = sz; s.height = sz;
        this.root.addChild(s);
        this.dots.push({
          s, a,
          x: LM.rand(0.04, 0.96) * D.w,
          y0: LM.rand(-0.1, 1.0) * D.h,        // 初始散布（含画布上方，轮回下落）
          fall: LM.rand(DROPS.fall[0], DROPS.fall[1]),
          sway: LM.rand(DROPS.sway[0], DROPS.sway[1]),
          swaySpeed: LM.rand(0.25, 0.7),
          phase: LM.rand(0, Math.PI * 2),
          blink: LM.rand(0.5, 1.4),             // 明灭速度
        });
      }
    }

    update(dt, t) {
      const D = LM.CONFIG.design;
      const still = this.reducedMotion.matches;
      for (const d of this.dots) {
        // 缓慢下落，落出画布底部后从顶部轮回；减少动效时定格在初始位置。
        let y = d.y0 + (still ? 0 : t * d.fall);
        if (y > D.h * 1.05) y = -D.h * 0.05 + ((y + D.h * 0.05) % (D.h * 1.1));
        const sway = still ? 0 : d.sway * Math.sin(t * d.swaySpeed + d.phase);
        d.s.position.set(d.x + sway, y);
        // 明灭：静止时取一个中等亮度，避免 reducedMotion 下全黑或全亮。
        const twinkle = still ? 0.6 : 0.55 + 0.45 * Math.sin(t * d.blink + d.phase * 2);
        d.s.alpha = d.a * twinkle * this.engine.params.glow;
      }
    }
  };
})();
