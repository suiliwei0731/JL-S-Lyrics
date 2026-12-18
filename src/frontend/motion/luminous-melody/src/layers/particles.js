/* L4 · 光带粒子：光尘（缓慢漂浮）、闪光（瞬时高亮）、流动粒子（沿轨迹） */
(function () {
  const LM = window.LM;

  LM.ParticleLayer = class ParticleLayer {
    constructor(engine) {
      this.engine = engine;
      this.root = new PIXI.Container();
      this.root.eventMode = 'none';
      this.density = 1;
      this.activeCount = -1;

      const C = LM.CONFIG;
      const W = C.design.w, H = C.design.h;

      this.dustTex = LM.dotTexture(64, 'rgba(255,238,206,0.55)');
      this.coolTex = LM.dotTexture(64, 'rgba(150,185,240,0.50)');
      this.sparkTex = LM.radialTexture(128, [
        [0, 'rgba(255,255,255,1)'],
        [0.18, 'rgba(255,240,205,0.7)'],
        [1, 'rgba(255,220,160,0)'],
      ]);

      /* ---- 光尘 ---- */
      this.dust = [];
      for (let i = 0; i < C.counts.dust; i++) {
        const sp = new PIXI.Sprite(i % 4 === 0 ? this.coolTex : this.dustTex);
        sp.anchor.set(0.5); sp.blendMode = 'add';
        const size = LM.rand(6, 26);
        sp.width = size; sp.height = size;
        this.root.addChild(sp);
        this.dust.push({
          sp, bx: Math.random() * W, by: LM.rand(0.36, 0.94) * H,
          ax: LM.rand(10, 40), ay: LM.rand(8, 26),
          sx: LM.rand(0.05, 0.16), sy: LM.rand(0.06, 0.18),
          ph: Math.random() * LM.TAU,
          tw: LM.rand(0.25, 0.8), twPh: Math.random() * LM.TAU,
          base: LM.rand(0.18, 0.55),
        });
      }

      /* ---- 闪光 ---- */
      this.sparks = [];
      for (let i = 0; i < C.counts.spark; i++) {
        const sp = new PIXI.Sprite(this.sparkTex);
        sp.anchor.set(0.5); sp.blendMode = 'add';
        this.root.addChild(sp);
        this.sparks.push({ sp, life: -1, wait: LM.rand(0, 3), dur: 1, max: 30 });
      }

      /* ---- 流动粒子 ---- */
      this.flow = [];
      for (let i = 0; i < C.counts.flow; i++) {
        const c = engine.curves[i % engine.curves.length];
        const sp = new PIXI.Sprite(this.dustTex);
        sp.anchor.set(0.5); sp.blendMode = 'add';
        const size = LM.rand(5, 14);
        sp.width = size; sp.height = size;
        this.root.addChild(sp);
        this.flow.push({
          sp, c, s: Math.random() * c.m.total,
          speed: LM.rand(70, 210),
          off: LM.rand(-16, 16),
          base: LM.rand(0.25, 0.7),
          ph: Math.random() * LM.TAU,
        });
      }
    }

    setDensity(ratio) {
      const C = LM.CONFIG.counts;
      const nDust = Math.round(C.dust * ratio);
      const nSpark = Math.round(C.spark * ratio);
      const nFlow = Math.round(C.flow * ratio);
      this.dust.forEach((d, i) => { d.sp.visible = i < nDust; });
      this.sparks.forEach((s, i) => { s.sp.visible = i < nSpark; });
      this.flow.forEach((f, i) => { f.sp.visible = i < nFlow; });
      this.activeCount = nDust + nSpark + nFlow;
    }

    update(dt, t) {
      const C = LM.CONFIG.design;
      const g = this.engine.params.glow;
      const sp = this.engine.params.speed;
      const mo = this.engine.params.motion;

      if (this.density !== this.engine.params.particles) {
        this.density = this.engine.params.particles;
        this.setDensity(this.density);
      }
      if (this.activeCount < 0) this.setDensity(this.density);

      for (const d of this.dust) {
        if (!d.sp.visible) continue;
        d.sp.x = d.bx + Math.sin(t * d.sx + d.ph) * d.ax;
        d.sp.y = d.by + Math.sin(t * d.sy + d.ph * 1.4) * d.ay * mo;
        d.sp.alpha = d.base * g * (0.5 + 0.5 * Math.abs(Math.sin(t * d.tw + d.twPh)));
      }

      for (const s of this.sparks) {
        if (!s.sp.visible) { continue; }
        if (s.life < 0) {
          s.wait -= dt;
          if (s.wait <= 0) {
            s.life = 0;
            s.dur = LM.rand(0.55, 1.25);
            s.max = LM.rand(22, 46);
            s.sp.x = LM.rand(0.05, 0.95) * C.w;
            s.sp.y = LM.rand(0.40, 0.86) * C.h;
          }
          s.sp.alpha = 0;
          continue;
        }
        s.life += dt;
        const k = s.life / s.dur;
        if (k >= 1) { s.life = -1; s.wait = LM.rand(0.6, 2.8); s.sp.alpha = 0; continue; }
        const env = Math.sin(Math.PI * k);
        const size = s.max * (0.35 + 0.65 * env);
        s.sp.width = size; s.sp.height = size;
        s.sp.alpha = env * 0.9 * g;
      }

      for (const f of this.flow) {
        if (!f.sp.visible) continue;
        f.s += f.speed * sp * dt;
        if (f.s > f.c.m.total + 40) f.s = -40;
        const p = LM.at(f.c.m, f.s);
        f.sp.x = p.x;
        f.sp.y = p.y + f.off + Math.sin(t * 0.8 + f.ph) * 6 * mo;
        f.sp.alpha = f.base * g * (0.45 + 0.55 * Math.abs(Math.sin(t * 0.9 + f.ph)));
      }
    }
  };
})();
