/* 「织锦缎带」动效引擎：缎带曲面、流光、边缘光、浮尘与歌词。
   只认 theme.js 里的 THEME —— 色板、缎带轨迹、装饰钩子都在主题里，本文件是逻辑。
   做相似款动效时：整个目录复制一份，重写 theme.js，本文件不动。
   本目录必须自包含：pywebview 以页面所在目录起 HTTP 根，引用 ../ 下的资源会 404。 */
(function () {
'use strict';
const CB = window.CB = {};
const P = Math.PI * 2, S = Math.sin, C = Math.cos;
// 设备像素比封顶 3：再高只是白烧填充率，采集端看不出来
const dpi = Math.min(3, Math.max(1, devicePixelRatio || 1));
function layer(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
function stroke(c, p, col, w) { c.strokeStyle = col; c.lineWidth = w; c.stroke(p); }
function dot(c, x, y, r, col) { c.fillStyle = col; c.beginPath(); c.arc(x, y, r, 0, P); c.fill(); }
function grad(c, x, y, r, stops) { const q = c.createRadialGradient(x, y, 0, x, y, r); for (const [k, v] of stops) q.addColorStop(k, v); return q; }
const easeOut = x => 1 - Math.pow(1 - x, 3);
// 固定种子：纹样与粒子的分布每次开窗都一样，刷新不会变样。
// 取数顺序就是画面——主题的贴图先烘、引擎的粒子后撒，顺序在 brocade() 里固定，别在别处插队。
let seed = 43019;
const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
// 主题烘贴图时用同一套画笔与随机数，省得两边各写一遍
CB.brush = { P, S, C, dpi, layer, stroke, dot, grad, rnd };

// 用独立的经向、纬向切线映射每片织物，露出正面时能读到完整花纹，侧身时仅剩细金边。
// 单调三次 Hermite（Fritsch–Carlson）：切线取自相邻两段斜率并做限幅，只在真正的
// 极值点把切线压平，其余节点切线连续。分段 smoothstep 在每个节点都把切线压成 0，
// 轨迹上会出现"停顿"，看起来就是折角——流线不流畅、发滞的根因在这里。
function mkTraj(pts) {
 const n = pts.length - 1, d = [];
 for (let i = 0; i < n; i++) d.push((pts[i + 1][1] - pts[i][1]) / (pts[i + 1][0] - pts[i][0]));
 const m = [d[0]];
 for (let i = 1; i < n; i++) m.push((d[i - 1] + d[i]) / 2);
 m.push(d[n - 1]);
 for (let i = 0; i < n; i++) {
  if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
  let a = Math.min(3, Math.max(0, m[i] / d[i])), b = Math.min(3, Math.max(0, m[i + 1] / d[i]));
  const q = Math.hypot(a, b);
  if (q > 3) { a *= 3 / q; b *= 3 / q; }
  m[i] = a * d[i]; m[i + 1] = b * d[i];
 }
 return { pts, m };
}

/* ── 单句字数：长句拆成后续的句子，不在句内折行 ──
   规则与基础浮窗（js/overlay.js 的 expandLines）一致：有逐字时间戳就按「词」边界拆，
   否则按字符占比把整句时长摊给各段。拆出来的段各带自己的起止时间，于是各自走动效入场，
   而不是挤在一句里折成两行。每行字数由主题的 T.lyric.per 定（含空格，也把行首大字算在内）。 */
function wordList(ln) {
 const ws = (ln && Array.isArray(ln.words) ? ln.words : []).filter(w => w && typeof w.text === 'string')
  .map(w => ({ start_ms: w.start_ms, end_ms: w.end_ms, text: w.text }));
 if (!ws.length) return null;
 while (ws.length && !ws[0].text.trim()) ws.shift();
 while (ws.length && !ws[ws.length - 1].text.trim()) ws.pop();
 if (!ws.length) return null;
 ws[0].text = ws[0].text.replace(/^\s+/, '');
 ws[ws.length - 1].text = ws[ws.length - 1].text.replace(/\s+$/, '');
 // 逐字文本必须能拼回整句，拼不回说明时间戳与正文不同源，宁可退回整句时长摊分
 return ws.map(w => w.text).join('') === ln.text ? ws : null;
}
function sliceByChars(text, n) {
 const out = []; let pos = 0;
 while (pos < text.length) {
  let take = Math.min(n, text.length - pos);
  // 尽量在空格处断开，避免把英文单词劈成两半
  if (pos + take < text.length) { const sp = text.slice(pos, pos + take).lastIndexOf(' '); if (sp > 0) take = sp + 1; }
  const piece = text.slice(pos, pos + take); pos += take;
  if (piece.trim()) out.push({ text: piece });
 }
 return out;
}
function sliceByWords(ws, n) {
 const out = []; let cur = { text: '', words: [] };
 const flush = () => { if (cur.text) out.push(cur); cur = { text: '', words: [] }; };
 ws.forEach(w => {
  const text = String(w.text || ''), a = Number(w.start_ms), b = Number(w.end_ms), len = Math.max(1, text.length);
  let pos = 0;
  while (pos < text.length) {
   if (cur.text.length >= n) { flush(); continue; }
   const piece = text.slice(pos, pos + n - cur.text.length);
   // 一个词被拆到两句时，按字符占比插值时间
   cur.words.push({
    text: piece,
    start_ms: Math.round(a + (b - a) * (pos / len)),
    end_ms: Math.round(a + (b - a) * ((pos + piece.length) / len)),
   });
   cur.text += piece; pos += piece.length;
  }
 });
 flush();
 return out;
}
function retime(chunks, start, end) {
 const total = chunks.reduce((s, c) => s + c.text.length, 0) || 1, span = Math.max(1, end - start);
 let acc = 0;
 chunks.forEach(c => {
  const a = acc / total; acc += c.text.length; const b = acc / total;
  c.start_ms = Math.round(start + span * a); c.end_ms = Math.round(start + span * b);
 });
}
function timesOk(chunks) {
 for (let i = 0; i < chunks.length; i++) {
  const c = chunks[i];
  if (!Number.isFinite(c.start_ms) || !Number.isFinite(c.end_ms) || c.end_ms < c.start_ms) return false;
  if (i && c.start_ms < chunks[i - 1].start_ms) return false;
 }
 return true;
}
CB.splitLines = function (lines, per) {
 if (!(per > 0) || !lines || !lines.length) return lines || [];
 const out = [];
 for (let i = 0; i < lines.length; i++) {
  const ln = lines[i], text = String(ln.text == null ? '' : ln.text);
  if (text.length <= per) { out.push(ln); continue; }
  const start = Number(ln.start_ms) || 0;
  let end = Number(ln.end_ms);
  const next = i + 1 < lines.length ? Number(lines[i + 1].start_ms) : NaN;
  if (!Number.isFinite(end) || end <= start) {
   end = (Number.isFinite(next) && next > start) ? next : start + Math.max(1200, text.length * 240);
  }
  const ws = wordList(ln);
  const chunks = ws ? sliceByWords(ws, per) : sliceByChars(text, per);
  if (!chunks.length) { out.push(ln); continue; }
  if (ws) chunks.forEach(c => { c.start_ms = c.words[0].start_ms; c.end_ms = c.words[c.words.length - 1].end_ms; });
  if (!timesOk(chunks)) retime(chunks, start, end);
  chunks.forEach((c, k) => {
   const item = { text: c.text, start_ms: c.start_ms, end_ms: c.end_ms };
   if (c.words && c.words.length) item.words = c.words;
   // 最后一段收口到原句结束，避免句尾出现空窗
   if (k === chunks.length - 1 && end > item.end_ms) item.end_ms = end;
   out.push(item);
  });
 }
 return out;
};

CB.brocade = function (T, opts) {
// SDK 统一时钟；没有 SDK 的沙盒/离屏脚本仍走下面的本地外推（兼容调试工具）
const sdkClock = (opts && opts.clock) || null;
const W = T.size[0], H = T.size[1];
const canvas = document.querySelector('#stage canvas');
canvas.width = W * dpi; canvas.height = H * dpi;
const g = canvas.getContext('2d');
// 左右各 2.4% 渐隐：两侧是直播画面，硬边会切出一条直缝
const mask = g.createLinearGradient(0, 0, W, 0);
[[0, 0], [.024, 1], [.976, 1], [1, 0]].forEach(([k, a]) => mask.addColorStop(k, `rgba(0,0,0,${a})`));

// 主题先烘自己的贴图，再轮到引擎的粒子——顺序决定随机数怎么分，画面才和样片一致
const cloth = T.cloth();
const art = T.build();
function trajY(u, tr) {
 const p = tr.pts, n = p.length - 1;
 if (u <= p[0][0]) return p[0][1] * H;
 if (u >= p[n][0]) return p[n][1] * H;
 let i = 0; while (u > p[i + 1][0]) i++;
 const h = p[i + 1][0] - p[i][0], s = (u - p[i][0]) / h, s2 = s * s, s3 = s2 * s;
 return H * ((2 * s3 - 3 * s2 + 1) * p[i][1] + (s3 - 2 * s2 + s) * h * tr.m[i] + (-2 * s3 + 3 * s2) * p[i + 1][1] + (s3 - s2) * h * tr.m[i + 1]);
}
// ph 是两条缎带各自的相位：叠加波、错切、织纹取样都错开，两条才不会像同一份复制品；
// wid 是幅宽倍数、tex 是织纹贴图的起始偏移。
const RIB = T.ribbons.map(r => ({ T: mkTraj(r.pts), ph: r.ph, wid: r.wid, tex: r.tex }));
// 装饰层拿到的画布信息：云、绣花只认绝对坐标，叶子要顺着缎带轨迹铺
const api = { W, H, ribbons: RIB.length, trajY: (u, i) => trajY(u, RIB[i].T) };

function geometry(x, t, b, R) {
 const u = x / W, k = P * u + R.ph, m = t * .78 + .23 * S(t * 1.13 + R.ph * .6);
 // 主轨迹管大起伏（每档控制点之间是一段慢波），T.ripple 这三项是叠在上面的细波。
 // 频率都很低（全程 1.4~2.4 个周期），放大只是更"流"，不会读成"抖"；缎带加宽后
 // 同样的绝对波幅看着变平，所以主题里把这三档跟着放大了一档。
 const [w1, w2, w3] = T.ripple;
 const y = trajY(u, R.T) + w1 * S(k * 1.42 - .6) + w2 * S(k * 2.43 + .4) + w3 * S(k * 2 - m);
 const side = 1 + .9 * Math.exp(-((u - .82) ** 2) / .012);
 // 半高恒为正：缎带只做宽窄律动，不会收成 0 再翻面——收成 0 会在带面上留下断层缝
 const env = (b ? 3.4 + 1.6 * C(k * 1.15 + .32 * m) + .8 * S(k * 2.24 - .44 * m)
                : 7.6 + 3.4 * C(k * 1.15 + .32 * m) + 1.5 * S(k * 2.24 - .44 * m)) * R.wid;
 return [y + (b ? 10 * S(k * 1.48 - m * .55) - 5 : 0), env * side, (b ? 4 : 10) * S(k * 1.62 + m * .24)];
}
let rims = [];
// 缎带先画进一整张不透明图层再按透明度贴回：列与列的 0.45 重叠不再叠加两次半透明，
// 也不会在纹样回绕处出现半列空档（那是一条竖向裂缝）。
const ribLayer = layer(Math.ceil(W * dpi), Math.ceil(H * dpi)), rg = ribLayer.getContext('2d');
function ribbon(t, b, R) {
 const step = 2, up = [], dn = [];
 rg.setTransform(dpi, 0, 0, dpi, 0, 0); rg.clearRect(0, 0, W, H);
 for (let x = -16; x < W + 16; x += step) {
  const [y, h, sk] = geometry(x, t, b, R), [ny] = geometry(x + step, t, b, R);
  up.push(x, y - h); dn.push(x, y + h);
  const ux = (x + 768) * 2.3 + (b ? 52 : 0) + R.tex, sx = Math.min(755, Math.floor(ux) % 760);
  rg.save(); rg.transform(1, (ny - y) / step, sk / 64, h / 64, x - sk, y - h);
  rg.drawImage(cloth, sx, 0, 5, 128, 0, 0, step + .45, 128);
  const dim = T.shade.min + T.shade.swing * (.5 + .5 * C(x * .022 + t * .35));
  rg.fillStyle = `rgba(${T.shade.rgb},${dim.toFixed(3)})`; rg.fillRect(0, 0, step + .3, 128); rg.restore();
 }
 // 衬带比主带更淡，保持前后层次；两条都压到能透出底下的直播画面，又不至于虚到没形。
 // 合成时补一道提彩度：缎带是半透明的，底色会被底下的直播画面拉灰拉暗，
 // 在图层里先把彩度提起来，贴回去才是"蓝底泛青"的织锦而不是一块灰蓝布。
 g.save(); g.globalAlpha = b ? T.alpha[1] : T.alpha[0]; g.filter = T.tint;
 g.drawImage(ribLayer, 0, 0, W, H); g.restore(); rims.push({ up, dn, b });
}
// 流光：一小段"两头尖、中间宽"的金色光弧，贴着带面下缘沿缎带滑行。
// 只呼吸不走的只是"光斑"，会走的才读成流光。两条缎带各一条，各自配一层细碎光粒。
// 循环要顺滑，诀窍是"渐变范围比缎带本身长"：渐变向两端各多留一段余量，亮段的中心就能一直
// 滑到画布之外；它进出画面完全靠自身两端收尖，绕回时整段光都在画外——所以看不到接缝。
// （按 (t*rate)%1 在缎带端点把亮段直接搬回起点，那一下硬跳就是"循环不自然"的来源；
//  而整体淡入淡出又会让整条缎带的辉光跟着一起呼吸，同样不自然。）
const DUST = T.beams.map(() => Array.from({ length: 30 }, () => [.06 + rnd() * .88, (rnd() - .5) * 2, rnd(), .35 + rnd() * .75]));
// 辉光在半分辨率图层上叠好再放大贴回，宽描边与 lighter 混合的开销降到四分之一
const glowLayer = layer(Math.ceil(W * dpi / 2), Math.ceil(H * dpi / 2)), gg = glowLayer.getContext('2d');
function beam(t, B, R, dust, seedK) {
 const [u0, u1] = B.u;
 const a0 = W * u0, a1 = W * u1, span = a1 - a0, N = 40, cx = [], cy = [], hw = [];
 for (let i = 0; i <= N; i++) {
  const u = i / N, x = a0 + span * u, brt = .82 + .18 * S(u * 6.4 - t * 1.35);
  cx.push(x); cy.push(geometry(x, t, false, R)[0] + B.off); hw.push((.8 + B.hwm * Math.pow(Math.sin(Math.PI * u), 1.4)) * brt);
 }
 const gx0 = a0 - span * .28, gx1 = a1 + span * .28, ext = gx1 - gx0, half = span * .15;
 const cxc = gx0 + ((t * B.speed + seedK) % 1) * ext;
 const bump = x => { const d = Math.abs(x - cxc) / half; return d >= 1 ? 0 : (1 - d * d) * (1 - d * d); };
 const at = x => Math.min(1, Math.max(0, (x - gx0) / ext));
 const [cEnd, cMid, cCore] = T.beamColors;
 // 会走的弧光：峰值跟着 cxc 走，在 cxc±half 处收成 0；半宽小于两端余量，所以能整体滑出画面。
 const fade = (a, jit = 0) => { const q = gg.createLinearGradient(gx0, 0, gx1, 0), v = Math.max(0, a * B.strength * (.78 + .22 * jit));
  q.addColorStop(0, cEnd(0));
  q.addColorStop(at(cxc - half), cEnd(0));
  q.addColorStop(at(cxc - half * .44), cMid(v * .34));
  q.addColorStop(at(cxc), cCore(v));
  q.addColorStop(at(cxc + half * .44), cMid(v * .34));
  q.addColorStop(at(cxc + half), cEnd(0));
  q.addColorStop(1, cEnd(0)); return q; };
 // 底色金辉：不移动、也不取模，只做极缓的正弦呼吸，所以永远不会有接缝。它给缎带下缘垫住
 // 一层金气，会走的弧光从这层底光上滑过去，才有"光在走"的层次，而不是整条带子一起呼吸。
 const under = a => { const q = gg.createLinearGradient(a0, 0, a1, 0), v = a * B.strength * (.78 + .22 * S(t * .36 + seedK * 4));
  q.addColorStop(0, cEnd(0));
  q.addColorStop(.34, cMid(v * .72));
  q.addColorStop(.5, cMid(v));
  q.addColorStop(.66, cMid(v * .72));
  q.addColorStop(1, cEnd(0)); return q; };
 const bandPath = k => { const q = new Path2D(); q.moveTo(cx[0], cy[0] - hw[0] * k); for (let i = 1; i <= N; i++) q.lineTo(cx[i], cy[i] - hw[i] * k); for (let i = N; i >= 0; i--) q.lineTo(cx[i], cy[i] + hw[i] * k); q.closePath(); return q; };
 const core = new Path2D(); core.moveTo(cx[0], cy[0]); for (let i = 1; i <= N; i++) core.lineTo(cx[i], cy[i]);
 const wide = bandPath(1), narrow = bandPath(.42);
 gg.save(); gg.globalCompositeOperation = 'lighter'; gg.filter = 'blur(2.6px)';
 gg.fillStyle = under(.30); gg.fill(wide);
 gg.fillStyle = fade(.32, .5 + .5 * S(t * 1.7)); gg.fill(wide);
 gg.fillStyle = fade(.46, .5 + .5 * S(t * 1.7 + .4)); gg.fill(narrow);
 // 亮芯也跟着模糊一次：清晰描边会让它读成一条金线带，模糊过的芯才是"光"
 gg.filter = 'blur(1.2px)';
 gg.strokeStyle = under(.5); gg.lineWidth = 2.4; gg.lineJoin = 'round'; gg.lineCap = 'round'; gg.stroke(core);
 gg.strokeStyle = fade(.66, .5 + .5 * S(t * 2.1)); gg.lineWidth = 2.6; gg.stroke(core);
 gg.filter = 'blur(.9px)'; gg.strokeStyle = fade(.78, .5 + .5 * S(t * 2.1 + .7)); gg.lineWidth = 1; gg.stroke(core);
 gg.filter = 'none';
 for (const [du, dv, ph, ds] of dust) {
  if (du < u0 || du > u1) continue;
  const v = (du - u0) / (u1 - u0), fi = v * N, gi = Math.min(N - 1, Math.floor(fi)), fr = fi - gi;
  const bx = cx[gi] + (cx[gi + 1] - cx[gi]) * fr, by = cy[gi] + (cy[gi + 1] - cy[gi]) * fr + hw[gi] * dv * .85;
  const al = bump(bx);
  if (al <= .012) continue;
  dot(gg, bx + 2.2 * S(t * .9 + ph * 9), by + 1.6 * C(t * 1.15 + ph * 7), .4 + ds * .9,
      `rgba(${T.dust.rgb},${(al * (.34 + .4 * ds) * (.55 + .45 * S(t * 1.6 + ph * 11))).toFixed(3)})`);
 }
 gg.restore();
}
// 边缘光改为沿边连续取值：每段用 x 方向的线性渐变衔接两端亮度，段与段之间不再跳变，
// 看起来是光沿缎带边缘平滑游走，而不是一节一节的色块。
const RIM_SEG = 14;
const rimLum = (m, t) => Math.max(0, (.5 + .5 * S(m * .019 - t * 1.05)) * (.55 + .45 * (.5 + .5 * S(m * .047 + t * .77))));
const blueLum = (m, t) => .5 + .5 * S(m * .013 + t * .9 + .9);
function rimGlow(t) {
 gg.globalAlpha = 1; gg.lineCap = 'butt';
 for (const r of rims) {
  const strength = r.b ? .42 : 1;
  for (const [pts, side] of [[r.up, 1], [r.dn, .88]]) {
   const n = pts.length / 2;
   for (let j = 0; j < RIM_SEG; j++) {
    const i0 = Math.floor(j * (n - 1) / RIM_SEG), i1 = Math.floor((j + 1) * (n - 1) / RIM_SEG);
    if (i1 <= i0) continue;
    const x0 = pts[i0 * 2], y0 = pts[i0 * 2 + 1], x1 = pts[i1 * 2], y1 = pts[i1 * 2 + 1];
    const p = new Path2D(); p.moveTo(x0, y0);
    for (let i = i0 + 1; i <= i1; i++) p.lineTo(pts[i * 2], pts[i * 2 + 1]);
    const a0 = rimLum(x0, t) * strength * side, a1 = rimLum(x1, t) * strength * side;
    const c0 = blueLum(x0, t) * strength * side, c1 = blueLum(x1, t) * strength * side;
    const lg = (o0, o1, cb) => { const q = gg.createLinearGradient(x0, y0, x1, y1); q.addColorStop(0, cb(o0)); q.addColorStop(1, cb(o1)); return q; };
    // 蓝色光耀与金色错相位：缎带边缘同时有冷暖两道光在走。
    // lum 取 blue 表示这道光跟着 blueLum 呼吸，取 gold 就跟着 rimLum。
    for (const s of T.rims) {
     const cb = v => `rgba(${s.rgb},${(v * s.mul + s.add).toFixed(3)})`;
     gg.strokeStyle = lg(s.lum === 'blue' ? c0 : a0, s.lum === 'blue' ? c1 : a1, cb);
     gg.lineWidth = s.width; gg.stroke(p);
    }
   }
  }
 }
 gg.globalAlpha = 1;
}
function glowPass(t) {
 gg.globalCompositeOperation = 'source-over'; gg.setTransform(dpi / 2, 0, 0, dpi / 2, 0, 0); gg.clearRect(0, 0, W, H);
 gg.globalCompositeOperation = 'lighter';
 rimGlow(t);
 T.beams.forEach((B, i) => beam(t, B, RIB[i], DUST[i], i * .5));
 gg.globalCompositeOperation = 'source-over';
 g.save(); g.globalCompositeOperation = 'lighter'; g.drawImage(glowLayer, 0, 0, W, H); g.restore();
}
// 浮尘：粒子按奇偶分挂到两条缎带的轨迹上，两条带子周围各有一层自己的浮尘，不会全挤在一条线上
const [fw1, fw2, fw3] = T.mist.waves;
const filament = (x, t, tr) => { const u = x / W, k = u * P; return trajY(u, tr) + fw1 * S(k * 1.25 - .15) + fw2 * S(k * 2.5 - .84) + fw3 * S(k * 1.4 - t * .85); };
const sparks = Array.from({ length: T.mist.count }, () => [rnd(), rnd(), rnd(), rnd()]);
function mist(t) {
 g.save(); g.globalCompositeOperation = 'lighter';
 let i = 0;
 for (const [a, b, c, d] of sparks) {
  const tr = RIB[i++ % RIB.length].T;
  const life = (b + t * (.09 + .10 * d)) % 1, x = (a * (W + 54) + life * 36) % (W + 32) - 16;
  const spread = (T.mist.spread[0] + T.mist.spread[1] * life) * (1 + T.mist.spread[2] * (x / W));
  const y = filament(x, t, tr) + (c - .5) * spread + 3 * S(life * P + b * 8);
  g.globalAlpha = S(Math.PI * life) * (.28 + .72 * d);
  dot(g, x, y, .28 + d * d * .85, d > .7 ? T.mist.colors[0] : T.mist.colors[1]);
 }
 g.restore();
}

/* ── 歌词 ──
   数据来自 state.json：带 words 的有逐字起始时间（逐字浮现），只有 text 的整句一起出现。
   排版照参考图：一句只排一行，每行 1 个大字 + 若干小字；超过 T.lyric.per 的长句在进来之前
   已由 CB.splitLines 拆成后续的句子，不在句内折行。
   所有字排在一条直线上，整行只做轻微倾斜，不做弧线弯曲。
   进度跟着播放位置走而不是墙钟：暂停就停在原地，拖动进度也立刻跟上。
   时间一过整句直接消失，不做退场；入场是每个字自己从很小放大到正常，减速曲线、没有回弹。 */
let line = null, posMs = 0, fontCss = T.lyric.font;
// 状态轮询约 10 次/秒：位置在两次轮询之间按本地时钟外推，入场与逐字才不会卡在 10 帧；
// 下一轮 setLine 到达即重新对时，位置没变就是暂停，仍然停在原地。
let posBase = 0, posAt = 0, posAdvancing = false, posLastIn = -1;
// 长句拆句的结果缓存：state 每轮都是新解析出来的对象，用签名比对，避免每 100ms 重拆一遍
let splitKey = '', splitOut = [];
function splitLines(lines) {
 const raw = lines || [];
 const key = T.lyric.per + '|' + raw.length + '|' + (raw[0] ? raw[0].text : '') + '|' +
  (raw.length ? raw[raw.length - 1].text : '');
 if (key !== splitKey) { splitKey = key; splitOut = CB.splitLines(raw, T.lyric.per); }
 return splitOut;
}
// KRC 的 words 大多一字一条，但也有整词一条的：按字数把区间均分到每个字上，
// 排版才不会因为一个"槽"里塞进多个字而挤在一起。
// 行首行尾的空白（KRC/LRC 用来标记间奏与淡入）不属于歌词正文，先裁掉再排：
// 留着会让行首那个大字连同它的蓝色光晕落到一格空白上，正文看着整体错开一格。
// 基础浮窗在 normalizeWordList 里做的是同一件事。
function chars(L) {
 const out = [], base = L.start_ms || 0;
 if (L.words && L.words.length) {
  const ws = L.words.filter(w => w && typeof w.text === 'string');
  for (let k = 0; k < ws.length; k++) {
   let text = String(ws[k].text || '');
   if (k === 0) text = text.replace(/^\s+/, '');
   if (k === ws.length - 1) text = text.replace(/\s+$/, '');
   const cs = [...text], step = (ws[k].end_ms - ws[k].start_ms) / Math.max(1, cs.length);
   cs.forEach((c, i) => out.push([c, (ws[k].start_ms + step * i - base) / 1000]));
  }
 } else for (const c of String(L.text || '').replace(/^\s+|\s+$/g, '')) out.push([c, 0]);
 return out;
}
// 首字「字内叠加」的临时层：把字先画到这里，再只在笔画范围内叠光（source-atop 不会越出字身），
// 所以这是一层跟字形无关的叠加特效，换成任何自定义字体都一样，不需要描边。
const CH_S = 220, CH_M = 110, chBuf = layer(CH_S * dpi, CH_S * dpi), cb = chBuf.getContext('2d');
// 内发光层：清晰字形减掉「同一字形、模糊 N 像素」的那份，剩下贴着笔画内侧的一圈软边，宽度就是 N。
const rimBuf = layer(CH_S * dpi, CH_S * dpi), rb = rimBuf.getContext('2d');
function firstChar(ch, size) {
 const L = T.lyric, F = L.first, alpha = g.globalAlpha;
 // 字外两层光晕（大的深蓝 + 其上一层更小更亮的亮蓝），左下角再补一道横的光晕线
 const gr = size * 1.02;
 g.fillStyle = grad(g, 0, 0, gr, F.halo);
 g.fillRect(-gr, -gr, gr * 2, gr * 2);
 // 小亮蓝光晕：不跟大的同心，整体往左下偏一点，两层光晕的亮心错开才有层次
 g.save(); g.globalCompositeOperation = 'lighter';
 g.fillStyle = grad(g, -size * .12, size * .14, size * .30, F.halo2);
 g.fillRect(-size * .42, size * .14 - size * .30, size * .60, size * .60);
 // 右侧一道横的光晕线：外圈一层软晕 + 里层一条锐利亮芯，都压得很扁、拉得很长，两端渐隐
 const LEN = size * 2.1;
 g.save(); g.rotate(L.tilt); g.translate(size * .40, size * .30);
 const beamFill = (len, hh, stops) => { g.save(); g.scale(1, hh / len); g.fillStyle = grad(g, 0, 0, len, stops); g.beginPath(); g.arc(0, 0, len, 0, P); g.fill(); g.restore(); };
 beamFill(LEN, size * .16, F.beamWide);
 beamFill(LEN * .94, size * .028, F.beamCore);
 g.restore(); g.restore();
 cb.setTransform(dpi, 0, 0, dpi, 0, 0); cb.clearRect(0, 0, CH_S, CH_S);
 cb.font = `${size}px ${fontCss}`; cb.textAlign = 'center'; cb.textBaseline = 'middle';
 // 底：字身直接铺一个亮蓝的竖直渐变，亮度基线一次定死（顶部亮青、往下收到偏深的蓝）
 const body = cb.createLinearGradient(0, CH_M - size * .55, 0, CH_M + size * .55);
 F.body.forEach(([k, v]) => body.addColorStop(k, v));
 cb.fillStyle = body; cb.fillText(ch, CH_M, CH_M);
 // 纹理：把织纹糊掉、低透明度罩在字身上，只取中间一块——铺满整块缓冲会被字形裁掉一大圈，纹路显得太稀
 const WSP = CH_S * .78;
 cb.globalCompositeOperation = 'source-atop';
 cb.globalAlpha = .44; cb.filter = `blur(${size * .05}px)`;
 cb.drawImage(art.web, CH_M - WSP / 2, CH_M - WSP / 2, WSP, WSP);
 cb.filter = 'none'; cb.globalAlpha = 1;
 // 字心亮核，做出透光感（也用亮蓝，别在字里留一块白）
 cb.fillStyle = grad(cb, CH_M, CH_M - size * .08, size * .36, F.core);
 cb.fillRect(CH_M - size, CH_M - size, size * 2, size * 2);
 cb.globalCompositeOperation = 'source-over';
 // 内发光：清晰字形减掉「同一字形、模糊 RIM 像素」的那份——模糊过的字形在轮廓处刚好掉到一半，
 // 减完就在笔画内侧留下一条宽度≈RIM 的窄带：贴边最亮、往字心迅速归零。
 // 靠模糊半径控宽，所以它不像描边那样硬，也绝不会铺到笔画内部。
 const RIM = 1;
 rb.setTransform(dpi, 0, 0, dpi, 0, 0); rb.clearRect(0, 0, CH_S, CH_S);
 rb.font = `${size}px ${fontCss}`; rb.textAlign = 'center'; rb.textBaseline = 'middle';
 rb.filter = 'none'; rb.fillStyle = '#fff'; rb.fillText(ch, CH_M, CH_M);
 rb.globalCompositeOperation = 'destination-out';
 rb.filter = `blur(${RIM}px)`; rb.fillText(ch, CH_M, CH_M); rb.filter = 'none';
 rb.globalCompositeOperation = 'source-in';
 const rt = rb.createLinearGradient(0, CH_M - size * .5, 0, CH_M + size * .5);
 F.rim.forEach(([k, v]) => rt.addColorStop(k, v));
 rb.fillStyle = rt; rb.fillRect(0, 0, CH_S, CH_S);
 rb.globalCompositeOperation = 'source-over';
 cb.globalCompositeOperation = 'lighter';
 cb.drawImage(rimBuf, 0, 0, CH_S, CH_S); cb.globalAlpha = .55; cb.drawImage(rimBuf, 0, 0, CH_S, CH_S); cb.globalAlpha = 1;
 cb.globalCompositeOperation = 'source-over';
 // 字身整体半透明，能透出后面的缎带，像一层光壳
 g.globalAlpha = alpha * .95;
 g.drawImage(chBuf, -CH_M, -CH_M, CH_S, CH_S);
 g.globalAlpha = alpha;
}
function lyrics(t) {
 if (!line) return;
 const L = T.lyric, cyc = (posMs - (line.start_ms || 0)) / 1000;
 const cs = chars(line);
 if (!cs.length || cyc < 0) return;
 // 一句只排一行：长句在进引擎前已按 L.per 拆成后续的句子（见 CB.splitLines），
 // 这里不再折行、也不缩放字号——单行字数与字号是这套动效的版式，不随歌词长短变。
 const sizes = cs.map((_, i) => i ? L.small : L.big);
 const slope = Math.tan(L.tilt);
 let x = (W - (sizes.reduce((s, v) => s + v, 0) + L.gap * (cs.length - 1))) / 2;
 const baseY = L.y;
 g.save();
 cs.forEach(([ch, at], i) => {
  const size = sizes[i], cxp = x + size / 2, cyp = baseY + (cxp - W / 2) * slope;
  const k = easeOut(Math.max(0, Math.min(1, (cyc - at) / L.in)));
  if (k > 0) {
   g.save();
   g.translate(cxp, cyp); g.rotate(L.tilt); g.transform(1, 0, L.skew, 1, 0, 0);
   g.scale(.34 + .66 * k, .34 + .66 * k); g.globalAlpha = Math.min(1, k * 1.5);
   g.font = `${size}px ${fontCss}`; g.textAlign = 'center'; g.textBaseline = 'middle';
   if (!i) firstChar(ch, size);
   else {
    // 其余：金色字身 + 一点点外发光
    const q = g.createLinearGradient(0, -size * .5, 0, size * .5);
    L.gold.forEach(([k2, v]) => q.addColorStop(k2, v));
    g.fillStyle = q; g.shadowColor = L.goldGlow; g.shadowBlur = 11;
    g.fillText(ch, 0, 0); g.shadowBlur = 0;
   }
   g.restore();
  }
  x += size + L.gap;
 });
 g.restore();
}

function paint(t) {
 g.setTransform(dpi, 0, 0, dpi, 0, 0); g.clearRect(0, 0, W, H); rims.length = 0;
 T.behind(t, g, art, api);
 // 两条缎带各自一条轨迹：绿线那条先画，红线压在上面，交叉处才读得出前后关系。
 for (const R of RIB.slice().reverse()) { ribbon(t, true, R); ribbon(t, false, R); }
 mist(t); glowPass(t);
 T.front(t, g, art, api);
 lyrics(t);
 g.globalCompositeOperation = 'destination-in'; g.fillStyle = mask; g.fillRect(0, 0, W, H);
 g.globalCompositeOperation = 'source-over';
}
// 循环：用户要求减少动效或标签页不可见时停下，回到前台自动续上
const quiet = matchMedia('(prefers-reduced-motion: reduce)');
let run = !quiet.matches, elapsed = 0, last = 0, request = 0;
function tick(now) { if (last) elapsed += Math.min(.1, (now - last) / 1000); last = now; if (sdkClock) posMs = sdkClock.position(); else if (posAdvancing) posMs = posBase + (now - posAt); paint(elapsed); request = requestAnimationFrame(tick); }
function sync() { cancelAnimationFrame(request); last = 0; paint(elapsed); if (run && !document.hidden) request = requestAnimationFrame(tick); }
quiet.onchange = () => { run = !quiet.matches; sync(); };
document.addEventListener('visibilitychange', sync);
sync();
return {
 setLine: (l, pos) => {
  const next = Number(pos) || 0;
  // 与上一轮轮询给的原始位置比：一样即暂停；不能和已外推的 posMs 比
  posAdvancing = next !== posLastIn && !!l;
  posLastIn = next;
  line = l; posBase = posMs = next; posAt = performance.now();
 },
 // 交给桥接在取句之前调用：把长句按主题的每行字数拆成后续的句子
 split: splitLines,
 applyFont: fam => { const css = fam ? `"${fam}",${T.lyric.font}` : T.lyric.font; if (css !== fontCss) fontCss = css; },
 // 停表：只在离屏截图核对画面时用，正常路径由 prefers-reduced-motion 与可见性控制
 stop: () => { run = false; cancelAnimationFrame(request); },
 // 销毁清理：只在 dispose() 的销毁路径调用，不改变正常播放时的动画调度与渲染结果
 destroy: () => { run = false; cancelAnimationFrame(request); document.removeEventListener('visibilitychange', sync); quiet.onchange = null; line = null; },
 paint
};
};
})();
