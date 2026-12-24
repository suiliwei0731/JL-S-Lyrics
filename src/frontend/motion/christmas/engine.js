/* engine.js 圣诞 · 渲染引擎（纯 Canvas 2D）
 * 图层（自下而上）：粒子曲线 → 金色散景/微尘 → 雪花 → 音符+圣诞帽 → 星星 → 歌词。
 * 时间基准：环境动画用本地 rAF 时钟（暂停时仍缓慢摆动/旋转/呼吸）；
 *          歌词进度与逐字推进只读 SDK 时钟 clock.position()，不建第二套播放时钟。 */
(function () {
  'use strict';

  const T = window.CD_THEME;
  const TAU = Math.PI * 2;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const smooth = x => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); };

  // 固定种子随机：只在初始化时撒粒子，帧内不再取随机
  function rng(seed) {
    let s = seed >>> 0;
    return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
  }

  /* ── 曲线：Catmull-Rom 加密成折线，并建立弧长查点表 ── */
  function buildCurve(pts) {
    const P = [pts[0]].concat(pts, [pts[pts.length - 1]]);
    const dense = [];
    const steps = 16;
    for (let i = 0; i + 3 < P.length; i++) {
      const p0 = P[i], p1 = P[i + 1], p2 = P[i + 2], p3 = P[i + 3];
      for (let j = 0; j < steps; j++) {
        const t = j / steps, t2 = t * t, t3 = t2 * t;
        dense.push([
          0.5 * ((2 * p1[0]) + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
          0.5 * ((2 * p1[1]) + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3),
        ]);
      }
    }
    dense.push(pts[pts.length - 1]);
    const cum = [0];
    for (let i = 1; i < dense.length; i++) {
      cum.push(cum[i - 1] + Math.hypot(dense[i][0] - dense[i - 1][0], dense[i][1] - dense[i - 1][1]));
    }
    const total = cum[cum.length - 1] || 1;
    const path = new Path2D();
    dense.forEach((p, i) => (i ? path.lineTo(p[0], p[1]) : path.moveTo(p[0], p[1])));
    return { dense, cum, total, path };
  }

  // 按弧长比例 s(0..1) 取点与法线
  function curveAt(cv, s) {
    const target = clamp(s, 0, 1) * cv.total;
    const cum = cv.cum;
    let lo = 0, hi = cum.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (cum[mid] <= target) lo = mid; else hi = mid;
    }
    const a = cv.dense[lo], b = cv.dense[hi];
    const seg = cum[hi] - cum[lo] || 1;
    const k = clamp((target - cum[lo]) / seg, 0, 1);
    const tx = b[0] - a[0], ty = b[1] - a[1];
    const len = Math.hypot(tx, ty) || 1;
    return {
      x: a[0] + tx * k, y: a[1] + ty * k,
      nx: -ty / len, ny: tx / len,
    };
  }

  // 曲线的一段子路径（沿弧长 s0..s1），用于流动亮段
  function subPath(cv, s0, s1) {
    const p = new Path2D();
    const a = clamp(s0, 0, 1) * cv.total, b = clamp(s1, 0, 1) * cv.total;
    if (b <= a) return p;
    let started = false;
    for (let i = 0; i < cv.dense.length; i++) {
      const c = cv.cum[i];
      if (c < a) continue;
      if (c > b) break;
      const q = cv.dense[i];
      if (!started) { p.moveTo(q[0], q[1]); started = true; } else p.lineTo(q[0], q[1]);
    }
    return p;
  }

  /* ── 静态几何：音符、圣诞帽（Path2D 在初始化时建好，帧内只填色） ── */
  function notePath(N) {
    const p = new Path2D();
    for (const h of N.heads) p.ellipse(h.x, h.y, h.rx, h.ry, h.rot, 0, TAU);
    for (const poly of N.stems) {
      p.moveTo(poly[0][0], poly[0][1]);
      for (let i = 1; i < poly.length; i++) p.lineTo(poly[i][0], poly[i][1]);
      p.closePath();
    }
    const bm = N.beam;
    p.moveTo(bm[0][0], bm[0][1]);
    for (let i = 1; i < bm.length; i++) p.lineTo(bm[i][0], bm[i][1]);
    p.closePath();
    return p;
  }

  function trimPath(H) {
    const p = new Path2D();
    for (const [x, y, r] of H.trim) {
      p.moveTo(x + r, y);
      p.arc(x, y, r, 0, TAU);
    }
    return p;
  }

  function pomPath(H) {
    const p = new Path2D();
    const c = H.pom;
    p.ellipse(c[0], c[1], H.pomRx, H.pomRy, 0, 0, TAU);
    for (const [dx, dy, r] of H.pomBumps) {
      p.moveTo(c[0] + dx + r, c[1] + dy);
      p.arc(c[0] + dx, c[1] + dy, r, 0, TAU);
    }
    return p;
  }

  /* ── 绘制：双光晕 ── */
  function drawHalos(g, t) {
    const HS = T.halos;
    if (!HS || !HS.length) return;
    g.save();
    g.globalCompositeOperation = 'lighter';
    for (const h of HS) {
      const phase = (h.phase || 0);
      const amp = h.pulseAmp || 0;
      const sp = h.pulseSpeed || 1;
      const wave = Math.sin(t * sp + phase);
      const k = 1 + amp * wave;
      const rx = (h.rx != null ? h.rx : h.r) * k;
      const ry = (h.ry != null ? h.ry : h.r) * k;
      const a = h.alpha * (0.86 + 0.14 * wave);
      // 在单位圆内建渐变再非均匀缩放到椭圆，保证光晕也是椭圆
      g.save();
      g.translate(h.x, h.y);
      g.scale(rx, ry);
      const rg = g.createRadialGradient(0, 0, 0, 0, 0, 1);
      rg.addColorStop(0, 'rgba(255,242,208,' + (a * 0.95) + ')');
      rg.addColorStop(0.32, 'rgba(255,214,146,' + (a * 0.58) + ')');
      rg.addColorStop(0.68, 'rgba(255,168,78,' + (a * 0.22) + ')');
      rg.addColorStop(1, 'rgba(255,140,50,0)');
      g.fillStyle = rg;
      g.beginPath();
      g.arc(0, 0, 1, 0, Math.PI * 2);
      g.fill();
      g.restore();
    }
    g.restore();
  }

  /* ── 绘制：粒子曲线 ── */
  // 两端收尖的线带：沿弧长取点，按宽度函数往法线两侧偏移后闭合成填充路径
  function ribbonPath(cv, halfAt) {
    const N = 140;
    const up = [], dn = [];
    for (let i = 0; i <= N; i++) {
      const s = i / N;
      const q = curveAt(cv, s);
      const w = halfAt(s);
      up.push([q.x + q.nx * w, q.y + q.ny * w]);
      dn.push([q.x - q.nx * w, q.y - q.ny * w]);
    }
    const p = new Path2D();
    p.moveTo(up[0][0], up[0][1]);
    for (let i = 1; i < up.length; i++) p.lineTo(up[i][0], up[i][1]);
    for (let i = dn.length - 1; i >= 0; i--) p.lineTo(dn[i][0], dn[i][1]);
    p.closePath();
    return p;
  }

  function drawParticleLine(g, cv, parts, t, rib) {
    const L = T.line;
    const P = L.particles;
    const x0 = L.pts[0][0], x1 = L.pts[L.pts.length - 1][0];
    g.save();
    g.globalCompositeOperation = 'lighter';
    g.lineCap = 'round';
    g.lineJoin = 'round';

    // 外发光（橙）：同样两端收尖，与字身相邻处留出暖雾
    let gr = g.createLinearGradient(x0, 0, x1, 0);
    gr.addColorStop(0, 'rgba(255,150,54,0)');
    gr.addColorStop(0.10, 'rgba(255,150,54,0.42)');
    gr.addColorStop(0.45, L.glow);
    gr.addColorStop(0.85, 'rgba(255,150,54,0.45)');
    gr.addColorStop(1, 'rgba(255,150,54,0.35)');
    g.fillStyle = gr;
    g.shadowColor = L.glow;
    g.shadowBlur = L.glowBlur;
    g.fill(rib.glow);
    g.shadowBlur = 0;

    // 金色线芯（中间粗、两端细）
    let cg = g.createLinearGradient(x0, 0, x1, 0);
    for (const [p, c] of L.core) cg.addColorStop(p, c);
    g.fillStyle = cg;
    g.fill(rib.core);

    // 亮芯高光
    let hg = g.createLinearGradient(x0, 0, x1, 0);
    hg.addColorStop(0, 'rgba(255,250,232,0)');
    hg.addColorStop(0.14, L.hi);
    hg.addColorStop(0.85, 'rgba(255,250,232,0.75)');
    hg.addColorStop(1, 'rgba(255,250,232,0.15)');
    g.fillStyle = hg;
    g.fill(rib.hi);

    // 沿线游走的亮段（可多段）
    const plist = Array.isArray(L.pulses) ? L.pulses : (L.pulse ? [L.pulse] : []);
    if (t > 0) {
      for (const pu of plist) {
        const s0 = ((t * pu.speed) % 1 + 1) % 1;
        const s1 = s0 + pu.len;
        g.strokeStyle = pu.color;
        g.lineWidth = pu.width;
        g.stroke(subPath(cv, s0, Math.min(s1, 1)));
        if (s1 > 1) g.stroke(subPath(cv, 0, s1 - 1));
      }
    }

    // 沿线漂流 + 闪烁的小粒子
    for (const p of parts) {
      const s = ((p.s0 + t * p.drift) % 1 + 1) % 1;
      const q = curveAt(cv, s);
      const px = q.x + q.nx * p.off, py = q.y + q.ny * p.off;
      const tw = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(t * p.freq + p.phase));
      const al = P.alpha * tw;
      const rr = p.r * (0.8 + 0.4 * tw) * P.glow;
      const rg = g.createRadialGradient(px, py, 0, px, py, rr);
      rg.addColorStop(0, 'rgba(255,246,220,' + al.toFixed(3) + ')');
      rg.addColorStop(0.4, 'rgba(255,214,140,' + (al * 0.6).toFixed(3) + ')');
      rg.addColorStop(1, 'rgba(255,180,80,0)');
      g.fillStyle = rg;
      g.beginPath();
      g.arc(px, py, rr, 0, TAU);
      g.fill();
    }
    g.restore();
  }

  function glowDot(g, x, y, r, alpha) {
    const R = r * 1.7;
    const rg = g.createRadialGradient(x, y, 0, x, y, R);
    rg.addColorStop(0, 'rgba(255,244,216,' + alpha.toFixed(3) + ')');
    rg.addColorStop(0.42, 'rgba(255,236,196,' + (alpha * 0.98).toFixed(3) + ')');
    rg.addColorStop(0.66, 'rgba(255,214,150,' + (alpha * 0.50).toFixed(3) + ')');
    rg.addColorStop(1, 'rgba(255,186,96,0)');
    g.fillStyle = rg;
    g.beginPath();
    g.arc(x, y, R, 0, TAU);
    g.fill();
  }

  function drawDots(g, t) {
    const P = T.dotPulse;
    g.save();
    g.globalCompositeOperation = 'lighter';
    for (const [x, y, r, ph] of T.dots) {
      const k = 1 + P.amp * Math.sin(t * P.speed + ph);
      glowDot(g, x, y, r * k, P.base + P.amp * Math.sin(t * P.speed * 1.3 + ph));
    }
    g.restore();
  }

  function drawDust(g, dust, t) {
    g.save();
    g.globalCompositeOperation = 'lighter';
    for (const d of dust) {
      const tw = 0.4 + 0.6 * (0.5 + 0.5 * Math.sin(t * d.freq + d.phase));
      const y = d.y + Math.sin(t * 0.55 + d.float) * 1.6;
      glowDot(g, d.x, y, d.r * (0.8 + 0.4 * tw), T.dust.alpha * tw);
    }
    g.restore();
  }

  /* ── 绘制：雪花（慢旋转） ── */
  function drawSnowflake(g, sf, t) {
    const S = T.snow;
    const R = sf.r;
    const lw = Math.max(1, R * S.lineK * 1.25);
    g.save();
    g.translate(sf.x, sf.y);
    g.rotate(sf.rot + sf.speed * t);
    g.globalAlpha = S.alpha;
    g.strokeStyle = S.color;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.lineWidth = lw;
    g.shadowColor = S.glow;
    g.shadowBlur = S.glowBlur;
    g.beginPath();
    for (let k = 0; k < 6; k++) {
      const a = k * Math.PI / 3;
      const ca = Math.cos(a), sa = Math.sin(a);
      g.moveTo(0, 0);
      g.lineTo(R * ca, R * sa);
      // 两道 V 形侧枝
      for (const br of [[0.42, 0.30], [0.68, 0.22]]) {
        const bx = R * br[0] * ca, by = R * br[0] * sa;
        const len = R * br[1];
        for (const sgn of [-1, 1]) {
          const aa = a + sgn * 0.96;
          g.moveTo(bx, by);
          g.lineTo(bx + len * Math.cos(aa), by + len * Math.sin(aa));
        }
      }
    }
    g.stroke();
    g.shadowBlur = 0;
    // 中心小晶核
    g.fillStyle = S.color;
    g.beginPath();
    g.arc(0, 0, R * 0.11, 0, TAU);
    g.fill();
    g.restore();
  }

  /* ── 绘制：音符 + 圣诞帽（整体左右摆） ── */
  function drawNoteHat(g, geo, t) {
    const N = T.note, H = T.hat;
    const sw = N.sway;
    const ang = sw.amp * Math.sin(t * sw.speed);
    const dx = sw.shift * Math.sin(t * sw.speed + 0.35);
    g.save();
    g.translate(N.pivot[0] + dx, N.pivot[1]);
    g.rotate(ang);
    g.translate(-N.pivot[0], -N.pivot[1]);

    // 1) 红色帽身：底色渐变 + 裁剪内暗面/高光（无硬边）
    g.save();
    g.shadowColor = 'rgba(90,10,20,0.38)';
    g.shadowBlur = 5;
    const rgd = g.createLinearGradient(H.redGrad[0], H.redGrad[1], H.redGrad[2], H.redGrad[3]);
    for (const [p, c] of H.redFill) rgd.addColorStop(p, c);
    g.fillStyle = rgd;
    g.fill(geo.red);
    g.shadowBlur = 0;
    g.save();
    g.clip(geo.red);
    const sg = g.createLinearGradient(H.shade[0], H.shade[1], H.shade[2], H.shade[3]);
    sg.addColorStop(0, 'rgba(110,4,16,0)');
    sg.addColorStop(1, H.shadeCol);
    g.fillStyle = sg;
    g.fillRect(64, 120, 76, 66);
    const hg = g.createRadialGradient(H.hiCenter[0], H.hiCenter[1], 1, H.hiCenter[0], H.hiCenter[1], H.hiR);
    hg.addColorStop(0, H.hiColor);
    hg.addColorStop(1, 'rgba(255,130,110,0)');
    g.fillStyle = hg;
    g.fillRect(64, 120, 76, 66);
    // 折痕：暗褶（左下） + 亮脊（右上），都在帽身裁剪内
    const cr = H.crease;
    g.strokeStyle = H.creaseDark;
    g.lineWidth = H.creaseW;
    g.lineCap = 'round';
    g.beginPath();
    g.moveTo(cr[0], cr[1]);
    g.bezierCurveTo(cr[2], cr[3], cr[4], cr[5], cr[6], cr[7]);
    g.stroke();
    const rd = H.ridge;
    g.strokeStyle = H.ridgeCol;
    g.lineWidth = H.ridgeW;
    g.beginPath();
    g.moveTo(rd[0], rd[1]);
    g.bezierCurveTo(rd[2], rd[3], rd[4], rd[5], rd[6], rd[7]);
    g.stroke();
    g.restore();
    g.restore();

    // 2) 金色音符（连体轮廓一次填色，保证外发光只绕外沿）
    g.save();
    const ng = g.createLinearGradient(0, N.gradTop, 0, N.gradBot);
    for (const [p, c] of N.fill) ng.addColorStop(p, c);
    g.shadowColor = N.glow;
    g.shadowBlur = N.glowBlur;
    g.fillStyle = ng;
    g.fill(geo.note);
    g.restore();

    // 3) 白色毛绒帽檐（压在帽身与音符顶部之上）
    g.save();
    const tg = g.createLinearGradient(0, H.trimGrad[0], 0, H.trimGrad[1]);
    for (const [p, c] of H.trimFill) tg.addColorStop(p, c);
    g.shadowColor = H.trimShadow;
    g.shadowBlur = H.trimBlur || 3;
    g.fillStyle = tg;
    g.fill(geo.trim);
    g.restore();

    // 4) 绒球
    g.save();
    const pg = g.createRadialGradient(H.pomGrad[0], H.pomGrad[1], 1, H.pomGrad[0] + 4, H.pomGrad[1] + 4, H.pomGrad[2]);
    for (const [p, c] of H.pomFill) pg.addColorStop(p, c);
    g.shadowColor = H.pomShadow || 'rgba(70,40,36,0.4)';
    g.shadowBlur = H.pomShadowBlur || 5;
    g.fillStyle = pg;
    g.fill(geo.pom);
    g.restore();

    g.restore();
  }

  /* ── 绘制：星星（大小呼吸 + 光晕） ── */
  function drawStar(g, t) {
    const S = T.star;
    const sc = 1 + S.pulseAmp * Math.sin(t * S.pulseSpeed + S.pulsePhase);
    const R = S.r * sc;
    g.save();
    g.translate(S.x, S.y);
    g.globalCompositeOperation = 'lighter';
    const hg = g.createRadialGradient(0, 0, 0, 0, 0, R * S.haloR);
    hg.addColorStop(0, S.halo);
    hg.addColorStop(1, 'rgba(255,150,50,0)');
    g.fillStyle = hg;
    g.beginPath();
    g.arc(0, 0, R * S.haloR, 0, TAU);
    g.fill();
    g.globalCompositeOperation = 'source-over';
    g.rotate(S.rot);
    const p = new Path2D();
    for (let i = 0; i < 10; i++) {
      const a = -Math.PI / 2 + i * Math.PI / 5;
      const rr = (i % 2 === 0) ? R : R * S.innerK;
      const x = Math.cos(a) * rr, y = Math.sin(a) * rr;
      if (i) p.lineTo(x, y); else p.moveTo(x, y);
    }
    p.closePath();
    const fg = g.createRadialGradient(-R * 0.18, -R * 0.22, R * 0.05, 0, 0, R * 1.05);
    for (const [st, c] of S.fill) fg.addColorStop(st, c);
    g.shadowColor = S.glow;
    g.shadowBlur = S.glowBlur;
    g.fillStyle = fg;
    g.fill(p);
    g.restore();
  }

  /* ── 歌词：单行、逐字时间（有 words 用 words，否则整句均摊）、KTV 金色填充 ── */
  const spriteCache = new Map();

  function setupGlyph(g, ch, size, fontCss, half, weight) {
    g.translate(half, half);
    g.font = (weight ? weight + ' ' : '') + size + 'px ' + fontCss;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
  }

  // 字模离屏缓存：按 dpr 绘制保证主画布 2x 时仍清晰；shadowBlur 不随 CTM 缩放，手动乘 dpr
  function glyphSprites(ch, size, fontCss, dpr) {
    const key = fontCss + '|' + ch + '|' + (Math.round(size * 10) / 10) + '|' + dpr;
    let sp = spriteCache.get(key);
    if (sp) return sp;
    const Y = T.lyric;
    const side = Math.ceil(size * 2.6);
    const half = side / 2;
    const px = Math.round(side * dpr);

    // 已唱到：暖橙外发光 + 深金底边 + 奶油金渐变字身
    const cb = document.createElement('canvas');
    cb.width = cb.height = px;
    const gb = cb.getContext('2d');
    gb.scale(dpr, dpr);
    setupGlyph(gb, ch, size, fontCss, half, Y.weight);
    // 外发光（可选）：字身画在画布外（-side*2），shadowOffset 拉回原位，只留柔光不收硬边
    if (Y.glow && Y.glowBlur > 0) {
      gb.save();
      gb.shadowColor = Y.glow;
      gb.shadowBlur = Y.glowBlur * dpr;
      gb.shadowOffsetX = px * 2;
      gb.fillStyle = Y.glowFill;
      gb.fillText(ch, -side * 2, 0);
      gb.restore();
    }
    if (Y.shadow) {
      // 红色柔化投影：字身画在画布外（-side*2），用 shadowOffset 拉回原位的模糊影子
      const S = Y.shadow;
      gb.save();
      gb.shadowColor = S.color;
      gb.shadowBlur = (S.blur || 0) * dpr;
      gb.shadowOffsetX = (side * 2 + S.dx) * dpr;
      gb.shadowOffsetY = S.dy * dpr;
      gb.fillStyle = '#8E1218';
      gb.fillText(ch, -side * 2, 0);
      gb.restore();
    }
    if (Y.rim) {
      gb.save();
      gb.fillStyle = Y.rim;
      gb.fillText(ch, Y.rimDx, Y.rimDy);
      gb.restore();
    }
    const grd = gb.createLinearGradient(0, -size * Y.gradK, 0, size * Y.gradK);
    for (const [p, c] of Y.fill) grd.addColorStop(p, c);
    gb.save();
    gb.fillStyle = grd;
    gb.fillText(ch, 0, 0);
    gb.restore();

    sp = { bright: cb, half, side };
    if (spriteCache.size > 160) spriteCache.clear();
    spriteCache.set(key, sp);
    return sp;
  }

  // 每个字的时间区间：有逐字时间戳就按字映射，否则整句时长均摊
  function charTimes(line) {
    const raw = String(line.text == null ? '' : line.text);
    const start = Number(line.start_ms) || 0;
    let end = Number(line.end_ms);
    const rawChars = Array.from(raw);
    if (!isFinite(end) || end <= start) end = start + Math.max(1200, rawChars.length * 300);
    const out = [];
    const ws = (Array.isArray(line.words) ? line.words : []).filter(w => w && typeof w.text === 'string');
    if (ws.length && ws.map(w => w.text).join('') === raw) {
      for (const w of ws) {
        const wc = Array.from(w.text);
        const a = Number.isFinite(Number(w.start_ms)) ? Number(w.start_ms) : start;
        const b = Number.isFinite(Number(w.end_ms)) ? Number(w.end_ms) : end;
        const span = Math.max(1, b - a);
        const step = span / Math.max(1, wc.length);
        wc.forEach((c, i) => {
          if (c.trim()) out.push({ ch: c, t0: a + step * i, t1: a + step * (i + 1) });
        });
      }
      if (out.length) return out;
    }
    const n = rawChars.length, span = Math.max(1, end - start);
    rawChars.forEach((c, i) => {
      if (c.trim()) out.push({ ch: c, t0: start + span * i / n, t1: start + span * (i + 1) / n });
    });
    return out;
  }

  // 是否有可用的逐字时间（与 charTimes 的校验一致）；无则整句一起加载
  function lineHasWords(line) {
    const raw = String(line.text == null ? '' : line.text);
    const ws = (Array.isArray(line.words) ? line.words : []).filter(w => w && typeof w.text === 'string');
    return !!(ws.length && ws.map(w => w.text).join('') === raw);
  }

  function easeOutCubic(x) {
    const u = 1 - clamp(x, 0, 1);
    return 1 - u * u * u;
  }
  function easeOutBack(x, c1) {
    const c3 = c1 + 1;
    const u = clamp(x, 0, 1) - 1;
    return 1 + c3 * u * u * u + c1 * u * u;
  }

  function drawLyrics(g, line, pos, fontCss, dpr, still) {
    if (!line) return;
    const Y = T.lyric;
    const A = Y.appear;
    const cs = charTimes(line);
    const n = cs.length;
    if (!n) return;
    const whole = !lineHasWords(line);

    const sizes = cs.map((_, i) => Y.base * Y.sizeMul[i % Y.sizeMul.length]);
    let total = sizes.reduce((s, v) => s + v, 0) + Y.gap * (n - 1);
    const maxW = T.W * Y.maxWidth;
    const fit = total > maxW ? maxW / total : 1;
    let x = T.W * Y.centerX - (total * fit) / 2;

    for (let i = 0; i < n; i++) {
      const size = sizes[i] * fit;
      const cx = x + size / 2;
      let cy = Y.y + Y.dy[i % Y.dy.length] * fit;
      x += size + Y.gap * fit;
      const rot = (Y.deg[i % Y.deg.length] * Math.PI) / 180;
      // 逐字加载（整句则整句一起出现）：到点才画出该字，未到点的字不占位
      const age = pos - (whole ? cs[0].t0 : cs[i].t0);
      if (age < 0) continue;
      // 出现时的轻量弹入：78% 起放大回原大（很轻过冲）、同时淡入并从下往上就位
      let sc = 1, alpha = 1;
      if (!still && A && A.ms > 0 && age < A.ms) {
        const u = age / A.ms;
        sc = A.fromScale + (1 - A.fromScale) * easeOutBack(u, A.overshoot);
        alpha = easeOutCubic(Math.min(1, u / A.alphaIn));
        cy += (1 - easeOutCubic(u)) * A.rise;
      }
      const sp = glyphSprites(cs[i].ch, size, fontCss, dpr);
      g.save();
      g.globalAlpha = alpha;
      g.translate(cx, cy);
      g.rotate(rot);
      g.transform(1, 0, Y.skew, 1, 0, 0);
      g.scale(sc, sc);
      g.drawImage(sp.bright, -sp.half, -sp.half, sp.side, sp.side);
      g.restore();
    }
  }

  /* ── 引擎实例 ── */
  function create(opts) {
    const host = (opts && opts.host) || document.getElementById('stage') || document.body;
    const W = T.W, H = T.H;
    const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    canvas.style.cssText = 'display:block;width:100%;height:100%;';
    canvas.setAttribute('aria-hidden', 'true');
    host.appendChild(canvas);
    const g = canvas.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);

    const still = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    const clock = opts && opts.clock;
    const cv = buildCurve(T.line.pts);
    // 线带几何：中间粗、两端收尖
    const TP = T.line.taper;
    const prof = min => s => min + (1 - min) * Math.pow(Math.sin(Math.PI * clamp(s, 0, 1)), TP.pow);
    const rib = {
      glow: ribbonPath(cv, s => (T.line.glowWidth / 2) * prof(TP.glowMin)(s)),
      core: ribbonPath(cv, s => (T.line.coreWidth / 2) * prof(TP.coreMin)(s)),
      hi: ribbonPath(cv, s => (T.line.hiWidth / 2) * prof(TP.hiMin)(s)),
    };
    const geo = {
      note: notePath(T.note),
      red: new Path2D(T.hat.red),
      trim: trimPath(T.hat),
      pom: pomPath(T.hat),
    };

    // 固定种子：初始化时一次性撒好粒子与微尘，帧内不再取随机
    const rnd = rng(20261225);
    const LP = T.line.particles;
    const parts = [];
    for (let i = 0; i < LP.count; i++) {
      parts.push({
        s0: rnd(), drift: 0.004 + rnd() * 0.014,
        off: (rnd() - 0.5) * 2 * LP.spread,
        r: LP.rMin + rnd() * (LP.rMax - LP.rMin),
        phase: rnd() * TAU, freq: 1.6 + rnd() * 3.4,
      });
    }
    const D = T.dust;
    const dust = [];
    for (let i = 0; i < D.count; i++) {
      dust.push({
        x: D.x[0] + rnd() * (D.x[1] - D.x[0]),
        y: D.y[0] + rnd() * (D.y[1] - D.y[0]),
        r: D.rMin + rnd() * (D.rMax - D.rMin),
        phase: rnd() * TAU, freq: 1.2 + rnd() * 2.4, float: rnd() * TAU,
      });
    }

    let line = null, lastPos = 0, raf = 0, running = false, destroyed = false;
    let fontCss = T.font;
    const t0 = performance.now();

    function draw(ambMs) {
      const t = still ? 0 : ambMs / 1000;
      const pos = (clock && typeof clock.position === 'function') ? clock.position() : lastPos;
      g.clearRect(0, 0, W, H);
      drawHalos(g, t);
      drawParticleLine(g, cv, parts, t, rib);
      drawDots(g, t);
      drawDust(g, dust, t);
      for (const sf of T.snowflakes) drawSnowflake(g, sf, t);
      drawNoteHat(g, geo, t);
      drawStar(g, t);
      drawLyrics(g, line, pos, fontCss, dpr, still);
    }

    function loop(now) {
      if (!running || destroyed) return;
      draw(now - t0);
      raf = window.requestAnimationFrame(loop);
    }

    return {
      ready: true,
      style: T,
      setLine(l, pos) {
        line = l || null;
        const p = Number(pos);
        if (Number.isFinite(p)) lastPos = p;
      },
      setFont(family) {
        const f = String(family || '').trim();
        fontCss = f ? '"' + f + '",' + T.font : T.font;
      },
      start() {
        if (destroyed || running) return;
        running = true;
        raf = window.requestAnimationFrame(loop);
      },
      stop() {
        running = false;
        if (raf) { window.cancelAnimationFrame(raf); raf = 0; }
      },
      // 单帧绘制（调试 / 离屏截图）：ambMs 为环境动画时间（毫秒）
      paint(ambMs) {
        if (destroyed) return;
        draw(Number.isFinite(Number(ambMs)) ? Number(ambMs) : (performance.now() - t0));
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        this.stop();
        line = null;
        spriteCache.clear();
        if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
      },
    };
  }

  window.CD = { create, style: T };
})();
