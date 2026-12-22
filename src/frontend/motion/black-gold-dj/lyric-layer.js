/* 歌词层：把当前句按主题风格逐字画到浮窗上。
   与粒子层同属沙盒通用模块，落地时整个文件复制进动效目录，由引擎按播放位置驱动 setLine。
   云歌版式：一句只排一行、每行固定字数、首字大其余同号（超出的长句在进来之前已由
   splitLines 拆成后续的句子，不在句内折行）；整行沿 tilt 抬升，每个字再叠一层 skew 斜切。
   黑金 DJ 版式：不倾斜、首字同号，一句最多 12 字、每行 6 字排两行，入场从唱片中心飞到位。
   有逐字时间戳就逐字浮现，没有就整句一起浮现，两种入场都是「模糊 + 从小到大」。 */
const LyricLayer = (() => {
  'use strict';
  // 风格：金橙渐变字身 + 黄色外发光、1px 暖白过渡描边、右下 4px 深红投影、字缘随机 2~4 颗压扁的半透明金色小光晕；
  // 首字换金拉丝贴图填充。这几个数就是华章这套的字样，换主题改这里。
  const S = {
    font: '"STXingkai","华文行楷",cursive',
    per: 7, big: 96, small: 56, gap: 4, y: 180,
    // 首字比其余字高出近一倍，居中对齐时它的下半截会明显坠在整行之下；按两个字号的字形高差
    // 把它整体抬起一截，等于让首字的字脚和后面小字齐平（≈(96-56)×0.4），不再显得往下掉
    firstLift: 15,
    tilt: -.07, skew: -.16,
    in: .55, blur: 7, from: .34,
    // 金橙渐变的四段色阶，整体往亮里提了一档：小字笔画细，原来后半段偏暗会显得发闷
    fill: [[0, '#fff1bd'], [.32, '#ffdc84'], [.66, '#f5c45c'], [1, '#db9f37']],
    glow: { color: 'rgba(255,196,48,.92)', blur: 24 },
    // 1px 描边偏粗，换成偏暖的半透明过渡色弱化，别抢字身的金
    stroke: { color: 'rgba(255,238,186,.5)', width: 1 },
    shadow: { color: 'rgba(104,5,9,.94)', dx: 4, dy: 4 },
    spark: { min: 2, max: 4, size: 2.3, rgb: '255,208,112', squash: .6 },
    brush: 'gold-brush.png'
  };
  // 黑金 DJ：字体 112-上首壹方体，不倾斜、首字与其余同号。一句最多 12 字，按每行 6 字排两行、
  // 两行左右错开两个字；多出来的字在进来之前已拆成后续的句子。入场都从唱片中心出发：
  // 又小又糊的一团，边放大边变清晰，同时飘到自己那一格；没有逐字时间戳就整句一起长出来。
  const DJ = {...S, font:'"112-上首壹方体","112-SS Yi Fang Ti","Microsoft YaHei",sans-serif',
    per:12, perRow:6, rowStep:64, rowIndent:2, y:160,
    big:56, small:56, gap:3, firstLift:0, tilt:0, skew:0,
    origin:[.558,.886], from:.28, blur:9, in:.55,
    fill:[[0,'#fff8de'],[.44,'#ffedbd'],[.52,'#f4d69a'],[1,'#d49e53']],
    shadow:{color:'#352315',dx:2,dy:3}, stroke:{color:'#584027',width:1.2},
    glow:{color:'rgba(255,198,96,.85)',blur:11}, brush:null, spark:null};
  let fontCss = S.font, assetBase = 'assets/', ctxDoc = document, brushImg = null, artPromise = null;
  const easeOut = x => 1 - Math.pow(1 - x, 3);
  const clamp = x => x < 0 ? 0 : x > 1 ? 1 : x;

  /* ── 长句拆句：与云歌引擎的 CB.splitLines 同源 ──
     有逐字时间戳就按「词」边界拆，否则按字符占比把整句时长摊给各段；
     拆出的段各带自己的起止时间，各自走动效入场。 */
  function wordList(ln) {
    const ws = (ln && Array.isArray(ln.words) ? ln.words : []).filter(w => w && typeof w.text === 'string')
      .map(w => ({ start_ms: w.start_ms, end_ms: w.end_ms, text: w.text }));
    if (!ws.length) return null;
    while (ws.length && !ws[0].text.trim()) ws.shift();
    while (ws.length && !ws[ws.length - 1].text.trim()) ws.pop();
    if (!ws.length) return null;
    ws[0].text = ws[0].text.replace(/^\s+/, '');
    ws[ws.length - 1].text = ws[ws.length - 1].text.replace(/\s+$/, '');
    return ws.map(w => w.text).join('') === ln.text ? ws : null;
  }
  function sliceByChars(text, n) {
    const out = []; let pos = 0;
    while (pos < text.length) {
      let take = Math.min(n, text.length - pos);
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
  function splitLines(lines, per) {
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
        if (k === chunks.length - 1 && end > item.end_ms) item.end_ms = end;
        out.push(item);
      });
    }
    return out;
  }

  /* ── 逐字时间：KRC 的 words 大多一字一条，也有整词一条的，按字数把区间均分到每个字上；
     行首行尾的空白（KRC/LRC 用来标记间奏与淡入）不属于歌词正文，先裁掉再排 ── */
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

  /* ── 贴图：首字用金拉丝图填充。图是异步的，没到位就先退回渐变，加载完再补画一帧 ── */
  function setAssets(base) {
    if (typeof base !== 'string' || !base) return;
    const dir = base.endsWith('/') ? base : base + '/';
    if (dir === assetBase) return;
    assetBase = dir; brushImg = null; artPromise = null;
  }
  function loadArt() {
    if (artPromise) return artPromise;
    artPromise = new Promise(done => {
      const img = ctxDoc.createElement('img');
      img.onload = () => { brushImg = img; done(img); };
      // 读不到贴图就退回渐变，别让整句不显示
      img.onerror = () => done(null);
      img.src = assetBase + S.brush;
    });
    return artPromise;
  }
  // 把贴图按字身框铺满，之后跟着字的旋转/斜切一起走
  function brushPattern(g, size) {
    if (!brushImg || !brushImg.naturalWidth) return null;
    const pat = g.createPattern(brushImg, 'no-repeat');
    if (!pat || typeof pat.setTransform !== 'function') return null;
    const half = size * .625, s = size * 1.25 / Math.min(brushImg.naturalWidth, brushImg.naturalHeight);
    pat.setTransform(new DOMMatrix().translate(-half, -half).scale(s));
    return pat;
  }

  /* ── 字缘光晕：把字先画进探测画布，取「自身是实心、隔壁是空」的边点，
     随机挑几个互相拉开距离的点，连半径一起缓存（换字体/换字号才重算）── */
  const sparkCache = new Map();
  function pickSparks(ch, size) {
    const side = Math.ceil(size * 1.7);
    const c = ctxDoc.createElement('canvas');
    c.width = c.height = side;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.font = `${size}px ${fontCss}`; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = '#fff'; g.fillText(ch, side / 2, side / 2);
    const d = g.getImageData(0, 0, side, side).data, at = (x, y) => d[(y * side + x) * 4 + 3];
    const edge = [];
    for (let y = 2; y < side - 2; y += 2)
      for (let x = 2; x < side - 2; x += 2)
        if (at(x, y) > 200 && (at(x - 3, y) < 50 || at(x + 3, y) < 50 || at(x, y - 3) < 50 || at(x, y + 3) < 50))
          edge.push([x, y]);
    let seed = 4211 ^ (ch.codePointAt(0) || 0);
    const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
    // 一个字 2~4 颗，逐字随机，别每个字都挂同样多的光
    const want = S.spark.min + Math.floor(rnd() * (S.spark.max - S.spark.min + 1));
    // 洗一遍再贪心取分散点，免得几颗挤在同一个笔画角上
    for (let i = edge.length - 1; i > 0; i--) { const j = (rnd() * (i + 1)) | 0; [edge[i], edge[j]] = [edge[j], edge[i]]; }
    const out = [], least = size * .5;
    for (const [x, y] of edge) {
      if (out.length >= want) break;
      if (out.some(([ox, oy]) => Math.hypot(x - ox, y - oy) < least)) continue;
      // 边缘点往里收了几像素，往外推一点，光星才会骑在笔画边上，而不是埋进字身里
      const dx = x - side / 2, dy = y - side / 2, len = Math.hypot(dx, dy) || 1, push = size * .06;
      out.push([dx + dx / len * push, dy + dy / len * push, S.spark.size * (.7 + rnd() * .8)]);
    }
    return out;
  }
  function sparksFor(ch, size) {
    const key = fontCss + '|' + ch + '|' + Math.round(size);
    let v = sparkCache.get(key);
    if (!v) { v = pickSparks(ch, size); sparkCache.set(key, v); }
    return v;
  }
  // 四角尖的小光星：白金亮芯 + 迅速收掉的金色尖角；整体半透明、纵向压扁一点，
  // 只在字缘轻轻带一下，不描边，所以读起来是「尖锐」的而不是一团雾
  function spark(g, x, y, r) {
    const spike = r * 2.8, q = g.createRadialGradient(0, 0, 0, 0, 0, spike);
    q.addColorStop(0, 'rgba(255,255,250,.78)');
    q.addColorStop(.26, 'rgba(255,240,190,.7)');
    q.addColorStop(.55, `rgba(${S.spark.rgb},.26)`);
    q.addColorStop(1, `rgba(${S.spark.rgb},0)`);
    g.save();
    g.translate(x, y); g.scale(1, S.spark.squash);
    g.beginPath();
    g.moveTo(0, -spike); g.lineTo(r * .42, -r * .42);
    g.lineTo(spike, 0); g.lineTo(r * .42, r * .42);
    g.lineTo(0, spike); g.lineTo(-r * .42, r * .42);
    g.lineTo(-spike, 0); g.lineTo(-r * .42, -r * .42);
    g.closePath();
    g.fillStyle = q; g.fill();
    g.restore();
  }
  function drawChar(g, ch, cx, cy, size, k, first, S, font) {
    g.save();
    g.translate(cx, cy);
    // 整行抬升 + 逐字斜切：和云歌同一套角度，换主题改 S.tilt / S.skew
    g.rotate(S.tilt); g.transform(1, 0, S.skew, 1, 0, 0);
    const f = S.from + (1 - S.from) * k;
    g.scale(f, f);
    g.globalAlpha = Math.min(1, k * 1.5);
    g.font = `${size}px ${font}`; g.textAlign = 'center'; g.textBaseline = 'middle';
    // 入场模糊：刚从很小长出来时最糊，收尾同时归零
    if (k < 1) g.filter = `blur(${((1 - k) * S.blur).toFixed(2)}px)`;
    // 金色外发光：先铺一层最大最散的金光，压在深红投影和字身最下层，
    // 深红投影后面才透得出黄光来（原来只靠字身自带的一圈 shadowBlur，太贴字、几乎看不见）
    g.save();
    g.shadowColor = S.glow.color; g.shadowBlur = S.glow.blur * 1.7;
    g.fillStyle = S.glow.color; g.fillText(ch, 0, 0);
    g.restore();
    // 深红投影：同一个字往右下挪 4px，压在字身下面
    g.save(); g.translate(S.shadow.dx, S.shadow.dy);
    g.fillStyle = S.shadow.color; g.fillText(ch, 0, 0); g.restore();
    // 字身：金橙渐变，外面再套一圈较紧的黄光；渐变只跨笔画本身的高度（字身框要高出字形一圈），
    // 不然最亮那一段全落在字形外面，字看起来发白发虚。首字改用金拉丝贴图。
    const q = g.createLinearGradient(0, -size * .42, 0, size * .42);
    S.fill.forEach(([p, v]) => q.addColorStop(p, v));
    g.shadowColor = S.glow.color; g.shadowBlur = S.glow.blur;
    g.fillStyle = (first && S.brush && brushPattern(g, size)) || q;
    g.fillText(ch, 0, 0);
    g.shadowBlur = 0; g.shadowColor = 'transparent';
    // 1px 暖白过渡描边（半透明，弱化到只勾个边）
    g.lineWidth = S.stroke.width; g.lineJoin = 'round'; g.strokeStyle = S.stroke.color;
    g.strokeText(ch, 0, 0);
    // 字缘那几颗金色小光晕，加亮叠上去
    g.globalCompositeOperation = 'lighter';
    if (S.spark) for (const [sx, sy, r] of sparksFor(ch, size)) spark(g, sx, sy, r);
    g.restore();
  }
  function render(g, W, H, line, posMs, S, font) {
    g.clearRect(0, 0, W, H);
    if (!line) return;
    const cyc = (posMs - (line.start_ms || 0)) / 1000;
    if (cyc < 0) return;
    const cs = chars(line);
    if (!cs.length) return;
    // 按 perRow 分行：主题没给就整句一行（云歌），给了就一句最多两行、每行 6 字
    const perRow = S.perRow > 0 ? S.perRow : cs.length, rows = [];
    for (let i = 0; i < cs.length; i += perRow) rows.push(cs.slice(i, i + perRow));
    const slope = Math.tan(S.tilt);
    // 入场起点：唱片（黑胶）盘面中心。主题没给就从各自位置原地浮现
    const ox = S.origin ? S.origin[0] * W : 0, oy = S.origin ? S.origin[1] * H : 0;
    const step = S.rowStep || 0;
    rows.forEach((row, r) => {
      const sizes = row.map((_, i) => (r || i) ? S.small : S.big);
      // 上下两行左右错开 N 个字：上排往左、下排往右各半个错位量，整块仍然居中
      const shift = (S.rowIndent || 0) * S.big * (r - .5);
      let x = (W - (sizes.reduce((s, v) => s + v, 0) + S.gap * (row.length - 1))) / 2 + shift;
      row.forEach(([ch, at], i) => {
        const size = sizes[i], tx = x + size / 2;
        // 首字再抬 S.firstLift，和小字持平
        const ty = S.y + r * step + (tx - W / 2) * slope - ((r || i) ? 0 : S.firstLift);
        const k = easeOut(clamp((cyc - at) / S.in));
        if (k > 0) {
          // 小→大、糊→清都在 drawChar 里按 k 走，这里只负责把字从唱片中心送到目标位置
          drawChar(g, ch, ox + (tx - ox) * k, oy + (ty - oy) * k, size, k, !r && !i, S, font);
        }
        x += size + S.gap;
      });
    });
  }

  // 挂到画布上：setLine 只负责给「当前句 + 这一刻的位置」，帧由自己补。
  // 正式页面的状态轮询约 10 次/秒，直接重绘会让入场只有 10 帧；这里在两次轮询之间
  // 按本地时钟外推位置，下一轮 setLine 到达时重新对时（位置不变即暂停，停在原地）。
  function mount(host, { width, height, assets, lyricTheme, clock }) {
    const style = lyricTheme === 'black-gold-dj' ? DJ : S;
    let font = style.font;
    const doc = host.ownerDocument, win = doc.defaultView;
    ctxDoc = doc;
    setAssets(assets);
    const dpi = Math.min(2, win.devicePixelRatio || 1);
    const c = doc.createElement('canvas');
    c.width = Math.round(width * dpi); c.height = Math.round(height * dpi);
    c.style.cssText = `position:absolute;left:0;top:0;width:${width}px;height:${height}px;pointer-events:none`;
    c.setAttribute('aria-hidden', 'true');
    host.append(c);
    const g = c.getContext('2d');
    g.setTransform(dpi, 0, 0, dpi, 0, 0);
    const still = win.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let line = null, pos = 0, anchor = 0, anchorAt = 0, lastIn = -1, moving = false, raf = 0;
    const draw = () => render(g, width, height, line, pos, style, font);
    function frame() {
      raf = 0;
      if (!line || !moving) return;
      // 唯一时间基准：SDK 的 clock.position()（已含 offset / 暂停 / 外推规则）
      pos = (clock && clock.position) ? clock.position() : anchor + (win.performance.now() - anchorAt);
      draw();
      raf = win.requestAnimationFrame(frame);
    }
    const stopLoop = () => { if (raf) { win.cancelAnimationFrame(raf); raf = 0; } moving = false; };
    const fx = {
      setLine(l, p) {
        const next = Number(p) || 0;
        // 与上一轮「轮询给的原始位置」比：一样就是暂停。
        // 不能和已经外推过的 pos 比，否则暂停时每次轮询都会被当成又走了一步。
        moving = !still && next !== lastIn && !!l;
        lastIn = next;
        line = l || null;
        pos = anchor = next;
        anchorAt = win.performance.now();
        if (moving) { if (!raf) raf = win.requestAnimationFrame(frame); }
        else { stopLoop(); draw(); }
      },
      split: lines => splitLines(lines, style.per),
      setFont(family) { font = family ? `"${family}",${style.font}` : style.font; if (style.spark) fontCss = font; },
      stop() { line = null; stopLoop(); draw(); },
      // 销毁清理：只在 dispose() 的销毁路径调用，不改正常播放时的动画调度
      destroy() { line = null; stopLoop(); if (c.parentNode) c.parentNode.removeChild(c); },
      style,
    };
    // 贴图晚到：加载完把当前这句补画一遍
    if (style.brush) loadArt().then(() => { if (line) draw(); });
    return fx;
  }

  /* ── 沙盒验收用的样句：逐字、整句、长句（会被拆成后续的句子）各来一遍 ── */
  const SAMPLE = [
    { start_ms: 0, end_ms: 2600, text: '我爱你中国',
      words: ['我', '爱', '你', '中', '国'].map((c, i) => ({ start_ms: i * 480, end_ms: i * 480 + 520, text: c })) },
    { start_ms: 0, end_ms: 2400, text: '红旗飘飘' },
    { start_ms: 0, end_ms: 6400, text: '我和我的祖国一刻也不能分割' },
  ];
  function demo(host, opts) {
    const fx = mount(host, opts), win = host.ownerDocument.defaultView;
    const steps = [];
    // 黑金 DJ 的样句：12 字（两行各 6 字，逐字飞入）、7 字（整句长出）、13 字（按 12 字拆成后续句子）
    const samples = opts.lyricTheme === 'black-gold-dj' ? [
      {start_ms:0,end_ms:3700,text:'让这一刻发光让这一刻发光',words:Array.from('让这一刻发光让这一刻发光',(text,i)=>({text,start_ms:i*230,end_ms:(i+1)*230}))},
      {start_ms:0,end_ms:2800,text:'听见你的心跳'},
      {start_ms:0,end_ms:4400,text:'我和我的祖国一刻也不能分割'},
    ] : SAMPLE;
    for (const ln of samples) steps.push(...fx.split([ln]));
    if (win.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      fx.setLine(steps[0], steps[0].end_ms);
      return fx;
    }
    let step = 0, elapsed = 0, last = 0;
    fx.setLine(steps[0], steps[0].start_ms);
    function frame(now) {
      if (!host.isConnected || win.closed) return;
      if (last) elapsed += Math.min(.1, (now - last) / 1000); last = now;
      const seg = steps[step], span = (seg.end_ms - seg.start_ms) / 1000 + .35;
      if (elapsed >= span) { elapsed = 0; step = (step + 1) % steps.length; fx.setLine(steps[step], steps[step].start_ms); }
      else fx.setLine(seg, seg.start_ms + elapsed * 1000);
      win.requestAnimationFrame(frame);
    }
    win.requestAnimationFrame(frame);
    return fx;
  }
  return { mount, demo, splitLines, setAssets, ready: loadArt, style: S, samples: SAMPLE };
})();
