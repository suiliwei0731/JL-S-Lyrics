/* 通用数学 / 曲线 / 贴图工具 */
(function () {
  const LM = (window.LM = window.LM || {});

  LM.TAU = Math.PI * 2;
  LM.GLYPH_DPR = 2;   // 字形贴图内部超采样倍率

  LM.rand = (a, b) => a + Math.random() * (b - a);
  LM.lerp = (a, b, t) => a + (b - a) * t;
  LM.clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  LM.easeOut = (t) => 1 - Math.pow(1 - t, 3);
  LM.easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

  /* Catmull-Rom 样条：过锚点生成平滑折线（等价于分段三次贝塞尔） */
  LM.spline = function (pts, per) {
    per = per || 24;
    const out = [], n = pts.length;
    for (let i = 0; i < n - 1; i++) {
      const p0 = pts[i - 1] || pts[i];
      const p1 = pts[i];
      const p2 = pts[i + 1];
      const p3 = pts[i + 2] || pts[i + 1];
      for (let s = 0; s < per; s++) {
        const t = s / per, t2 = t * t, t3 = t2 * t;
        out.push({
          x: 0.5 * ((2 * p1.x) + (-p0.x + p2.x) * t + (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 + (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3),
          y: 0.5 * ((2 * p1.y) + (-p0.y + p2.y) * t + (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 + (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3),
        });
      }
    }
    out.push(pts[n - 1]);
    return out;
  };

  /* 按弧长参数化折线，便于「沿曲线匀速运动」 */
  LM.measure = function (pts) {
    const cum = [0];
    for (let i = 1; i < pts.length; i++) {
      cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
    }
    return { pts, cum, total: cum[cum.length - 1] };
  };

  /* 取弧长 s 处的坐标与切线 */
  LM.at = function (m, s) {
    const { pts, cum, total } = m;
    s = LM.clamp(s, 0, total);
    let lo = 0, hi = cum.length - 1;
    while (lo < hi - 1) { const mid = (lo + hi) >> 1; if (cum[mid] <= s) lo = mid; else hi = mid; }
    const seg = (cum[hi] - cum[lo]) || 1;
    const t = (s - cum[lo]) / seg;
    const a = pts[lo], b = pts[hi];
    return { x: LM.lerp(a.x, b.x, t), y: LM.lerp(a.y, b.y, t), tx: b.x - a.x, ty: b.y - a.y };
  };

  /* 径向柔光贴图 */
  LM.radialTexture = function (size, stops) {
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const g = c.getContext('2d');
    const grd = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    for (const st of stops) grd.addColorStop(st[0], st[1]);
    g.fillStyle = grd;
    g.fillRect(0, 0, size, size);
    return PIXI.Texture.from(c);
  };

  /* 柔性光点贴图（粒子用） */
  LM.dotTexture = function (size, color) {
    return LM.radialTexture(size, [
      [0, color.replace(/[\d.]+\)$/, '1)')],
      [0.35, color],
      [1, color.replace(/[\d.]+\)$/, '0)')],
    ]);
  };

  /* 字形贴图（音符 / 谱号）：渲染 Unicode 音乐符号，可选模糊做辉光层 */
  LM.glyphTexture = function (ch, fontSize, family, color, blurPx) {
    const dpr = LM.GLYPH_DPR;
    const mctx = document.createElement('canvas').getContext('2d');
    const font = fontSize + 'px ' + family;
    mctx.font = font;
    const tw = Math.max(fontSize * 0.4, Math.ceil(mctx.measureText(ch).width));
    const th = Math.ceil(fontSize * 1.35);
    const pad = Math.ceil(fontSize * 0.32 + (blurPx || 0) * 1.8);
    const W = tw + pad * 2, H = th + pad * 2;
    const c = document.createElement('canvas');
    c.width = Math.ceil(W * dpr); c.height = Math.ceil(H * dpr);
    const g = c.getContext('2d');
    g.scale(dpr, dpr);
    g.font = font; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = color;
    if (blurPx > 0) g.filter = 'blur(' + blurPx + 'px)';
    g.fillText(ch, W / 2, H / 2);
    return { tex: PIXI.Texture.from(c), w: W, h: H };
  };

  /* 文本贴图：整句渲染到离屏画布（同一排版函数保证辉光层与主体层严格对齐） */
  LM.textTexture = function (text, family, size, weight, color, blurPx) {
    const dpr = 2;
    const mctx = document.createElement('canvas').getContext('2d');
    const font = weight + ' ' + size + 'px ' + family;
    mctx.font = font;
    const tw = Math.max(1, Math.ceil(mctx.measureText(text).width));
    const th = Math.ceil(size * 1.32);
    const pad = Math.ceil(size * 0.30 + (blurPx || 0) * 1.8);
    const W = tw + pad * 2, H = th + pad * 2;
    const c = document.createElement('canvas');
    c.width = Math.ceil(W * dpr); c.height = Math.ceil(H * dpr);
    const g = c.getContext('2d');
    g.scale(dpr, dpr);
    g.font = font; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = color;
    if (blurPx > 0) g.filter = 'blur(' + blurPx + 'px)';
    g.fillText(text, W / 2, H / 2);
    if (blurPx > 0) {
      // 画布模糊会在整张贴图的透明区域留下 alpha≈1 的底噪，叠加混合时会被放大成
      // 一个淡淡的矩形色块；把极低 alpha 的像素清零，只保留真实字形光晕。
      const img = g.getImageData(0, 0, c.width, c.height);
      const d = img.data;
      for (let i = 3; i < d.length; i += 4) {
        if (d[i] < 8) { d[i - 3] = 0; d[i - 2] = 0; d[i - 1] = 0; d[i] = 0; }
      }
      g.putImageData(img, 0, 0);
    }
    return { tex: PIXI.Texture.from(c), w: W, h: H, textW: tw };
  };

  /* 测量文本宽度（用于歌词自适应字号） */
  LM.measureText = function (text, family, size, weight) {
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.font = (weight || 700) + ' ' + size + 'px ' + family;
    return ctx.measureText(text).width;
  };

  /* 水平渐隐蒙版：中间不透明，左右两端渐隐为透明。
     用于五线谱 / 音符 / 谱号图层，让曲线两端柔和消失，避免硬切。
     fade 是每端渐隐带占画布宽度的比例。 */
  LM.horizontalFadeTexture = function (w, h, fade) {
    const c = document.createElement('canvas');
    c.width = w; c.height = 1;
    const g = c.getContext('2d');
    const gradient = g.createLinearGradient(0, 0, w, 0);
    const anchors = LM.CONFIG.staffAnchors;
    gradient.addColorStop(anchors[0].x, 'transparent');
    gradient.addColorStop(anchors[0].x + fade, 'white');
    gradient.addColorStop(anchors[anchors.length - 1].x - fade, 'white');
    gradient.addColorStop(anchors[anchors.length - 1].x, 'transparent');
    g.fillStyle = gradient;
    g.fillRect(0, 0, w, 1);

    return PIXI.Texture.from(c);
  };

  /* 四边渐隐蒙版：中心不透明，向四边逐渐透明，消除窗口矩形边缘的硬切感。
     fade 是渐隐带宽度（像素），四角自然比单边更透明。 */
  LM.edgeFadeTexture = function (w, h, fade) {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const g = c.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, w, h);

    const top = g.createLinearGradient(0, 0, 0, fade);
    top.addColorStop(0, 'rgba(255,255,255,0)');
    top.addColorStop(1, 'rgba(255,255,255,1)');
    g.fillStyle = top; g.fillRect(0, 0, w, fade);

    const bot = g.createLinearGradient(0, h - fade, 0, h);
    bot.addColorStop(0, 'rgba(255,255,255,1)');
    bot.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = bot; g.fillRect(0, h - fade, w, fade);

    const left = g.createLinearGradient(0, 0, fade, 0);
    left.addColorStop(0, 'rgba(255,255,255,0)');
    left.addColorStop(1, 'rgba(255,255,255,1)');
    g.fillStyle = left; g.fillRect(0, 0, fade, h);

    const right = g.createLinearGradient(w - fade, 0, w, 0);
    right.addColorStop(0, 'rgba(255,255,255,1)');
    right.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = right; g.fillRect(w - fade, 0, fade, h);

    return PIXI.Texture.from(c);
  };
})();
