/* L2 · 音乐轨迹：多条错位曲线作为五线谱，叠加从左向右流动的流光 */
(function () {
  const LM = window.LM;

  LM.StaffLayer = class StaffLayer {
    constructor(engine) {
      this.engine = engine;
      this.root = new PIXI.Container();
      this.root.eventMode = 'none';

      this.base = new PIXI.Sprite(this.baseTexture());
      this.base.blendMode = 'add';
      this.root.addChild(this.base);

      this.flow = new PIXI.Graphics();
      this.flow.blendMode = 'add';
      this.root.addChild(this.flow);

      // 每条曲线布置若干流动光包
      this.packets = [];
      engine.curves.forEach((c, i) => {
        for (let k = 0; k < 2; k++) {
          this.packets.push({ c, s: (c.total * (k / 2 + i * 0.17)) % c.total, len: 520 + i * 60 });
        }
      });
    }

    /* 静态底谱：一次绘制，多档线宽叠加形成辉光层次（不逐帧重画） */
    baseTexture() {
      const { design, staffAnchors, colors } = LM.CONFIG;
      const canvas = document.createElement('canvas');
      canvas.width = design.w; canvas.height = design.h;
      const g = canvas.getContext('2d');
      const left = staffAnchors[0].x, right = staffAnchors[staffAnchors.length - 1].x;
      const ink = '#' + colors.staff.toString(16).padStart(6, '0');
      const sharp = g.createLinearGradient(0, 0, design.w, 0);
      const soft = g.createLinearGradient(0, 0, design.w, 0);
      for (const [x, center] of [[left, false], [left + 0.12, true],
                                [right - 0.12, true], [right, false]]) {
        sharp.addColorStop(x, center ? ink : 'transparent');
        soft.addColorStop(x, center ? 'transparent' : ink);
      }
      g.globalCompositeOperation = 'lighter';
      g.lineCap = g.lineJoin = 'round';
      for (const c of this.engine.curves) {
        const pts = c.m.pts;
        const passes = [
          { w: c.width * 7.0, a: 0.032 },
          { w: c.width * 3.6, a: 0.070 },
          { w: c.width * 1.8, a: 0.160 },
          { w: c.width * 0.75, a: 0.620 },
        ];
        const path = new Path2D();
        path.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) path.lineTo(pts[i].x, pts[i].y);
        for (const [style, filter] of [[sharp, 'none'], [soft, 'blur(7px)']]) {
          g.strokeStyle = style;
          g.filter = filter;
          for (const p of passes) {
            g.lineWidth = p.w;
            g.globalAlpha = p.a * c.alpha;
            g.stroke(path);
          }
        }
      }
      return PIXI.Texture.from(canvas);
    }

    update(dt, t) {
      const sp = this.engine.params.speed;
      const g = this.flow;
      g.clear();
      const col = LM.CONFIG.colors.staff;

      for (const f of this.packets) {
        f.s += f.c.speed * sp * dt;
        if (f.s > f.c.total + f.len + 200) f.s = -f.len - Math.random() * 300;

        const m = f.c.m;
        const seg = 24;
        for (let k = 0; k < seg; k++) {
          const s0 = f.s - f.len * (k / seg);
          const s1 = f.s - f.len * ((k + 1) / seg);
          if (s1 < 0 || s0 > m.total) continue;
          const a = LM.at(m, s0), b = LM.at(m, s1);
          const falloff = Math.pow(1 - k / seg, 2.1);
          g.moveTo(a.x, a.y);
          g.lineTo(b.x, b.y);
          g.stroke({ width: f.c.width * (1.2 + 2.4 * falloff), color: 0xfff2cf, alpha: 0.13 * falloff, cap: 'round' });
        }

        if (f.s >= 0 && f.s <= m.total) {
          const p = LM.at(m, f.s);
          g.circle(p.x, p.y, 10); g.fill({ color: col, alpha: 0.20 });
          g.circle(p.x, p.y, 3.4); g.fill({ color: 0xffffff, alpha: 0.85 });
        }
      }

      this.root.alpha = (0.90 + 0.10 * Math.sin(t * 0.55)) * LM.CONFIG.counts.staffCurves / 5;
    }
  };
})();
