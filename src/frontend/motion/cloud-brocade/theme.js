/* 「云锦」主题：色板、缎带轨迹、装饰层与歌词样式。
   引擎只认这里导出的 THEME；做相似款动效时复制整个目录、只重写本文件，engine.js 不动。
   本目录必须自包含：pywebview 以页面所在目录起 HTTP 根，引用 ../ 下的资源会 404。 */
(function () {
'use strict';
const B = window.CB.brush;
const { P, S, C, dpi, layer, stroke, dot, grad, rnd } = B;
const W = 672, H = 252;

// 真正随带面翻转的纹样：先绣在经纬坐标里，再把布片投影到每一帧的曲面。
// 明暗相间的六档是"绸面反光"的骨架，但每档都比常规蓝布提了一档饱和度：
// 最暗的 #062b54 在直播画面上会被压成一块死蓝，提亮后才是蓝底泛青的织锦。
function weave() {
 const tile = layer(768, 128), c = tile.getContext('2d');
 c.fillStyle = '#0e6aa8'; c.fillRect(0, 0, 768, 128);
 const dye = c.createLinearGradient(0, 0, 0, 128);
 ['#175f9a', '#3cc0ee', '#1b5c99', '#11477f', '#2ba2d8', '#1b5f9b'].forEach((v, i) => dye.addColorStop(i / 5, v));
 c.fillStyle = dye; c.fillRect(0, 0, 768, 128);
 for (let x = -128; x < 768; x += 3) { const p = new Path2D(); p.moveTo(x, 0); p.lineTo(x + 74, 128); stroke(c, p, x % 2 ? '#80c8d533' : '#031d382e', 1); }
 for (let y = 2; y < 128; y += 3) { c.fillStyle = '#c4e4db18'; c.fillRect(0, y, 768, .8); }
 for (let x = 0; x < 768; x += 128) {
  c.save(); c.translate(x + 64, 64);
  for (const [w, h, col, lw] of [[57, 51, '#b18959', 2], [47, 40, '#72bdcf', 3], [36, 30, '#1e5f9a', 5], [21, 20, '#e4b56b', 2], [13, 12, '#63b9d5', 4], [5, 5, '#f9cf8a', 3]]) {
   stroke(c, new Path2D(`M${-w} 0 L0 ${-h} L${w} 0 L0 ${h} Z`), col, lw);
  }
  for (const side of [-1, 1]) { c.save(); c.scale(side, 1); stroke(c, new Path2D('M22 -31 L40 -48 L54 -37 L48 -32 L40 -37 L36 -33 L51 -22 L62 -31 M20 32 L39 48 L54 35 L48 30 L40 36'), '#ceab71', 2.3); c.restore(); }
  c.restore();
 }
 for (const y of [3, 8, 120, 125]) { c.fillStyle = y % 2 ? '#eeb972' : '#7ac1d1'; c.fillRect(0, y, 768, 1.6); }
 for (let i = 0; i < 5200; i++) { c.fillStyle = rnd() < .5 ? '#fae3ab41' : '#0937632b'; c.fillRect(rnd() * 768, rnd() * 128, 1 + rnd() * 2, 1); }
 return tile;
}

// 绣花：三层花瓣（8/8/7），每片花瓣里再绣 115 道丝线，同屏只有这一朵，值得画细。
function flower() {
 const c = layer(256, 256), k = c.getContext('2d'); k.translate(128, 128); k.scale(3, 3);
 for (const [n, r, rot] of [[8, 1, 0], [8, .62, .39], [7, .33, .1]]) {
  for (let i = 0; i < n; i++) {
   k.save(); k.rotate(i * P / n + rot); k.scale(r * (.97 + .07 * rnd()), r);
   const petal = new Path2D('M0 -3 C-5 -8 -15 -18 -13 -26 Q-15 -32 -9 -33 Q-7 -37 -2 -36 Q3 -40 7 -35 Q14 -34 13 -28 C15 -18 6 -8 0 -3Z');
   k.fillStyle = grad(k, -5, -28, 28, [[0, '#418fbe'], [.52, '#145182'], [1, '#081f45']]);
   k.fill(petal); stroke(k, petal, '#955421', 2.1); stroke(k, petal, '#f9bc6b', 1.2);
   k.save(); k.clip(petal);
   for (let j = 0; j < 115; j++) { const y = -36 + rnd() * 32, x = (rnd() - .5) * 29, p = new Path2D(); p.moveTo(x, y); p.lineTo(x * .84, y + 2 + rnd() * 3); stroke(k, p, ['#87cbe5a0', '#165381ad', '#3080b5ca', '#e0b0758a'][j % 4], .27 + rnd() * .32); }
   k.restore(); stroke(k, new Path2D('M-9 -28 Q-10 -21 -2 -13 Q-2 -18 -4 -21 M2 -12 Q9 -20 8 -26'), '#dfac67', .65); k.restore();
  }
 }
 for (let i = 0; i < 33; i++) { const a = rnd() * P, r = Math.sqrt(rnd()) * 5.5; dot(k, C(a) * r, S(a) * r, .45 + rnd(), ['#cf853b', '#fff0b4', '#e5ac59'][i % 3]); }
 return c;
}

// 三朵祥云共用同一套画法，靠镜像 / 拉伸 / 轻微前倾拉开差别，免得三朵一模一样；
// 云身里再绣同心弧当云纹。
const CLOUD_PATH = 'M-62 30 C-43 27 -26 19 -20 12 C-30 18 -48 16 -48 5 C-49 -3 -43 -9 -35 -9 C-33 -18 -24 -22 -16 -21 C-8 -34 7 -34 15 -26 C26 -29 37 -20 35 -11 C45 -7 43 4 35 7 C29 10 19 8 19 3 C13 8 7 9 1 7 C-8 6 -12 10 -13 16 C-6 11 -1 12 3 15 C-8 15 -13 28 -29 28 C-21 24 -19 20 -18 18 C-29 25 -46 33 -62 30Z';
const CLOUD_TAIL = ['M-38 8 C-45 -1 -32 -9 -23 -6 C-20 -17 -10 -23 0 -21 C12 -21 16 -11 9 -7 C2 -4 -3 -9 1 -12', 'M-21 9 C-30 6 -29 -1 -22 -4 C-13 -8 -8 -4 -10 1 C-6 3 -1 1 1 -2', 'M17 -17 C29 -21 34 -9 26 -5 C20 -2 17 -7 20 -10', 'M-38 19 C-22 15 -21 4 -12 5'];
const CLOUD_TF = [[1, 1, 0], [-1, .92, -.05], [1.12, .9, -.07]];
const CLOUD_POS = [[.065, 86, .25, 2], [.121, 115, .21, 1], [.913, 128, .23, 0]];
function cloud(tf) {
 const c = layer(320, 200), k = c.getContext('2d');
 k.translate(155, 101); k.scale(2.35, 2.35); k.transform(tf[0], 0, tf[2], tf[1], 0, 0);
 const p = new Path2D(CLOUD_PATH);
 k.fillStyle = grad(k, -13, -15, 57, [[0, '#6093b8'], [.6, '#36658e'], [1, '#153c60']]); k.fill(p);
 k.save(); k.clip(p);
 for (let i = 0; i < 2100; i++) { const x = rnd() * 122 - 62, y = rnd() * 78 - 38; k.fillStyle = i % 3 ? '#d8c3a137' : '#062d5547'; k.fillRect(x, y, 1.3, .6); }
 k.restore();
 stroke(k, p, '#965b32', 2.5); stroke(k, p, '#f0cc8d', 1.45);
 for (const d of CLOUD_TAIL) stroke(k, new Path2D(d), '#f0c58a', 1.25);
 return c;
}

// 首字字身里的纹理：一片「电弧网」——深蓝底上交织的青色光丝（白芯）、白热节点和细碎亮点，
// 盖满字身就是一团会发光的能量网络，明暗本来就不平均。
// 用独立随机种子，免得占用主序列、把引擎浮尘的分布整体挪位。
const WEB_S = 220;
function energyWeb() {
 const s = WEB_S * dpi, t = layer(s, s), c = t.getContext('2d'); let sd = 90210;
 const rr = () => ((sd = (Math.imul(sd, 1664525) + 1013904223) >>> 0) / 4294967296);
 c.fillStyle = '#07295c'; c.fillRect(0, 0, s, s);
 c.globalCompositeOperation = 'lighter';
 // 底下几团散开的冷光，把纯黑底托起来
 for (let i = 0; i < 20; i++) { const x = rr() * s, y = rr() * s, r = s * (.16 + rr() * .26); c.fillStyle = grad(c, x, y, r, [[0, 'rgba(50,164,250,.30)'], [1, 'rgba(4,32,96,0)']]); c.fillRect(x - r, y - r, r * 2, r * 2); }
 const N = 30, pt = [];
 for (let i = 0; i < N; i++) pt.push([rr() * s, rr() * s]);
 // 光丝：随机弯一点，宽软青晕一路收窄到白芯，四层叠出亮度
 const fil = (a, b) => {
  const mx = (a[0] + b[0]) / 2 + (rr() - .5) * s * .28, my = (a[1] + b[1]) / 2 + (rr() - .5) * s * .28;
  const p = new Path2D(); p.moveTo(a[0], a[1]); p.quadraticCurveTo(mx, my, b[0], b[1]);
  c.lineCap = 'round';
  for (const [w, col] of [[s * .055, 'rgba(28,138,238,.16)'], [s * .026, 'rgba(74,192,255,.30)'], [s * .012, 'rgba(136,220,255,.50)'], [s * .004, 'rgba(196,240,255,.85)']]) { c.strokeStyle = col; c.lineWidth = w; c.stroke(p); }
 };
 // 每个节点连到最近的两个，网才连得起来
 for (let i = 0; i < N; i++) {
  const d = pt.map((q, j) => [j, (q[0] - pt[i][0]) ** 2 + (q[1] - pt[i][1]) ** 2]).sort((u, v) => u[1] - v[1]);
  for (let k = 1; k <= 2; k++) if (rr() < .8) fil(pt[i], pt[d[k][0]]);
 }
 // 节点：白热芯 + 青晕，一部分再加放射状的星芒
 for (const [x, y] of pt) {
  const r = s * (.05 + rr() * .06);
  c.fillStyle = grad(c, x, y, r, [[0, 'rgba(216,246,255,.92)'], [.22, 'rgba(118,210,255,.55)'], [1, 'rgba(40,140,246,0)']]); c.fillRect(x - r, y - r, r * 2, r * 2);
  if (rr() < .45) { c.save(); c.translate(x, y); c.rotate(rr() * P); for (let k = 0; k < 4; k++) { c.rotate(P / 4); const l = r * (1.4 + rr() * 1.6); c.fillStyle = 'rgba(206,244,255,.30)'; c.beginPath(); c.moveTo(0, 0); c.lineTo(l, r * .10); c.lineTo(l, -r * .10); c.closePath(); c.fill(); } c.restore(); }
 }
 for (let i = 0; i < 160; i++) { const x = rr() * s, y = rr() * s, r = s * (.002 + rr() * .004); c.fillStyle = rr() < .5 ? 'rgba(214,246,255,.75)' : 'rgba(96,190,255,.5)'; c.beginPath(); c.arc(x, y, r, 0, P); c.fill(); }
 return t;
}

// 叶子：金、蓝两色，各烘一张清晰贴图和一张虚焦贴图（虚焦一次烘好，不必每帧对主画布做 filter），
// 同屏远近分开，近的清楚、远的发虚。
const LEAF_PATH = new Path2D('M0 -11 Q6 -5 6 0 Q6 5 0 11 Q-6 5 -6 0 Q-6 -5 0 -11Z');
function leafTex(fill0, fill1, rim, soft) {
 const c = layer(32, 32), k = c.getContext('2d'); k.translate(16, 16);
 if (soft) k.filter = 'blur(1.6px)';
 const q = k.createLinearGradient(0, -11, 0, 11); q.addColorStop(0, fill0); q.addColorStop(1, fill1);
 k.fillStyle = q; k.fill(LEAF_PATH); k.strokeStyle = rim; k.lineWidth = 1.5; k.stroke(LEAF_PATH);
 k.beginPath(); k.moveTo(0, -9); k.lineTo(0, 9); k.lineWidth = .7; k.stroke();
 return c;
}
const leafG = leafTex('#ffe6b0', '#c9883a', '#fff3d2', false), leafGs = leafTex('#ffe6b0', '#c9883a', '#fff3d2', true);
const leafB = leafTex('#d6ecff', '#1c5893', '#eaf7ff', false), leafBs = leafTex('#d6ecff', '#1c5893', '#eaf7ff', true);
// 叶子只是点缀：小、少，虚焦的那批也只比实的略大一点，不能盖过缎带。
// 叶子只在这条带子里飘：竖向散开量收小，再用 tanh 把上下越界软压回来——
// 越靠近边界压得越紧，却不像硬截断那样把叶子贴在边上不动。
const LEAF_BAND = [38, 214];
function petals(t, g, art, api) {
 const mid = (LEAF_BAND[0] + LEAF_BAND[1]) / 2, amp = (LEAF_BAND[1] - LEAF_BAND[0]) / 2;
 let i = 0;
 for (const [p, sp, side, sz, blue, soft] of art.leaves) {
  const idx = i++ % api.ribbons;
  const life = (p + t * sp) % 1, a = S(Math.PI * life);
  if (a < .06) continue;
  const x = -46 + life * (W + 92), s = (.30 + sz * .46) * (soft ? 1.2 : 1);
  const raw = api.trajY(x / W, idx) + 16 + side * (38 + 54 * life) - life * (18 + 44 * sz);
  const y = mid + amp * Math.tanh((raw - mid) / amp);
  g.save(); g.globalAlpha = a * (soft ? .44 : .94) * (.72 + .28 * sz);
  g.translate(x, y); g.rotate(.5 * S(p * 13 + t * .7) + life * 1.4); g.scale(s * (.86 + .28 * sz), s);
  g.drawImage(soft ? (blue ? leafBs : leafGs) : (blue ? leafB : leafG), -16, -16, 32, 32); g.restore();
 }
}

// 祥云按标的绿圆落位：左边一大一小两朵（彼此叠一点），右边一朵在最右上方。
// 这里直接给绝对 y，不挂在缎带轨迹上——云是独立的装饰层，缎带改位置它不该跟着飘。
function behind(t, g, art) {
 for (const [u, y, s, i] of CLOUD_POS) {
  const x = u * W;
  g.save(); g.translate(x + 2 * S(t * .53 + i), y + 1.6 * C(t * .61 + i)); g.rotate(.09 * S(i) + .018 * S(t * .82 + i));
  g.drawImage(art.clouds[i], -160 * s, -100 * s, 320 * s, 200 * s); g.restore();
 }
}
// 绣花落在缎带左侧尾端下缘的金光上，上沿仍搭着带面，也避开左上两朵祥云（云底约 y=136，花顶从 132 起）。
function front(t, g, art, api) {
 g.save(); g.translate(74, 164 + 2.1 * S(t * .83)); g.rotate(.18 + t * .118); g.drawImage(art.blossom, -32, -32, 64, 64); g.restore();
 petals(t, g, art, api);
}

const THEME = {
 size: [W, H],
 cloth: weave,
 // 主题先烘自己的贴图（顺序即随机数分配），引擎的粒子在这之后才开始撒
 build() {
  // 叶子用独立种子：主序列要留给引擎的浮尘与流光颗粒，插进来会把它们的分布整体挪位
  let ls = 7717;
  const lr = () => (ls = (Math.imul(ls, 1664525) + 1013904223) >>> 0) / 4294967296;
  const leaves = Array.from({ length: 12 }, () => [lr(), .055 + lr() * .075, (lr() - .5) * 2, lr(), lr() < .42, lr() < .45]);
  return { web: energyWeb(), blossom: flower(), clouds: CLOUD_TF.map(cloud), leaves };
 },
 // 两条缎带的轨迹：红线在前、绿线在后，中途交叉一次。
 // ph 错开两条带的波与错切，它们才不会像同一份复制品；wid 幅宽倍数、tex 织纹取样偏移。
 ribbons: [
  { pts: [[0, .415], [.21, .61], [.42, .675], [.68, .685], [1, .745]], ph: 0, wid: 1.7, tex: 0 },
  { pts: [[0, .465], [.23, .695], [.51, .66], [.76, .62], [.97, .705], [1, .71]], ph: 1.9, wid: 1.5, tex: 170 }
 ],
 // 叠在主轨迹上的细波三档，频率都很低（全程 1.4~2.4 个周期），放大只是更"流"
 ripple: [11, 8, 5],
 // 逐列暗压：缎带半透明，压太黑会变成一块灰暗布，只留一点明暗起伏
 shade: { rgb: '1,20,47', min: .06, swing: .13 },
 // 主带 / 衬带透明度：透出底下的直播画面，又不至于虚到没形
 alpha: [.76, .62],
 // 合成滤镜：缎带半透明会被直播画面拉灰，先在图层里把彩度提起来
 tint: 'saturate(1.4) brightness(1.1)',
 // 两条缎带各一条流光，速率不等，循环周期不锁死
 beams: [
  { u: [.03, .985], off: 26, hwm: 14, strength: 1, speed: .105 },
  { u: [.03, .985], off: 26, hwm: 14, strength: 1, speed: .138 }
 ],
 beamColors: [a => `rgba(255,190,116,${a})`, a => `rgba(255,216,158,${a})`, a => `rgba(255,240,208,${a})`],
 dust: { rgb: '255,236,196' },
 // 蓝光跟 blueLum 呼吸、金光跟 rimLum，冷暖两道光错相位沿边游走
 rims: [
  { lum: 'blue', rgb: '118,198,255', mul: .26, add: .03, width: 8.6 },
  { lum: 'gold', rgb: '255,196,116', mul: .22, add: .02, width: 5.6 },
  { lum: 'gold', rgb: '255,248,224', mul: .92, add: .03, width: 1.8 }
 ],
 // 浮尘：粒子按奇偶分挂到两条缎带的轨迹上，不要太密，浓一点就糊住带面
 mist: { waves: [21, 9, 4.4], count: 760, spread: [20, 104, .9], colors: ['#fff0c0', '#e0aa68'] },
 lyric: {
  // 字体留一处好替换：自有字体装好后把 applyFont 传进来的家族名放到最前
  font: '"STXingkai","华文行楷",cursive',
  y: 112, tilt: -.045, skew: -.16,
  // per：每行固定 7 个字（含空格与行首大字），超出的长句拆成后续的句子（不折行）；字号固定，不随歌词长短缩放
  big: 100, small: 50, gap: 11, per: 7, in: .5,
  gold: [[0, '#fff4dc'], [.55, '#ecd49f'], [1, '#cb9d60']],
  goldGlow: 'rgba(255,216,152,.55)',
  // 首字：字外两层光晕 + 一道横光晕线，字身内叠光（跟字形无关，换字体通用）
  first: {
   halo: [[0, 'rgba(48,128,240,.98)'], [.44, 'rgba(24,86,200,.56)'], [1, 'rgba(12,44,116,0)']],
   halo2: [[0, 'rgba(228,252,255,.92)'], [.5, 'rgba(132,214,255,.46)'], [1, 'rgba(70,170,255,0)']],
   beamWide: [[0, 'rgba(150,222,255,.40)'], [.3, 'rgba(118,198,255,.18)'], [1, 'rgba(90,180,255,0)']],
   beamCore: [[0, 'rgba(255,255,255,.95)'], [.18, 'rgba(214,246,255,.82)'], [.55, 'rgba(150,220,255,.32)'], [1, 'rgba(120,200,255,0)']],
   body: [[0, '#b0eeff'], [.40, '#52c2f8'], [1, '#1c86dc']],
   core: [[0, 'rgba(210,248,255,.30)'], [.42, 'rgba(140,220,255,.12)'], [1, 'rgba(70,160,250,0)']],
   rim: [[0, 'rgba(206,248,255,.96)'], [.55, 'rgba(120,224,255,.96)'], [1, 'rgba(74,192,255,.96)']]
  }
 },
 behind,
 front
};
window.CB_THEME = THEME;
})();
