/* L2 · 雨丝：只落在左右两侧空白带里的竖向细雨线。
   每根雨丝是一条细长的竖直亮线，上端渐隐、下端（雨头）最亮，保持竖直匀速落下、
   轻微淡入淡出，离开画面后循环。数量克制、透明度低，只填补歌词左右两边的空场，
   不压歌词、不与歌词区的落水涟漪抢戏。
   自包含：只依赖 util.js 的数学工具，贴图在本文件内用 canvas 生成。 */
(function () {
  const LM = window.LM;

  const R = {
    color: LM.INK,              // 与歌词同色（暖米白）
    // 左右两条空白带（归一化 x）：位于歌词最大宽度（lyricMaxW 0.62，居中后 x 0.19～0.81）之外
    bands: [
      { x0: 0.030, x1: 0.166 }, // 左
      { x0: 0.834, x1: 0.970 }, // 右
    ],
    perSide: 4,                 // 每侧 4 根（共 8 根，克制；同一时刻同侧约 1～2 根可见）
    len: [130, 260],            // 雨丝长度范围（设计坐标，屏上约 ×0.28 → 36～73px）
    width: 6,                   // 雨丝贴图宽度（设计坐标，含柔光；亮芯约 1.5 设计像素）
    alpha: [0.24, 0.50],        // 峰值透明度（叠加混合，克制）
    fallTime: [1.25, 1.85],     // 从画面上方落到下方的时长（秒），各根略有差异
    spanTop: -0.08,             // 起始 y（归一化，画布上方外）
    spanBottom: 1.08,           // 结束 y（归一化，画布下方外）
  };

  /* 由序号派生的确定性随机数（0–1）：每根雨丝的位置 / 长度 / 节奏固定，刷新不变 */
  function seeded(n) {
    let h = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
    h ^= h >>> 13;
    h = Math.imul(h, 0xc2b2ae35);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  }

  /* 竖向雨丝贴图：纵向自下而上渐隐（下端雨头最亮），横向细亮芯 + 两侧柔光 */
  function streakTexture() {
    const W = 16, H = 256;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const g = c.getContext('2d');
    const vg = g.createLinearGradient(0, 0, 0, H);
    vg.addColorStop(0.00, 'rgba(255,243,216,0)');
    vg.addColorStop(0.45, 'rgba(255,243,216,0.30)');
    vg.addColorStop(0.82, 'rgba(255,248,232,0.85)');
    vg.addColorStop(0.95, 'rgba(255,250,238,1)');
    vg.addColorStop(1.00, 'rgba(255,243,216,0)');
    g.fillStyle = vg;
    g.fillRect(0, 0, W, H);
    g.globalCompositeOperation = 'destination-in';
    const hg = g.createLinearGradient(0, 0, W, 0);
    hg.addColorStop(0.00, 'rgba(0,0,0,0)');
    hg.addColorStop(0.30, 'rgba(0,0,0,0.16)');
    hg.addColorStop(0.44, 'rgba(0,0,0,0.72)');
    hg.addColorStop(0.50, 'rgba(0,0,0,1)');
    hg.addColorStop(0.56, 'rgba(0,0,0,0.72)');
    hg.addColorStop(0.70, 'rgba(0,0,0,0.16)');
    hg.addColorStop(1.00, 'rgba(0,0,0,0)');
    g.fillStyle = hg;
    g.fillRect(0, 0, W, H);
    return PIXI.Texture.from(c);
  }

  LM.RainLineLayer = class RainLineLayer {
    constructor(engine) {
      this.engine = engine;
      this.root = new PIXI.Container();
      this.root.eventMode = 'none';
      this.tex = streakTexture();
      this.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
      this.lines = [];

      const D = LM.CONFIG.design;
      let n = 0;
      R.bands.forEach((band, side) => {
        for (let k = 0; k < R.perSide; k++) {
          const r = (j) => seeded(2000 + n * 137 + j * 19 + 5);
          const len = LM.lerp(R.len[0], R.len[1], r(1));
          // 同侧几根在带内横向错开，避免排成一条竖列
          const slot = (k + 0.5) / R.perSide;
          const x = (band.x0 + (band.x1 - band.x0) * (slot * 0.70 + r(2) * 0.30)) * D.w;
          const s = new PIXI.Sprite(this.tex);
          s.anchor.set(0.5, 0.94);          // 锚点靠下端亮头，长度变化时向下延伸
          s.blendMode = 'add';
          s.tint = R.color;
          s.alpha = 0;
          s.width = R.width;
          s.height = len;
          this.root.addChild(s);
          this.lines.push({
            side, x, s, len,
            peak: LM.lerp(R.alpha[0], R.alpha[1], r(3)),
            dur: LM.lerp(R.fallTime[0], R.fallTime[1], r(4)),
            phase: r(5),                    // 0–1 相位，各根错开
            wobble: LM.lerp(1.5, 3.5, r(6)), // 极轻微横向抖动，幅度很小保持竖直观感
            wobbleSpeed: LM.lerp(0.7, 1.3, r(7)),
          });
          n++;
        }
      });
    }

    update(dt, t) {
      const D = LM.CONFIG.design;
      const still = this.reducedMotion.matches;
      const g = this.engine.params.glow;
      const mo = this.engine.params.motion;
      const span = R.spanBottom - R.spanTop;

      for (const l of this.lines) {
        if (still) {
          // 减少动效：定格在各自中段位置，作为静态细雨线
          const y = (R.spanTop + span * (0.25 + 0.5 * l.phase)) * D.h;
          l.s.position.set(l.x, y);
          l.s.alpha = l.peak * 0.6 * g;
          continue;
        }
        // 相位推进：motion 参数缩放下落速度（不影响周期结构）
        let p = ((t * mo) / l.dur + l.phase) % 1;
        if (p < 0) p += 1;
        const y = (R.spanTop + span * p) * D.h;
        // 极轻微横向摇摆（约 2 设计像素），整体仍是直落
        const dx = Math.sin((t * mo) * l.wobbleSpeed + l.phase * 9) * l.wobble;
        l.s.position.set(l.x + dx, y);
        // 淡入 → 稳定 → 淡出，落出底部前已基本隐去
        const env = Math.min(1, p / 0.12) * Math.min(1, (1 - p) / 0.22);
        l.s.alpha = l.peak * env * g;
      }
    }
  };
})();
