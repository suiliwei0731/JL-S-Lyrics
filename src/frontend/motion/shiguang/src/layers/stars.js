/* L2 · 星星点缀：细碎的小星点闪烁 + 少量四角星芒。
   数量不多、亮度克制，散在整个画面里做「夜空/课堂窗外」的点缀，不抢歌词。 */
(function () {
  const LM = window.LM;

  function seeded(n) {
    let h = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
    h ^= h >>> 13;
    h = Math.imul(h, 0xc2b2ae35);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  }

  /* 十字星芒贴图：中心一团小柔光 + 四根上下左右对称的细长尖臂（直边，不是弧形花瓣） */
  function sparkTexture() {
    const S = 160;
    const c = document.createElement('canvas');
    c.width = c.height = S;
    const g = c.getContext('2d');
    g.translate(S / 2, S / 2);
    const glow = g.createRadialGradient(0, 0, 0, 0, 0, S * 0.22);
    glow.addColorStop(0.00, 'rgba(255,255,255,0.55)');
    glow.addColorStop(0.40, 'rgba(214,232,255,0.16)');
    glow.addColorStop(1.00, 'rgba(180,208,255,0)');
    g.fillStyle = glow;
    g.beginPath(); g.arc(0, 0, S * 0.42, 0, LM.TAU); g.fill();

    const R = S * 0.47, w = S * 0.040;
    g.fillStyle = 'rgba(255,255,255,0.98)';
    for (let k = 0; k < 4; k++) {
      g.save();
      g.rotate(k * Math.PI / 2);
      g.beginPath();
      g.moveTo(0, -R);
      g.lineTo(w, 0);
      g.lineTo(-w, 0);
      g.closePath();
      g.fill();
      g.restore();
    }
    // 中心亮核，让十字交汇处不显尖细
    g.beginPath(); g.arc(0, 0, w * 1.35, 0, LM.TAU); g.fill();
    return PIXI.Texture.from(c);
  }

  LM.StarLayer = class StarLayer {
    constructor(engine) {
      this.engine = engine;
      this.root = new PIXI.Container();
      this.root.eventMode = 'none';
      this.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

      const C = LM.CONFIG;
      const W = C.design.w, H = C.design.h;
      const texWhite = LM.dotTexture(64, 'rgba(238,246,255,0.85)');
      const texWarm = LM.dotTexture(64, 'rgba(255,241,210,0.85)');
      const texSpark = sparkTexture();

      /* ---- 细碎星点 ---- */
      this.dots = [];
      for (let i = 0; i < C.counts.stars; i++) {
        const warm = seeded(4000 + i * 31) > 0.78;
        const sp = new PIXI.Sprite(warm ? texWarm : texWhite);
        sp.anchor.set(0.5);
        sp.blendMode = 'add';
        sp.tint = warm ? C.colors.starWarm : C.colors.star;
        const size = 5 + Math.pow(seeded(4100 + i * 37), 2.2) * 17;   // 多数很小，少数略大
        sp.width = size; sp.height = size;
        this.root.addChild(sp);
        this.dots.push({
          sp,
          x: seeded(4200 + i * 41) * W,
          y: seeded(4300 + i * 43) * H,
          a: 0.62 + seeded(4400 + i * 47) * 0.38,
          tw: 1.05 + seeded(4500 + i * 53) * 1.75,
          ph: seeded(4600 + i * 59) * LM.TAU,
          amp: 1.5 + seeded(4700 + i * 61) * 4,   // 极轻微漂移，保持星点稳定
        });
      }

      /* ---- 四角星芒 ---- */
      this.sparkles = [];
      const spots = [
        [0.085, 0.215], [0.235, 0.415], [0.075, 0.735], [0.315, 0.145],
        [0.665, 0.125], [0.905, 0.255], [0.885, 0.615], [0.955, 0.860],
        [0.205, 0.905], [0.585, 0.865], [0.475, 0.085],
      ];
      for (let i = 0; i < C.counts.sparkles; i++) {
        const p = spots[i % spots.length];
        const sp = new PIXI.Sprite(texSpark);
        sp.anchor.set(0.5);
        sp.blendMode = 'add';
        sp.tint = seeded(4800 + i * 67) > 0.7 ? C.colors.starWarm : C.colors.star;
        const size = 38 + seeded(4900 + i * 71) * 50;
        sp.width = size; sp.height = size;
        sp.alpha = 0;
        this.root.addChild(sp);
        this.sparkles.push({
          sp,
          x: p[0] * W, y: p[1] * H, size,
          a: 0.82 + seeded(5000 + i * 73) * 0.18,
          tw: 0.85 + seeded(5100 + i * 79) * 0.80,
          ph: seeded(5200 + i * 83) * LM.TAU,
        });
      }
    }

    update(dt, t) {
      const g = this.engine.params.glow;
      const still = false;   // 动效页始终播放动画，不受系统“减少动画”设置影响
      for (const d of this.dots) {
        const wobX = still ? 0 : Math.sin(t * 0.3 + d.ph) * d.amp;
        const wobY = still ? 0 : Math.cos(t * 0.24 + d.ph * 1.3) * d.amp;
        d.sp.position.set(d.x + wobX, d.y + wobY);
        const tw = still ? 0.88 : 0.40 + 0.60 * (0.5 + 0.5 * Math.sin(t * d.tw + d.ph));
        d.sp.alpha = d.a * tw * g;
      }
      for (const s of this.sparkles) {
        s.sp.position.set(s.x, s.y);
        const pulse = still ? 0.90 : Math.pow(0.5 + 0.5 * Math.sin(t * s.tw + s.ph), 1.5);
        const k = 0.72 + 0.42 * pulse;
        s.sp.width = s.size * k; s.sp.height = s.size * k;
        s.sp.alpha = s.a * (0.28 + 0.72 * pulse) * g;
      }
    }
  };
})();
