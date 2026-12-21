/* L1 · 教室线稿（按参考线稿重绘：成角透视 + 虚化晕染）：
   画面是一间空教室的室内一角：墙角方柱在偏右处（离镜头最远），
   左墙是一排向墙角透视收小的大窗（上排短窗 + 粗横档 + 高大的主窗格），
   （按用户要求不画窗帘，保留完整的窗格与墙垛）；右墙挂两块黑板（左小右大，
   一直延伸到画面右缘外），黑板之间上方挂一只圆钟，墙下是矮讲台和讲台中央的一张讲桌；
   左下角两条地面长线向墙角汇聚。
   所有线条先画在离屏画布上，再统一做「粉笔虚化 + 两层大范围墨晕 + 不规则浓淡蒙版 + 四周渐隐」，
   整层半透明、压得很轻，藏在歌词后面当氛围背景。 */
(function () {
  const LM = window.LM;

  function rng(seed) {
    let s = (seed >>> 0) || 1;
    return () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  /* 1D 平滑噪声：给每一笔的抖动 / 明暗 / 断笔提供连续随机量 */
  function noise1(r, n) {
    const v = [];
    for (let i = 0; i < n; i++) v.push(r());
    return (x) => {
      const i = Math.floor(x), f = x - i;
      const a = v[Math.max(0, Math.min(n - 1, i))];
      const b = v[Math.max(0, Math.min(n - 1, i + 1))];
      const u = f * f * (3 - 2 * f);
      return a + (b - a) * u;
    };
  }

  // 线稿整体提亮系数：直播间叠加在明亮视频上时，淡化后的粉笔线会被背景吃掉，
  // 统一把每笔的 alpha 放大，再配合更亮的墨色，保证叠加后仍能看清结构。
  const INK_BOOST = 2.2;

  let seedN = 8200;
  const nextSeed = () => (seedN = (seedN * 1664525 + 1013904223) >>> 0);

  /* 画一笔「有虚实的粉笔线」：
     沿路径等距采样，低频噪声控制抖动 / 明暗 / 粗细 / 断笔，
     连续的保留段合并成一条路径描完（线身顺滑，只在断笔处出现自然缺口），
     double 时再加一道略微错位的淡线，模仿草图反复勾线的手感。 */
  function drawSketch(g, pts, o, closed) {
    const r = rng(nextSeed());
    const step = o.seg || 34;
    const full = closed ? pts.concat([pts[0]]) : pts.slice();
    const samples = [];
    for (let i = 0; i < full.length - 1; i++) {
      const a = full[i], b = full[i + 1];
      const L = Math.hypot(b.x - a.x, b.y - a.y);
      const m = Math.max(1, Math.round(L / step));
      for (let k = 0; k < m; k++) {
        const t = k / m;
        samples.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      }
    }
    const last = full[full.length - 1];
    if (!closed) samples.push({ x: last.x, y: last.y });
    const n = samples.length;
    if (n < 2) return;

    const cum = [0];
    for (let i = 1; i < n; i++) cum.push(cum[i - 1] + Math.hypot(samples[i].x - samples[i - 1].x, samples[i].y - samples[i - 1].y));
    let total = cum[n - 1] || 1;
    if (closed) total += Math.hypot(samples[0].x - samples[n - 1].x, samples[0].y - samples[n - 1].y);

    const nJ = noise1(r, 20), nA = noise1(r, 24), nW = noise1(r, 18), nG = noise1(r, 26);
    const jp = samples.map((p, i) => {
      const prev = samples[(i - 1 + n) % n], next = samples[(i + 1) % n];
      const tx = next.x - prev.x, ty = next.y - prev.y;
      const tl = Math.hypot(tx, ty) || 1;
      const nx = -ty / tl, ny = tx / tl;
      const t = cum[i] / total;
      const env = closed ? 1 : Math.pow(Math.max(0, Math.sin(Math.PI * t)), 0.5);
      const off = (nJ(t * 4.0) - 0.5) * 2 * (o.jitter || 0) * env;
      return { x: p.x + nx * off, y: p.y + ny * off, t };
    });

    const passes = o.double ? 2 : 1;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    for (let pass = 0; pass < passes; pass++) {
      const aMul = pass === 0 ? 1 : 0.42;
      const wMul = pass === 0 ? 1 : 0.66;
      const m = closed ? n : n - 1;
      const keep = new Array(m), alphas = new Array(m), widths = new Array(m);
      for (let i = 0; i < m; i++) {
        const a0 = jp[i], a1 = jp[(i + 1) % n];
        const tm = (a0.t + a1.t) / 2;
        keep[i] = nG(tm * 4.1 + pass * 0.47) >= (o.gap || 0);
        let fe = 1;
        if (!closed) {
          const f = o.feather == null ? 0.05 : o.feather;
          fe = Math.max(0, Math.min(1, tm / f) * Math.min(1, (1 - tm) / f));
        }
        alphas[i] = Math.min(0.96, (o.a || 0.3) * INK_BOOST * aMul * (0.58 + 0.42 * nA(tm * 3.4 + pass * 0.5)) * fe);
        widths[i] = (o.w || 4) * wMul * (0.84 + 0.32 * nW(tm * 4.5 + pass * 0.4));
      }
      const shiftAt = (i) => {
        if (pass === 0) return [0, 0];
        const a0 = jp[i], a1 = jp[(i + 1) % n];
        const tm = (a0.t + a1.t) / 2;
        const k = (nG(tm * 3.4 + 0.21) - 0.5) * 2 * 1.8;
        const dx = a1.x - a0.x, dy = a1.y - a0.y;
        const l = Math.hypot(dx, dy) || 1;
        return [-dy / l * k, dx / l * k];
      };
      let i = 0;
      while (i < m) {
        if (!keep[i]) { i++; continue; }
        let j = i;
        while (j + 1 < m && keep[j + 1]) j++;
        let aSum = 0, wSum = 0;
        for (let k = i; k <= j; k++) { aSum += alphas[k]; wSum += widths[k]; }
        const cnt = j - i + 1;
        const alpha = aSum / cnt, width = wSum / cnt;
        if (alpha >= 0.012) {
          g.strokeStyle = 'rgba(' + LM.CONFIG.colors.ink + ',' + alpha.toFixed(3) + ')';
          g.lineWidth = width;
          g.beginPath();
          const s0 = shiftAt(i), p0 = jp[i];
          g.moveTo(p0.x + s0[0], p0.y + s0[1]);
          for (let k = i; k <= j; k++) {
            const sk = shiftAt(k), pk = jp[(k + 1) % n];
            g.lineTo(pk.x + sk[0], pk.y + sk[1]);
          }
          g.stroke();
        }
        i = j + 1;
      }
    }
  }

  /* 不规则晕染蒙版：大块浓淡 + 局部化开 + 四周渐隐（只让 alpha 参与合成） */
  function buildMask(w, h) {
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const g = cv.getContext('2d');
    const r = rng(9123);
    g.fillStyle = 'rgba(0,0,0,0.92)';
    g.fillRect(0, 0, w, h);
    for (let i = 0; i < 26; i++) {
      const cx = r() * w, cy = r() * h, rad = (0.09 + r() * 0.20) * w;
      const a = 0.10 + r() * 0.24;
      const grd = g.createRadialGradient(cx, cy, 0, cx, cy, rad);
      grd.addColorStop(0, 'rgba(0,0,0,' + a.toFixed(3) + ')');
      grd.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = grd;
      g.beginPath(); g.arc(cx, cy, rad, 0, LM.TAU); g.fill();
    }
    g.globalCompositeOperation = 'destination-out';
    for (let i = 0; i < 18; i++) {
      const cx = r() * w, cy = r() * h, rad = (0.06 + r() * 0.15) * w;
      const a = 0.04 + r() * 0.14;
      const grd = g.createRadialGradient(cx, cy, 0, cx, cy, rad);
      grd.addColorStop(0, 'rgba(0,0,0,' + a.toFixed(3) + ')');
      grd.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = grd;
      g.beginPath(); g.arc(cx, cy, rad, 0, LM.TAU); g.fill();
    }
    // 中间加透明：用「圆角矩形柔化带」逐像素衰减 alpha（原先的椭圆在上下方向收得太快，
    // 歌词上方的窗顶/檐口、下方的踢脚与讲台都落在椭圆之外，仍看得很清楚）。
    // 这里覆盖 x≈0.30~0.74、y≈0.06~0.80，边缘约 0.08w 宽渐变，中心最多挖掉 88%。
    g.globalCompositeOperation = 'source-over';
    {
      const img = g.getImageData(0, 0, w, h);
      const d = img.data;
      const cx = w * 0.52, cy = h * 0.43;
      const hx = w * 0.220, hy = h * 0.370;
      const rr = h * 0.16;
      const soft = w * 0.080;
      const cut = 0.88;
      for (let y = 0; y < h; y++) {
        const dy0 = Math.abs(y - cy) - (hy - rr);
        for (let x = 0; x < w; x++) {
          const dx0 = Math.abs(x - cx) - (hx - rr);
          let sd;
          if (dx0 > 0 && dy0 > 0) sd = Math.hypot(dx0, dy0);
          else sd = Math.max(dx0, dy0);
          sd -= rr;
          if (sd >= soft) continue;
          const t = sd <= 0 ? 1 : 1 - sd / soft;
          const k = t * t * (3 - 2 * t);
          const i = (y * w + x) * 4 + 3;
          d[i] = Math.round(d[i] * (1 - cut * k));
        }
      }
      g.putImageData(img, 0, 0);
    }
    // 墙角柔化：方柱与左右檐口、窗框、黑板框都在这里汇聚，线条叠得最密，
    // 单独在墙角一带再退一层 alpha，让它保持“淡线稿”的通透感，不结成实心亮柱。
    g.globalCompositeOperation = 'destination-out';
    {
      const cx = w * 0.622, cy = h * 0.40;
      const rx = w * 0.062, ry = h * 0.38;
      const cg = g.createRadialGradient(cx, cy, 0, cx, cy, 1);
      cg.addColorStop(0.00, 'rgba(0,0,0,0.52)');
      cg.addColorStop(0.50, 'rgba(0,0,0,0.42)');
      cg.addColorStop(0.80, 'rgba(0,0,0,0.16)');
      cg.addColorStop(1.00, 'rgba(0,0,0,0)');
      g.save();
      g.translate(cx, cy);
      g.scale(rx, ry);
      g.translate(-cx, -cy);
      g.fillStyle = cg;
      g.beginPath(); g.arc(cx, cy, 1, 0, LM.TAU); g.fill();
      g.restore();
    }
    // 四周渐隐：线稿向画面边缘溶进蓝色光晕里
    g.globalCompositeOperation = 'destination-in';
    const cx = w / 2, cy = h / 2;
    const vg = g.createRadialGradient(cx, cy, Math.min(w, h) * 0.34, cx, cy, Math.hypot(w, h) * 0.57);
    vg.addColorStop(0.00, 'rgba(0,0,0,1)');
    vg.addColorStop(0.66, 'rgba(0,0,0,0.94)');
    vg.addColorStop(1.00, 'rgba(0,0,0,0.24)');
    g.fillStyle = vg;
    g.fillRect(0, 0, w, h);
    return cv;
  }


  /* 焦点蒙版：返回一张 alpha 蒙版——画面中间歌词区附近为 1（虚化区），
     向外平滑过渡到 0（清晰区），让线稿中间虚、两边实。 */
  function buildFocus(w, h) {
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const g = cv.getContext('2d');
    const mx = w * 0.52, my = h * 0.43;
    const mrx = w * 0.33, mry = h * 0.40;
    const mg = g.createRadialGradient(mx, my, 0, mx, my, 1);
    mg.addColorStop(0.00, 'rgba(0,0,0,1)');
    mg.addColorStop(0.55, 'rgba(0,0,0,1)');
    mg.addColorStop(0.75, 'rgba(0,0,0,0.72)');
    mg.addColorStop(0.90, 'rgba(0,0,0,0.30)');
    mg.addColorStop(1.00, 'rgba(0,0,0,0)');
    g.save();
    g.translate(mx, my);
    g.scale(mrx, mry);
    g.translate(-mx, -my);
    g.fillStyle = mg;
    g.beginPath(); g.arc(mx, my, 1, 0, LM.TAU); g.fill();
    g.restore();
    return cv;
  }

  /* 反相蒙版：白底不透明，挖掉 focus 的透明区（即只在两侧留下 alpha） */
  function invertMask(focus, w, h) {
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const g = cv.getContext('2d');
    g.fillStyle = 'rgba(0,0,0,1)';
    g.fillRect(0, 0, w, h);
    g.globalCompositeOperation = 'destination-out';
    g.drawImage(focus, 0, 0);
    return cv;
  }

  LM.ClassroomLayer = class ClassroomLayer {
    constructor(engine) {
      this.engine = engine;
      this.root = new PIXI.Container();
      this.root.eventMode = 'none';
      this.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

      const D = LM.CONFIG.design;
      const W = D.w, H = D.h;
      const S = 1.5;
      const src = document.createElement('canvas');
      src.width = Math.ceil(W * S);
      src.height = Math.ceil(H * S);
      const g = src.getContext('2d');
      g.scale(S, S);
      this.paint(g, W, H);

      // 把线稿画布合成成「粉笔虚化 + 两层墨晕」的一层（不加任何蒙版）
      const compose = (blurPx) => {
        const cv = document.createElement('canvas');
        cv.width = src.width; cv.height = src.height;
        const cg = cv.getContext('2d');
        cg.filter = 'blur(' + (blurPx * S).toFixed(1) + 'px)';
        cg.globalAlpha = 1.0;
        cg.drawImage(src, 0, 0);
        cg.globalCompositeOperation = 'lighter';
        cg.filter = 'blur(' + (5.0 * S).toFixed(1) + 'px)';
        cg.globalAlpha = 0.58;
        cg.drawImage(src, 0, 0);
        cg.filter = 'blur(' + (13 * S).toFixed(1) + 'px)';
        cg.globalAlpha = 0.42;
        cg.drawImage(src, 0, 0);
        cg.filter = 'none'; cg.globalAlpha = 1;
        return cv;
      };
      const sharp = compose(1.15);       // 两侧清晰
      const blurred = compose(9.0);      // 中间虚化

      const focus = buildFocus(src.width, src.height);   // 中间=虚化区
      const sides = invertMask(focus, src.width, src.height); // 两侧=清晰区

      // 清晰版只保留两侧
      const sharpSide = document.createElement('canvas');
      sharpSide.width = src.width; sharpSide.height = src.height;
      const sg = sharpSide.getContext('2d');
      sg.drawImage(sharp, 0, 0);
      sg.globalCompositeOperation = 'destination-in';
      sg.drawImage(sides, 0, 0);

      // 虚化版只保留中间
      const softMid = document.createElement('canvas');
      softMid.width = src.width; softMid.height = src.height;
      const bg2 = softMid.getContext('2d');
      bg2.drawImage(blurred, 0, 0);
      bg2.globalCompositeOperation = 'destination-in';
      bg2.drawImage(focus, 0, 0);

      const out = document.createElement('canvas');
      out.width = src.width; out.height = src.height;
      const og = out.getContext('2d');
      og.drawImage(sharpSide, 0, 0);
      og.drawImage(softMid, 0, 0);
      // 不规则浓淡 + 四周渐隐
      og.globalCompositeOperation = 'destination-in';
      og.drawImage(buildMask(src.width, src.height), 0, 0);

      this.sprite = new PIXI.Sprite(PIXI.Texture.from(out));
      this.sprite.width = W;
      this.sprite.height = H;
      this.root.addChild(this.sprite);
    }

    paint(g, W, H) {
      const X = (v) => v * W, Y = (v) => v * H;

      /* ── 透视基准 ──
         墙角方柱在 XC≈0.608，柱顶/柱脚 YTC/YBC；左墙所有横向结构线（檐口、窗楣、
         横档、窗台、踢脚、地面线）都汇聚到右侧消失点 VPL，落在视平线 YH 上。
         yc 表示该水平线在墙角处的 y 高度，lineYL(x, yc) 给出它在任意 x 的 y。 */
      const XC = 0.608, YTC = 0.137, YBC = 0.660;
      const YH = 0.435, VPL = 1.52;
      const lineYL = (x, yc) => YH + (yc - YH) * (VPL - x) / (VPL - XC);
      const pL = (x, yc) => ({ x: X(x), y: Y(lineYL(x, yc)) });

      const line = (x0, y0, x1, y1, o) => drawSketch(g, [{ x: X(x0), y: Y(y0) }, { x: X(x1), y: Y(y1) }], o, false);
      const poly = (pts, o, closed) => drawSketch(g, pts.map(p => ({ x: X(p[0]), y: Y(p[1]) })), o, !!closed);
      const ellipse = (cx, cy, rx, ry, o, rot) => {
        const pts = [];
        for (let i = 0; i < 48; i++) {
          const a = i / 48 * LM.TAU;
          const ex = Math.cos(a) * rx, ey = Math.sin(a) * ry;
          const cr = Math.cos(rot || 0), sr = Math.sin(rot || 0);
          pts.push({ x: cx + ex * cr - ey * sr, y: cy + ex * sr + ey * cr });
        }
        drawSketch(g, pts, o, true);
      };
      // 左墙横向 / 竖向（都以墙角处高度 yc 定位，自然带透视）
      const hL = (x0, x1, yc, o) => drawSketch(g, [pL(x0, yc), pL(x1, yc)], o, false);
      const vL = (x, yc0, yc1, o) => drawSketch(g, [pL(x, yc0), pL(x, yc1)], o, false);

      /* ══════════ 左墙：一排大窗 ══════════ */
      // 檐口（三条线脚，向墙角收拢）
      hL(0.16, 0.604, 0.137, { w: 3.6, a: 0.30, gap: 0.05, jitter: 1.0, double: true });
      hL(0.16, 0.604, 0.154, { w: 3.2, a: 0.28, gap: 0.06, jitter: 1.0 });
      hL(0.16, 0.604, 0.170, { w: 2.8, a: 0.24, gap: 0.08, jitter: 1.0 });

      const bays = [
        {
          x0: 0.000, x1: 0.318,
          mull: [0.053, 0.061, 0.075, 0.084, 0.145, 0.203, 0.218, 0.267, 0.306, 0.317],
          frames: [0.053, 0.317],
        },
        {
          x0: 0.412, x1: 0.574,
          mull: [0.412, 0.420, 0.447, 0.453, 0.488, 0.517, 0.523, 0.548, 0.567, 0.573],
          frames: [0.412, 0.573],
        },
      ];
      for (const bay of bays) {
        const x0 = bay.x0, x1 = bay.x1;
        // 窗楣（上框 + 内衬线）
        hL(x0, x1, 0.200, { w: 3.6, a: 0.30, gap: 0.05, jitter: 1.0, double: true });
        hL(x0, x1, 0.213, { w: 2.1, a: 0.20, gap: 0.09, jitter: 0.8 });
        hL(x0, x1, 0.228, { w: 3.0, a: 0.27, gap: 0.06, jitter: 0.9 });
        // 上排短窗里的一道细横档
        hL(x0, x1, 0.262, { w: 2.0, a: 0.19, gap: 0.11, jitter: 0.8 });
        // 中横档（加粗的多道线）
        hL(x0, x1, 0.292, { w: 3.6, a: 0.30, gap: 0.05, jitter: 1.0 });
        hL(x0, x1, 0.302, { w: 2.2, a: 0.21, gap: 0.08, jitter: 0.8 });
        hL(x0, x1, 0.312, { w: 2.2, a: 0.21, gap: 0.08, jitter: 0.8 });
        hL(x0, x1, 0.324, { w: 3.4, a: 0.29, gap: 0.05, jitter: 1.0 });
        // 主窗格两道横档
        hL(x0, x1, 0.384, { w: 2.8, a: 0.25, gap: 0.07, jitter: 0.9 });
        hL(x0, x1, 0.447, { w: 3.0, a: 0.27, gap: 0.06, jitter: 0.9 });
        // 竖梃（窗框立柱贯穿上排短窗与主窗格）
        for (const x of bay.mull) {
          const major = bay.frames.includes(x);
          vL(x, 0.200, 0.500, major
            ? { w: 3.6, a: 0.30, gap: 0.05, jitter: 1.0, double: true }
            : { w: 2.5, a: 0.24, gap: 0.08, jitter: 0.9 });
        }
      }
      // 窗台（三道线，贯通整面墙）+ 踢脚线
      hL(-0.01, 0.602, 0.500, { w: 3.6, a: 0.30, gap: 0.05, jitter: 1.0 });
      hL(-0.01, 0.602, 0.511, { w: 2.6, a: 0.24, gap: 0.07, jitter: 0.9 });
      hL(-0.01, 0.602, 0.524, { w: 3.4, a: 0.28, gap: 0.05, jitter: 1.0 });
      hL(-0.01, 0.602, 0.548, { w: 3.0, a: 0.25, gap: 0.07, jitter: 1.0 });
      // 左下角地面长线（向墙角汇聚）
      hL(-0.01, 0.600, 0.660, { w: 3.0, a: 0.25, gap: 0.07, jitter: 1.1 });
      hL(-0.01, 0.600, 0.676, { w: 2.4, a: 0.20, gap: 0.10, jitter: 1.1 });
      hL(0.16, 0.600, 0.690, { w: 2.0, a: 0.16, gap: 0.16, jitter: 1.0 });

      /* ══════════ 墙角方柱 ══════════ */
      // 柱身压淡：四根竖线在墙角聚成一束，若照常亮度会连成一根“实心白柱”，
      // 这里整体降 alpha / 减细，并由 buildMask 的墙角柔化区再退一层。
      line(0.604, 0.152, 0.604, 0.650, { w: 2.4, a: 0.16, gap: 0.10, jitter: 1.0 });
      line(0.612, 0.135, 0.612, 0.660, { w: 2.8, a: 0.18, gap: 0.09, jitter: 1.0 });
      line(0.631, 0.142, 0.631, 0.664, { w: 2.4, a: 0.16, gap: 0.10, jitter: 1.0 });
      line(0.637, 0.158, 0.637, 0.648, { w: 1.8, a: 0.12, gap: 0.14, jitter: 0.9 });
      // 顶部柱帽 / 底部柱础
      for (const y of [0.135, 0.152, 0.170]) line(0.598, y, 0.640, y, { w: 2.4, a: 0.17, gap: 0.09, jitter: 0.8 });
      for (const y of [0.638, 0.650, 0.662]) line(0.600, y, 0.642, y, { w: 2.4, a: 0.17, gap: 0.09, jitter: 0.8 });

      /* ══════════ 右墙：檐口、黑板、挂钟 ══════════ */
      // 檐口（三条线，向画面右侧抬升）
      line(0.637, 0.137, 1.03, -0.011, { w: 3.6, a: 0.30, gap: 0.05, jitter: 1.0, double: true });
      line(0.637, 0.158, 1.03, 0.036, { w: 3.2, a: 0.28, gap: 0.06, jitter: 1.0 });
      line(0.637, 0.172, 1.03, 0.050, { w: 2.8, a: 0.24, gap: 0.08, jitter: 1.0 });

      // 黑板：外框 + 内框
      const board = (x0, x1, yt0, yt1, yb0, yb1, o) => {
        drawSketch(g, [[x0, yt0], [x1, yt1], [x1, yb1], [x0, yb0]].map(p => ({ x: X(p[0]), y: Y(p[1]) })), o, true);
        const dx = 0.006, dyT = 0.009, dyB = 0.010;
        drawSketch(g, [[x0 + dx, yt0 + dyT], [x1 - dx, yt1 + dyT], [x1 - dx, yb1 - dyB], [x0 + dx, yb0 - dyB]]
          .map(p => ({ x: X(p[0]), y: Y(p[1]) })), { w: 2.0, a: 0.19, gap: 0.11, jitter: 0.8 }, true);
      };
      // 左小右大两块板，右板一直延伸到画面外
      board(0.645, 0.710, 0.297, 0.286, 0.516, 0.519, { w: 3.8, a: 0.30, gap: 0.05, jitter: 0.9, double: true });
      board(0.725, 1.035, 0.283, 0.220, 0.520, 0.541, { w: 4.0, a: 0.31, gap: 0.05, jitter: 0.9, double: true });
      // 大板下沿的粉笔槽
      line(0.721, 0.532, 1.04, 0.554, { w: 2.6, a: 0.24, gap: 0.07, jitter: 0.9, double: true });
      line(0.721, 0.532, 0.721, 0.541, { w: 2.2, a: 0.20, gap: 0.06, jitter: 0.5 });

      // 挂钟（黑板上方偏右）
      {
        const cxp = X(0.833), cyp = Y(0.190);
        const rx = 0.0215 * W, ry = 0.0330 * H;
        ellipse(cxp, cyp, rx, ry, { w: 4.2, a: 0.33, gap: 0.04, jitter: 1.0, double: true });
        ellipse(cxp, cyp, rx * 0.84, ry * 0.84, { w: 2.0, a: 0.21, gap: 0.08, jitter: 0.6 });
        for (let k = 0; k < 12; k++) {
          const a = k * Math.PI / 6;
          const major = (k % 3 === 0);
          const r0 = major ? 0.56 : 0.66, r1 = 0.80;
          drawSketch(g, [
            { x: cxp + Math.sin(a) * rx * r0, y: cyp - Math.cos(a) * ry * r0 },
            { x: cxp + Math.sin(a) * rx * r1, y: cyp - Math.cos(a) * ry * r1 },
          ], { w: major ? 2.4 : 1.7, a: major ? 0.26 : 0.17, gap: 0.04, jitter: 0.3, seg: 14 }, false);
        }
        // 时针 ≈ 10 点，分针 ≈ 2 点
        drawSketch(g, [
          { x: cxp, y: cyp },
          { x: cxp + Math.sin(-Math.PI / 3) * rx * 0.40, y: cyp - Math.cos(-Math.PI / 3) * ry * 0.40 },
        ], { w: 2.8, a: 0.30, gap: 0.04, jitter: 0.4, seg: 18 }, false);
        drawSketch(g, [
          { x: cxp, y: cyp },
          { x: cxp + Math.sin(Math.PI / 4.5) * rx * 0.64, y: cyp - Math.cos(Math.PI / 4.5) * ry * 0.64 },
        ], { w: 2.3, a: 0.30, gap: 0.04, jitter: 0.4, seg: 18 }, false);
      }

      /* ══════════ 右墙下：讲台与讲桌 ══════════ */
      // 墙脚线（方柱到讲台之间的一小段）
      line(0.642, 0.640, 0.692, 0.646, { w: 2.8, a: 0.24, gap: 0.07, jitter: 0.9 });
      // 讲台：低矮的平台，顶面 + 前立面，向画面右下延伸出框
      line(0.692, 0.646, 1.03, 0.704, { w: 3.2, a: 0.27, gap: 0.06, jitter: 1.0 });              // 靠墙后沿
      line(0.676, 0.660, 1.03, 0.730, { w: 3.6, a: 0.30, gap: 0.05, jitter: 1.0, double: true }); // 前沿上棱
      line(0.676, 0.686, 1.03, 0.753, { w: 3.0, a: 0.26, gap: 0.07, jitter: 1.0 });               // 前沿下棱
      line(0.676, 0.660, 0.676, 0.686, { w: 3.2, a: 0.28, gap: 0.05, jitter: 0.8, double: true }); // 左端竖边
      line(0.676, 0.660, 0.692, 0.646, { w: 2.8, a: 0.24, gap: 0.06, jitter: 0.7 });               // 左端斜边

      // 讲桌：薄桌面（四点透视）+ 板厚 + 桌腿
      const dt = [[0.762, 0.529], [0.846, 0.538], [0.862, 0.522], [0.779, 0.514]];
      drawSketch(g, dt.map(p => ({ x: X(p[0]), y: Y(p[1]) })), { w: 3.4, a: 0.29, gap: 0.05, jitter: 0.9, double: true }, true);
      line(0.762, 0.529, 0.762, 0.540, { w: 2.4, a: 0.22, gap: 0.05, jitter: 0.5 });
      line(0.762, 0.540, 0.846, 0.549, { w: 2.6, a: 0.24, gap: 0.05, jitter: 0.7 });
      line(0.846, 0.538, 0.846, 0.549, { w: 2.4, a: 0.22, gap: 0.05, jitter: 0.5 });
      line(0.846, 0.549, 0.862, 0.533, { w: 2.2, a: 0.20, gap: 0.05, jitter: 0.5 });
      // 左前腿、右前腿（各一对双线）、右后腿、中后细腿
      line(0.769, 0.541, 0.769, 0.676, { w: 2.8, a: 0.26, gap: 0.05, jitter: 0.7 });
      line(0.776, 0.542, 0.776, 0.672, { w: 2.2, a: 0.20, gap: 0.07, jitter: 0.6 });
      line(0.832, 0.549, 0.832, 0.686, { w: 2.8, a: 0.26, gap: 0.05, jitter: 0.7 });
      line(0.840, 0.549, 0.840, 0.682, { w: 2.2, a: 0.20, gap: 0.07, jitter: 0.6 });
      line(0.850, 0.532, 0.850, 0.676, { w: 2.4, a: 0.22, gap: 0.06, jitter: 0.6 });
      line(0.807, 0.536, 0.807, 0.660, { w: 2.0, a: 0.16, gap: 0.10, jitter: 0.6 });
      // 桌面下横枨
      line(0.776, 0.556, 0.832, 0.564, { w: 2.2, a: 0.20, gap: 0.06, jitter: 0.6 });
      line(0.840, 0.562, 0.850, 0.547, { w: 2.0, a: 0.18, gap: 0.06, jitter: 0.5 });
    }

    update(dt, t) {
      const g = this.engine.params.glow;
      const breathe = 0.96 + 0.04 * Math.sin(t * 0.9);
      this.root.alpha = LM.clamp(breathe * g, 0, 1);
    }
  };
})();
