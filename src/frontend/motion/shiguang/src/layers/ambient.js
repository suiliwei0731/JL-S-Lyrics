/* L0 · 蓝色光晕：深浅两色分层的软光雾斑。
   深蓝（大团、压在最底）→ 蓝色（中团，主视觉）→ 亮蓝（小团，叠在上面提亮），
   三层叠加形成层次感；每团都只有一条平滑衰减曲线，没有亮芯和硬边圆环。
   每团光的中心都往里收并算上漂移与呼吸放大的余量，整颗光斑始终完整落在窗口内。
   各自缓慢呼吸放大缩小、明暗起伏并漂移（忽略系统“减少动画”设置，保证一直有动）。 */
(function () {
  const LM = window.LM;

  function seeded(n) {
    let h = Math.imul(n ^ 0x85ebca6b, 0xc2b2ae35);
    h ^= h >>> 13;
    h = Math.imul(h, 0x27d4eb2f);
    h ^= h >>> 15;
    return (h >>> 0) / 4294967296;
  }

  LM.AmbientLayer = class AmbientLayer {
    constructor(engine) {
      this.engine = engine;
      this.root = new PIXI.Container();
      this.root.eventMode = 'none';

      // 深蓝：偏靛的大团，铺底做暗部层次（颜色最深、范围最大）
      const deep = LM.radialTexture(256, [
        [0.00, 'rgba(34,64,168,0.52)'],
        [0.16, 'rgba(32,60,162,0.46)'],
        [0.32, 'rgba(29,54,152,0.36)'],
        [0.48, 'rgba(26,48,142,0.25)'],
        [0.64, 'rgba(22,42,132,0.15)'],
        [0.80, 'rgba(19,36,122,0.065)'],
        [0.92, 'rgba(17,32,114,0.020)'],
        [1.00, 'rgba(16,30,110,0)'],
      ]);
      // 蓝色：中性蓝，主视觉（比深蓝亮一档）
      const soft = LM.radialTexture(256, [
        [0.00, 'rgba(92,150,255,0.48)'],
        [0.16, 'rgba(88,144,254,0.42)'],
        [0.32, 'rgba(80,134,252,0.33)'],
        [0.48, 'rgba(70,122,246,0.23)'],
        [0.64, 'rgba(60,110,240,0.14)'],
        [0.80, 'rgba(50,98,232,0.060)'],
        [0.92, 'rgba(44,88,224,0.018)'],
        [1.00, 'rgba(40,82,220,0)'],
      ]);
      // 亮蓝：偏青的提亮层，小团叠在深蓝/蓝之上做高光层次（范围最小、最亮）
      const lite = LM.radialTexture(256, [
        [0.00, 'rgba(168,214,255,0.30)'],
        [0.18, 'rgba(156,204,255,0.26)'],
        [0.36, 'rgba(136,188,254,0.19)'],
        [0.54, 'rgba(116,170,250,0.12)'],
        [0.72, 'rgba(96,150,246,0.055)'],
        [0.88, 'rgba(82,134,240,0.016)'],
        [1.00, 'rgba(72,124,238,0)'],
      ]);

      // x/y 归一化中心；size 直径（设计坐标）；a 峰值强度；amp 缩放呼吸幅度；
      // sp 缩放速度；ph 相位。漂移幅度取 dx<=0.015W / dy<=0.019H。
      // 布局：四角深蓝压底 + 边缘中团蓝色 + 几颗亮蓝小团点缀，中间歌词区留空；
      // 另有 holes 指定的两处局部“暗洞”（见下方遮罩），那两处不放任何光晕。
      const defs = [
        // 深蓝（最底层）
        { tex: deep, x: 0.225, y: 0.365, size: 580, a: 1.0, amp: 0.15, sp: 0.62, ph: 0.4 },
        { tex: deep, x: 0.225, y: 0.640, size: 560, a: 1.0, amp: 0.15, sp: 0.70, ph: 3.6 },
        { tex: deep, x: 0.780, y: 0.360, size: 580, a: 1.0, amp: 0.14, sp: 0.66, ph: 1.9 },
        { tex: deep, x: 0.790, y: 0.640, size: 580, a: 1.0, amp: 0.15, sp: 0.58, ph: 5.2 },
        // 蓝色（中层）
        { tex: soft, x: 0.175, y: 0.295, size: 470, a: 1.0, amp: 0.18, sp: 0.78, ph: 2.0 },
        { tex: soft, x: 0.175, y: 0.710, size: 450, a: 1.0, amp: 0.18, sp: 0.86, ph: 4.3 },
        { tex: soft, x: 0.835, y: 0.300, size: 450, a: 1.0, amp: 0.17, sp: 0.74, ph: 1.3 },
        { tex: soft, x: 0.850, y: 0.515, size: 450, a: 1.0, amp: 0.17, sp: 0.82, ph: 5.1 },
        { tex: soft, x: 0.840, y: 0.720, size: 460, a: 1.0, amp: 0.18, sp: 0.69, ph: 2.8 },
        { tex: soft, x: 0.485, y: 0.765, size: 390, a: 1.0, amp: 0.20, sp: 0.90, ph: 0.9 },
        // 亮蓝（最上层小团）
        { tex: lite, x: 0.285, y: 0.245, size: 290, a: 1.0, amp: 0.22, sp: 1.05, ph: 0.7 },
        { tex: lite, x: 0.265, y: 0.470, size: 260, a: 1.0, amp: 0.24, sp: 1.12, ph: 3.1 },
        { tex: lite, x: 0.815, y: 0.240, size: 290, a: 1.0, amp: 0.22, sp: 0.98, ph: 2.4 },
        { tex: lite, x: 0.790, y: 0.665, size: 260, a: 1.0, amp: 0.24, sp: 1.08, ph: 4.6 },
        { tex: lite, x: 0.320, y: 0.680, size: 260, a: 1.0, amp: 0.24, sp: 1.02, ph: 5.5 },
        { tex: lite, x: 0.760, y: 0.760, size: 270, a: 1.0, amp: 0.20, sp: 0.95, ph: 1.6 },
      ];

      // 两处“暗洞”：用 erase 混合在 lights 渲染组里把光斑擦掉（按预乘 alpha 等比衰减，
      // 透明窗口叠在桌面上时不会出现色边/彩环；之前用 Pixi 遮罩 mask 会出彩环，已弃用）。
      // 半径以设计宽度归一化，中心几乎全擦掉，从中心就开始缓慢回补，过渡拉得很宽。
      const HOLE = [
        { x: 0.242, y: 0.486, r: 0.120 },   // 上行首字左侧
        { x: 0.826, y: 0.540, r: 0.135 },   // 讲台顶沿
      ];
      const holeTex = (() => {
        const S = 256;
        const c = document.createElement('canvas');
        c.width = S; c.height = S;
        const g = c.getContext('2d');
        const gr = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
        gr.addColorStop(0.00, 'rgba(0,0,0,0.975)');
        gr.addColorStop(0.25, 'rgba(0,0,0,0.93)');
        gr.addColorStop(0.45, 'rgba(0,0,0,0.80)');
        gr.addColorStop(0.65, 'rgba(0,0,0,0.56)');
        gr.addColorStop(0.82, 'rgba(0,0,0,0.28)');
        gr.addColorStop(0.93, 'rgba(0,0,0,0.09)');
        gr.addColorStop(1.00, 'rgba(0,0,0,0)');
        g.fillStyle = gr;
        g.fillRect(0, 0, S, S);
        return PIXI.Texture.from(c);
      })();

      const W = LM.CONFIG.design.w, H = LM.CONFIG.design.h;
      this.lights = new PIXI.Container();
      if (this.lights.enableRenderGroup) this.lights.enableRenderGroup();
      this.root.addChild(this.lights);

      this.sources = [];
      defs.forEach((d, i) => {
        const sp = new PIXI.Sprite(d.tex);
        sp.anchor.set(0.5);
        sp.blendMode = 'add';
        sp.position.set(d.x * W, d.y * H);
        sp.alpha = 0;
        this.lights.addChild(sp);
        const j = (k) => seeded(7200 + i * 103 + k * 31) - 0.5;
        this.sources.push({
          sp, d,
          dx: j(1) * 0.030 * W, dy: j(2) * 0.038 * H,       // 漂移幅度（设计坐标）
          sx: 0.34 + seeded(7300 + i * 41) * 0.24,
          sy: 0.32 + seeded(7400 + i * 43) * 0.24,
          s2: 0.72 + seeded(7500 + i * 47) * 0.46,          // 明暗呼吸速度（与大小呼吸错开）
          p2: seeded(7600 + i * 53) * LM.TAU,
        });
      });

      // 擦除精灵放在所有光斑之后（同一渲染组内按顺序绘制），把两处暗洞擦出来
      for (const h of HOLE) {
        const er = new PIXI.Sprite(holeTex);
        er.anchor.set(0.5);
        er.blendMode = 'erase';
        er.position.set(h.x * W, h.y * H);
        er.width = er.height = h.r * 2 * W;
        this.lights.addChild(er);
      }
    }

    update(dt, t) {
      const g = this.engine.params.glow;
      const W = LM.CONFIG.design.w, H = LM.CONFIG.design.h;
      for (const s of this.sources) {
        const d = s.d;
        s.sp.position.set(
          d.x * W + Math.sin(t * s.sx + d.ph) * s.dx,
          d.y * H + Math.sin(t * s.sy + d.ph * 1.4) * s.dy
        );
        // 大小呼吸：直径在 size ± amp 之间缓慢起伏
        const sz = d.size * (1 + d.amp * Math.sin(t * d.sp + d.ph * 0.7));
        s.sp.width = sz; s.sp.height = sz;
        // 明暗呼吸：与大小不同相，避免机械地一胀一缩
        s.sp.alpha = d.a * (0.82 + 0.18 * Math.sin(t * s.s2 + s.p2)) * g;
      }
    }
  };
})();
