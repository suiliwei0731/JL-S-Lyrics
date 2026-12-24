/* engine.js - 幻脉分镜引擎（Canvas 2D，SDK 时钟驱动）。
 *
 * 设计要点：
 *  - 输入是 SDK 已拆好的 frame.lines（splitPer=2 的词组，可能带逐字 words）；本引擎不拆句、不建第二套时钟；
 *    rawLines 只作为整词 / 原句边界提示，不参与时间计算；
 *  - 规划：把歌词字符流按真实时间戳（有逐字用逐字，无逐字用单句起止时间按字均分）组装成
 *    「演出句 → 1~3 个分镜段落」的整曲时间轴，运镜/入场/聚焦/收束全部由真实时间驱动；
 *  - 渲染：每帧按当前时钟直接求值整条时间轴（无事件队列），任意 seek 都能一帧到位；
 *  - 防眩晕：真实词间隔驱动 comfort 压缩运镜幅度，转场时长/跨段步长随歌词速度自适应，
 *    zoom 峰值速率另有限幅；
 *  - 纯透明画布：只画圆点 + 霓虹蒙版（圆环、字），背景/暗角/底光由宿主控制。 */
(function () {
  'use strict';

  var T = window.NH_THEME;
  if (!T) { throw new Error('theme.js 必须先加载'); }
  var W = T.W, H = T.H;
  var CAM = T.camera, LAY = T.layout;
  var SHOTS = {}, SHOT_KEYS = [], SMETA = {};
  LAY.shots.forEach(function (s) {
    SHOTS[s.key] = s;
    SHOT_KEYS.push(s.key);
    var cap = 0;
    s.tiles.forEach(function (t) { cap += String(t.slotText || t.text || '').length; });
    SMETA[s.key] = { cap: cap, tiles: s.tiles.length };
  });
  var BASE_ANGLE = LAY.transition.angle || 0;
  /* 段间转场方向表（角度：0 右、45 右下、90 下、135 左下、180 左、-135 左上、-90 上、-45 右上），
     八个方向轮流用，相邻两次不重复、不相似；可在 theme.js 的 layout.transition.seq 调整。 */
  var TRANS_SEQ = (LAY.transition.seq && LAY.transition.seq.length)
    ? LAY.transition.seq : [0, 135, -45, 90, 180, -90, 45, -135];
  function dirNameOf(a) {
    var names = { 0: '向右', 45: '向右下', 90: '向下', 135: '向左下', 180: '向左', 225: '向左上', 270: '向上', 315: '向右上' };
    var d = ((Math.round(a / 45) * 45) % 360 + 360) % 360;
    return names[d] || (Math.round(a) + '°');
  }

  /* ── 4. 工具 ─────────────────────────────────────────────────────── */
  function seeded(seed) { var s = seed >>> 0; return function () { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function moveCap() { return Math.min(CAM.moveMs, CAM.moveLeadMs == null ? CAM.moveMs : CAM.moveLeadMs); }
  /* 段内平移限速（防超速甩镜）：峰值速度（px/s）= 缓动峰值系数 × 位移 / 时长。
     超过 CAM.maxPanSpeed 时先换更缓的缓动（cubic → cos → linear）；窗口太短连 linear 都放不下时返回 null，
     由分段编排跳过这次运镜（镜头留在原取景，不再硬甩过去）。 */
  function panPeakSpeed(dx, dy, dt, ease) {
    var d = Math.hypot(dx, dy);
    if (!(dt > 0)) { return d > 0.01 ? Infinity : 0; }
    return easePeak(ease || 'cos') * d / dt * 1000;
  }
  function legalPanEase(dx, dy, dt, want) {
    if (!(CAM.maxPanSpeed > 0)) { return want || 'cos'; }
    var order = [want || 'cos', 'cubic', 'cos', 'linear'];
    for (var i = 0; i < order.length; i++) {
      if (panPeakSpeed(dx, dy, dt, order[i]) <= CAM.maxPanSpeed) { return order[i]; }
    }
    return null;
  }
  function lerp(a, b, p) { return a + (b - a) * p; }
  function easeOutQuad(p) { return 1 - (1 - p) * (1 - p); }
  function easeOutCubic(p) { return 1 - Math.pow(1 - p, 3); }
  function easeInOutQuint(p) { return p < 0.5 ? 16 * Math.pow(p, 5) : 1 - Math.pow(-2 * p + 2, 5) / 2; }
  function easeCos(p) { return (1 - Math.cos(Math.PI * p)) / 2; }
  var WHIP_A = 0.10, WHIP_K = 6;
  var WHIP_V0 = WHIP_K * WHIP_A / (2 * (1 - WHIP_A) + WHIP_K * WHIP_A);
  var WHIP_PEAK = (1 - WHIP_V0) * WHIP_K / (1 - WHIP_A);
  function easeWhip(p) {
    if (p <= 0) { return 0; }
    if (p >= 1) { return 1; }
    if (p < WHIP_A) { var q = p / WHIP_A; return WHIP_V0 * q * q; }
    var r = (p - WHIP_A) / (1 - WHIP_A);
    return WHIP_V0 + (1 - WHIP_V0) * (1 - Math.pow(1 - r, WHIP_K));
  }
  var BACK_S = 2.4;
  function easeOutBack(p) { var c = BACK_S + 1, u = p - 1; return 1 + c * u * u * u + BACK_S * u * u; }
  function easeByName(kind, p) {
    if (kind === 'whip') { return easeWhip(p); }
    if (kind === 'back') { return easeOutBack(p); }
    if (kind === 'cos') { return easeCos(p); }
    if (kind === 'cubic') { return easeOutCubic(p); }
    if (kind === 'quint') { return easeInOutQuint(p); }
    return p;
  }
  function easePeak(kind) {
    if (kind === 'whip') { return WHIP_PEAK; }
    if (kind === 'back') { return BACK_S + 3; }
    if (kind === 'cos') { return Math.PI / 2; }
    if (kind === 'cubic') { return 3; }
    if (kind === 'quint') { return 5; }
    return 1;
  }
  /* 段间转场缓动：cos 两头缓、中段过渡（峰值系数 π/2≈1.57），比 whip（5.0+）慢得多，
     镜头与随镜首词同窗口同曲线，都到 t1=起唱时刻到位。 */
  var TRANS_EASE = 'cos';
  function easeInv(kind, target) {
    var lo = 0, hi = 1;
    for (var i = 0; i < 40; i++) { var m = (lo + hi) / 2; if (easeByName(kind, m) < target) { lo = m; } else { hi = m; } }
    return (lo + hi) / 2;
  }
  var P_GUARD = easeInv(TRANS_EASE, 0.65);
  function hsla(h, s, l, a) { return 'hsla(' + h.toFixed(1) + ',' + s + '%,' + l + '%,' + a.toFixed(3) + ')'; }
  function unitLen(t) { return Math.max(1, String(t == null ? '' : t).length); }
  function median(arr) {
    if (!arr.length) { return NaN; }
    var a = arr.slice().sort(function (x, y) { return x - y; });
    return a[Math.floor(a.length / 2)];
  }

  /* ── 5. 词位盒与防叠（按固定词位字数算，不随歌词变化）───────────────── */
  function tileBox(t, x, y) {
    var box = H * 0.16 * t.scale * (CAM.tierK[t.tier] || 1);
    var size = box / unitLen(t.slotText || t.text) * 0.94;
    return { x: x, y: y, rot: t.rot, hw: box * 0.95 / 2, hh: size * 0.55, box: box, size: size };
  }
  function obbGap(A, B, pad) {
    var r1 = A.rot * Math.PI / 180, r2 = B.rot * Math.PI / 180;
    var axes = [[Math.cos(r1), Math.sin(r1)], [-Math.sin(r1), Math.cos(r1)],
      [Math.cos(r2), Math.sin(r2)], [-Math.sin(r2), Math.cos(r2)]];
    var best = -Infinity;
    for (var k = 0; k < 4; k++) {
      var ax = axes[k][0], ay = axes[k][1];
      var rA = Math.abs(ax * Math.cos(r1) + ay * Math.sin(r1)) * A.hw + Math.abs(-ax * Math.sin(r1) + ay * Math.cos(r1)) * A.hh;
      var rB = Math.abs(ax * Math.cos(r2) + ay * Math.sin(r2)) * B.hw + Math.abs(-ax * Math.sin(r2) + ay * Math.cos(r2)) * B.hh;
      var d = Math.abs((A.x - B.x) * ax + (A.y - B.y) * ay) - (rA + rB + 2 * pad);
      if (d > best) { best = d; }
    }
    return best;
  }
  function tilesAt(tiles, g, C) {
    return tiles.map(function (t) { return tileBox(t, C.x + (t.x * W - C.x) * g, C.y + (t.y * H - C.y) * g); });
  }
  function pairsAt(tiles, g, C) {
    var arr = tilesAt(tiles, g, C), bad = 0, ov = 0;
    for (var i = 0; i < arr.length; i++) for (var j = i + 1; j < arr.length; j++) {
      var d = obbGap(arr[i], arr[j], 0);
      if (d < 10) { bad++; }
      if (d < 0) { ov++; }
    }
    return { bad: bad, overlapN: ov };
  }
  function safeGather(tiles, want) {
    var C = {
      x: tiles.reduce(function (a, b) { return a + b.x * W; }, 0) / tiles.length,
      y: tiles.reduce(function (a, b) { return a + b.y * H; }, 0) / tiles.length,
    };
    var p1 = pairsAt(tiles, 1.0, C);
    if (p1.bad > 0) { return { g: 1.0, limited: true, overlapN: p1.overlapN, C: C }; }
    if (pairsAt(tiles, want, C).bad === 0) { return { g: want, limited: false, overlapN: 0, C: C }; }
    var lo = want, hi = 1.0;
    for (var k = 0; k < 28; k++) { var m = (lo + hi) / 2; if (pairsAt(tiles, m, C).bad === 0) { hi = m; } else { lo = m; } }
    return { g: hi, limited: true, overlapN: 0, C: C };
  }

  /* ── 6. 歌词字符流 → 演出句 → 分镜段落（运行时规划）──────────────────── */
  function isWordCore(ch) {
    var c = ch.charCodeAt(0);
    return (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122)
      || (c >= 0x00C0 && c <= 0x00FF && c !== 0x00D7 && c !== 0x00F7)
      || (c >= 0x0100 && c <= 0x024F);
  }
  function isWordJoin(ch) {
    return ch === "'" || ch === '’' || ch === '-' || ch === '‐';
  }
  function isTrailPunct(ch) {
    return '.,!?;:…"\'”’)]}»'.indexOf(ch) >= 0;
  }
  function glyphEm(ch) {
    var c = ch.charCodeAt(0);
    if ((c >= 0x2E80 && c <= 0x9FFF) || (c >= 0xAC00 && c <= 0xD7AF)
      || (c >= 0xF900 && c <= 0xFAFF) || (c >= 0xFF00 && c <= 0xFFEF)) { return 1.0; }
    if (ch === ' ') { return 0.28; }
    if ("ilI.,'!|:;".indexOf(ch) >= 0) { return 0.30; }
    if ('mwMW@'.indexOf(ch) >= 0) { return 0.86; }
    if (c >= 65 && c <= 90) { return 0.68; }
    if (c >= 48 && c <= 57) { return 0.58; }
    if (c >= 97 && c <= 122) { return 0.56; }
    return 0.55;
  }
  function textWidthEm(text) {
    var s = String(text == null ? '' : text), w = 0;
    for (var i = 0; i < s.length; i++) { w += glyphEm(s.charAt(i)); }
    return w;
  }
  function joinUnits(units) {
    var out = '';
    for (var i = 0; i < units.length; i++) {
      var u = units[i];
      if (i > 0 && u.spaceBefore && (u.word || units[i - 1].word)) { out += ' '; }
      out += String(u.text != null ? u.text : (u.ch != null ? u.ch : ''));
    }
    return out;
  }
  function chunkRecords(ln) {
    var text = String(ln.text == null ? '' : ln.text);
    if (!text.trim()) { return []; }
    var start = Number(ln.start_ms) || 0;
    var end = Number(ln.end_ms);
    if (!Number.isFinite(end) || end < start) { end = start + Math.max(600, text.length * 240); }
    var out = [], i, ch;
    var ws = (Array.isArray(ln.words) ? ln.words : []).filter(function (w) { return w && typeof w.text === 'string'; });
    var useWords = ws.length > 0 && ws.map(function (w) { return w.text; }).join('') === text;
    if (useWords) {
      ws.forEach(function (w) {
        var wt = String(w.text), a = Number(w.start_ms), b = Number(w.end_ms);
        if (!Number.isFinite(a)) { a = start; }
        if (!Number.isFinite(b) || b < a) { b = a; }
        var len = Math.max(1, wt.length);
        for (var j = 0; j < wt.length; j++) {
          ch = wt.charAt(j);
          var ca = a + (b - a) * (j / len), cb = a + (b - a) * ((j + 1) / len);
          out.push({ ch: ch, start: ca, end: Math.max(ca + 1, cb), ws: /\s/.test(ch) });
        }
      });
    } else {
      var tlen = Math.max(1, text.length);
      for (i = 0; i < text.length; i++) {
        ch = text.charAt(i);
        var ca2 = start + (end - start) * (i / tlen), cb2 = start + (end - start) * ((i + 1) / tlen);
        out.push({ ch: ch, start: ca2, end: Math.max(ca2 + 1, cb2), ws: /\s/.test(ch) });
      }
    }
    return out;
  }

  function buildTokenStream(lines, rawLines) {
    var chunks = [], records = [], i, j, k;
    for (i = 0; i < lines.length; i++) {
      var recs = chunkRecords(lines[i] || {});
      if (!recs.length) { continue; }
      var firstR = null, lastR = null;
      for (k = 0; k < recs.length; k++) {
        if (!recs[k].ws) { if (!firstR) { firstR = recs[k]; } lastR = recs[k]; }
      }
      if (!firstR) { continue; }
      var cidx = chunks.length;
      chunks.push({ firstStart: firstR.start, lastEnd: lastR.end, line: -1 });
      for (k = 0; k < recs.length; k++) { recs[k].chunk = cidx; records.push(recs[k]); }
    }
    if (!records.length) { return { chunks: chunks, tokens: [] }; }
    var hints = null;
    if (Array.isArray(rawLines) && rawLines.length) {
      var frameStr = '', rawStr = '', counts = [];
      for (i = 0; i < records.length; i++) { if (!records[i].ws) { frameStr += records[i].ch; } }
      for (i = 0; i < rawLines.length; i++) {
        var rawText = String(rawLines[i] && rawLines[i].text != null ? rawLines[i].text : '');
        var clean = rawText.replace(/\s+/g, '');
        counts.push(clean.length);
        rawStr += clean;
      }
      if (frameStr.length && frameStr === rawStr) {
        var lineOf = [];
        for (i = 0; i < counts.length; i++) {
          for (j = 0; j < counts[i]; j++) { lineOf.push(i); }
        }
        var lp = 0;
        for (i = 0; i < records.length; i++) {
          if (!records[i].ws) { records[i].line = lineOf[lp++]; }
          else { records[i].line = lp < lineOf.length ? lineOf[lp] : (lineOf.length ? lineOf[lineOf.length - 1] : 0); }
        }
        for (i = 0; i < records.length; i++) {
          if (!records[i].ws && chunks[records[i].chunk].line < 0) { chunks[records[i].chunk].line = records[i].line; }
        }
        hints = counts;
      }
    }
    function canMergeNext(prev, q, line) {
      if (q.ws) { return false; }
      if (hints) { return q.line === line; }
      if (q.chunk !== prev.chunk) { return Math.abs(q.start - prev.end) <= 1.5; }
      return true;
    }
    var tokens = [], idx = 0, pendingSpace = false;
    while (idx < records.length) {
      var r = records[idx];
      if (r.ws) { pendingSpace = true; idx++; continue; }
      var line = r.line;
      if (isWordCore(r.ch)) {
        var buf = r.ch, start = r.start, end = r.end, last = r, startChunk = r.chunk, jj = idx + 1;
        while (jj < records.length) {
          var q = records[jj];
          if (!canMergeNext(last, q, line)) { break; }
          if (isWordCore(q.ch)) { buf += q.ch; end = q.end; last = q; jj++; continue; }
          if (isWordJoin(q.ch)) {
            var nq = jj + 1 < records.length ? records[jj + 1] : null;
            if (nq && !nq.ws && canMergeNext(q, nq, line) && isWordCore(nq.ch) && (!hints || q.line === line)) {
              buf += q.ch; end = q.end; last = q; jj++; continue;
            }
          }
          break;
        }
        while (jj < records.length) {
          var p = records[jj];
          if (p.ws) { break; }
          if (hints && p.line !== line) { break; }
          if (!hints && p.chunk !== last.chunk && Math.abs(p.start - last.end) > 1.5) { break; }
          if (!isTrailPunct(p.ch)) { break; }
          buf += p.ch; end = p.end; last = p; jj++;
        }
        tokens.push({
          ch: buf, text: buf, start: start, end: end, spaceBefore: pendingSpace, word: true,
          startChunk: startChunk, lastChunk: last.chunk, line: line == null ? -1 : line,
        });
        pendingSpace = false; idx = jj; continue;
      }
      tokens.push({
        ch: r.ch, text: r.ch, start: r.start, end: r.end, spaceBefore: pendingSpace, word: false,
        startChunk: r.chunk, lastChunk: r.chunk, line: line == null ? -1 : line,
      });
      pendingSpace = false; idx++;
    }
    return { chunks: chunks, tokens: tokens };
  }

  function extractPhrases(lines, rawLines) {
    var stream = buildTokenStream(lines, rawLines);
    var chunks = stream.chunks, tokens = stream.tokens;
    if (!tokens.length) { return []; }
    var prevStart = -Infinity;
    for (var t = 0; t < tokens.length; t++) {
      var tk = tokens[t];
      if (tk.start < prevStart) { tk.start = prevStart; tk.end = Math.max(tk.end, tk.start + 1); }
      prevStart = tk.start;
    }
    var parts = [];
    for (var ci = 0; ci < chunks.length; ci++) { parts.push([]); }
    for (var ti = 0; ti < tokens.length; ti++) { parts[tokens[ti].lastChunk].push(tokens[ti]); }
    var phrases = [], cur = [], prevLine = null;
    for (ci = 0; ci < chunks.length; ci++) {
      var part = parts[ci];
      if (!part.length) { continue; }
      var cLine = chunks[ci].line;
      var lineChanged = cLine >= 0 && prevLine != null && cLine !== prevLine;
      var gap = cur.length ? (part[0].start - cur[cur.length - 1].end) : Infinity;
      if (cur.length && (lineChanged || gap > CAM.phraseGapMs || cur.length + part.length > CAM.maxPhraseChars)) {
        phrases.push(cur); cur = [];
      }
      if (cLine >= 0) { prevLine = cLine; }
      for (var k = 0; k < part.length; k++) { cur.push(part[k]); }
    }
    if (cur.length) { phrases.push(cur); }
    return phrases;
  }

  function allocFor(seq, C) {
    var rem = C, alloc = [];
    for (var i = 0; i < seq.length; i++) {
      var m = SMETA[seq[i]];
      if (i < seq.length - 1) {
        if (rem < m.cap) { return null; }
        alloc.push(m.cap); rem -= m.cap;
      } else {
        if (rem < m.tiles || rem > m.cap) { return null; }
        alloc.push(rem); rem = 0;
      }
    }
    return rem === 0 ? alloc : null;
  }

  function chooseShotSeq(chars, phraseIndex, avgGap, nextPhraseFirstCue) {
    var C = chars.length;
    /* 无孤岛分镜：单字句没有分镜能只填 1 个词位，退化用「聚集」首词位（其余词位跳过） */
    if (C <= 1) { return { seq: ['cluster'], alloc: [1] }; }
    var maxSegs = C <= 5 ? 1 : (C <= 22 ? 2 : 3);
    var cands = [];
    function collect(limit) {
      cands = [];
      function rec(seq) {
        if (seq.length > 0) {
          var alloc = allocFor(seq, C);
          if (alloc) {
            cands.push({ seq: seq.slice(), alloc: alloc, score: scoreSeq(seq, alloc, chars, nextPhraseFirstCue) });
          }
        }
        if (seq.length >= limit) { return; }
        for (var i = 0; i < SHOT_KEYS.length; i++) {
          var key = SHOT_KEYS[i];
          if (seq.length && seq[seq.length - 1] === key) { continue; }
          seq.push(key);
          rec(seq);
          seq.pop();
        }
      }
      rec([]);
    }
    collect(maxSegs);
    if (!cands.length && maxSegs < 3) { collect(3); }
    if (!cands.length && maxSegs < 2) { collect(3); }
    if (!cands.length) {
      /* 极端异常（字符数 > 最大容量）兜底：不丢字，截断到最大可容纳长度 */
      return { seq: ['row', 'curve', 'diag'], alloc: [12, 10, Math.max(4, Math.min(7, C - 22))] };
    }
    cands.sort(function (a, b) { return a.score - b.score; });
    var minScore = cands[0].score;
    var top = [];
    for (var k = 0; k < Math.min(4, cands.length); k++) {
      if (cands[k].score <= minScore + 4.5) { top.push(cands[k]); }
    }
    if (!top.length) { top.push(cands[0]); }
    return top[phraseIndex % top.length];
  }

  function scoreSeq(seq, alloc, chars, nextPhraseFirstCue) {
    var C = chars.length;
    var s = 0;
    if (seq.length === 1 && C > 5) { s += 40; }
    if (seq.length === 2 && C >= 10) { s += 8; }
    if (seq.length === 3 && C < 10) { s += 30; }
    if (seq.length === 3) { s -= 4; }
    var lm = SMETA[seq[seq.length - 1]];
    s += (lm.cap - alloc[alloc.length - 1]) * 2.5;
    /* 时间可行性：真实歌词连续时，段间过渡要落在「上一段末词落定后 → 下一段首词起唱」之间。
       多词段落之前若只剩一小截间隔，会被迫在末词还没入场就甩镜 —— 重罚。 */
    var segs = splitPhrase(chars, { seq: seq, alloc: alloc }, 0, 0);
    for (var j = 0; j < segs.length; j++) {
      var seg = segs[j], n = seg.tiles.length;
      var lastCue = seg.tiles[n - 1].cue, firstCue = seg.tiles[0].cue;
      var nextCue = j < segs.length - 1 ? segs[j + 1].tiles[0].cue
        : (nextPhraseFirstCue != null ? nextPhraseFirstCue : null);
      if (nextCue == null) { continue; }
      var gap = nextCue - lastCue;
      if (n > 1) {
        if (gap < 480) { s += 35 + (480 - gap) * 0.15; }
        if (gap < 380) { s += 38; }
      } else if (gap < 240) { s += 10 + (240 - gap) * 0.1; }
      var span = nextCue - firstCue, need = n * 170 + 100;
      if (span < need) { s += (need - span) * 0.06; }
    }
    return s;
  }

  function splitPhrase(chars, choice, phraseIdx, segIdxStart) {
    var pos = 0, segs = [];
    for (var si = 0; si < choice.seq.length; si++) {
      var key = choice.seq[si], shot = SHOTS[key], alloc = choice.alloc[si];
      var tiles = [], used = 0;
      for (var ti = 0; ti < shot.tiles.length; ti++) {
        var tpl = shot.tiles[ti];
        var slotLen = unitLen(tpl.slotText || tpl.text);
        var leftTiles = shot.tiles.length - ti - 1;
        var take = Math.min(slotLen, alloc - used - leftTiles);
        if (take < 1) { take = 1; }
        var cs = chars.slice(pos, pos + take);
        if (!cs.length) { continue; }   // 单字句退化：多余词位不生成空词块
        pos += take; used += take;
        tiles.push({
          order: tpl.order, slotText: tpl.slotText || tpl.text,
          text: joinUnits(cs),
          cue: cs[0].start, end: cs[cs.length - 1].end,
          x: tpl.x, y: tpl.y, scale: tpl.scale, rot: tpl.rot, tier: tpl.tier,
          a: tpl.a, d: tpl.d, chars: cs,
        });
      }
      segs.push({
        key: key, name: shot.name, phrase: phraseIdx, part: si, tileCount: shot.tiles.length,
        tiles: tiles,
      });
    }
    return segs;
  }

  function avgGapOf(chars) {
    var gs = [];
    for (var i = 1; i < chars.length; i++) {
      var d = chars[i].start - chars[i - 1].start;
      if (d > 0) { gs.push(d); }
    }
    var m = median(gs);
    return Number.isFinite(m) ? m : 300;
  }

  /* ── 7. 全局时间轴（按当前歌词重建）──────────────────────────────────── */
  var items = [], cams = [], camKeys = [], zoomKeys = [], shotWin = [], waves = [], segments = [];
  var rawKeys = [];
  var total = 0, timelineReady = false;
  var guardInfo = { rate: CAM.maxZoomRate, rawAmp: 0, cut: 0, ratio: 0, triggered: false, wordGap: CAM.wordGapRefMs };
  var timelineLinesSig = '';

  function resetTimeline() {
    items.length = 0; cams.length = 0; camKeys.length = 0; zoomKeys.length = 0;
    shotWin.length = 0; waves.length = 0; segments.length = 0; rawKeys.length = 0;
    total = 0; timelineReady = false;
    guardInfo = { rate: CAM.maxZoomRate, rawAmp: 0, cut: 0, ratio: 0, triggered: false, wordGap: CAM.wordGapRefMs };
  }

  function buildTimeline(lines, rawLines) {
    resetTimeline();
    lines = Array.isArray(lines) ? lines : [];
    var phrases = extractPhrases(lines, rawLines);
    if (!phrases.length) { return; }

    /* 1) 演出句 → 分镜段落（词位布局 + 真实时间） */
    var segs = [];
    for (var pi = 0; pi < phrases.length; pi++) {
      var ph = phrases[pi];
      var avg = avgGapOf(ph);
      var nextFirst = pi + 1 < phrases.length ? phrases[pi + 1][0].start : null;
      var choice = chooseShotSeq(ph, pi, avg, nextFirst);
      var built = splitPhrase(ph, choice, pi, segs.length);
      for (var bi = 0; bi < built.length; bi++) { segs.push(built[bi]); }
    }
    segments.length = 0;
    segs.forEach(function (seg, si) {
      seg.si = si;
      seg.firstCue = seg.tiles[0].cue;
      seg.lastCue = seg.tiles[seg.tiles.length - 1].cue;
      seg.firstCueRaw = seg.firstCue;
      seg.prelimStart = si === 0 ? Math.max(seg.firstCue, 240) : seg.firstCue;
      segments.push(seg);
    });

    /* 2) 段间过渡时间：落在「上一段末词落定后 → 下一段首词起唱」之间；
       真实歌词连续时收紧过渡时长，给上一段末词留出入场时间；长间奏时末词多停留，
       转场最晚只在起唱前 moveLeadMs 开始（与 moveMs 对齐，保证大步换镜有足够时间展开）。 */
    for (var si = 1; si < segs.length; si++) {
      var prev = segs[si - 1], cur = segs[si];
      var span = cur.firstCue - prev.prelimStart;
      var gap = Math.max(0, cur.firstCue - prev.lastCue);
      var reserve = Math.min(300, Math.max(120, gap * 0.45));
      var want = clamp(gap - reserve, CAM.moveMinMs, moveCap());
      var t1 = cur.firstCue;
      if (t1 <= prev.prelimStart + 8) { t1 = prev.prelimStart + 8; }
      var t0 = t1 - want;
      var minStart = prev.prelimStart + Math.min(120, Math.max(0, span) * 0.35);
      if (t0 < minStart) { t0 = minStart; }
      if (t0 >= t1 - 1) { t0 = Math.max(prev.prelimStart + 1, t1 - Math.max(1, Math.min(60, (t1 - prev.prelimStart) * 0.4))); }
      if (t0 >= t1) { t0 = t1 - 1; }
      cur.t0 = t0; cur.t1 = t1; cur.moveMs = t1 - t0;
      cur.trA = TRANS_SEQ[(si - 1) % TRANS_SEQ.length];
    }

    /* 3) 防眩晕档位：按真实词位间隔中位数压缩运镜幅度 */
    var tgaps = [];
    segs.forEach(function (seg) {
      for (var k = 1; k < seg.tiles.length; k++) {
        var d = seg.tiles[k].cue - seg.tiles[k - 1].cue;
        if (d > 0) { tgaps.push(d); }
      }
    });
    var wordGapMs = tgaps.length ? clamp(median(tgaps), 120, 1500) : CAM.wordGapRefMs;
    var comfort = clamp(wordGapMs / CAM.wordGapRefMs, CAM.comfortMin, 1);
    var zNear = 1 + (CAM.zNear - 1) * comfort;
    var zHero = zNear + CAM.heroZoom * comfort;
    var smallZ = CAM.smallZoom * comfort;
    var enterZ = CAM.enterZoom * comfort;
    var panK = comfort;

    /* 4) 每段词位布局 + 词条入场时间（有逐字/无逐字都已换算为字符时间） */
    segs.forEach(function (seg) {
      var sg = safeGather(seg.tiles, LAY.gather || 0.88);
      seg.g = sg.g; seg.C = sg.C; seg.gatherLimited = sg.limited; seg.overlapN = sg.overlapN || 0;
      var tiles = seg.tiles, n = tiles.length;
      var boxes = tiles.map(function (tl) { return H * 0.16 * tl.scale * (CAM.tierK[tl.tier] || 1); });
      var glyphs = tiles.map(function (tl, i) {
        return boxes[i] / Math.max(unitLen(tl.slotText), textWidthEm(tl.text)) * 0.94;
      });
      var sizes = glyphs.slice();
      var sorted = boxes.slice().sort(function (a, b) { return a - b; });
      var medBox = sorted[Math.floor(sorted.length / 2)];
      var maxGlyph = Math.max.apply(null, glyphs);
      var focusIdx = -1, bestGlyph = Infinity, fi;
      for (fi = 1; fi < n; fi++) { if (glyphs[fi] < bestGlyph) { bestGlyph = glyphs[fi]; focusIdx = fi; } }
      if (focusIdx > 0) {
        var smallEnough = glyphs[focusIdx] < maxGlyph * CAM.smallGlyphRatio
          || boxes[focusIdx] < medBox * CAM.smallRatio;
        if (!smallEnough) { focusIdx = -1; }
      }
      var isSmall = boxes.map(function (_, i) { return i === focusIdx; });
      var firstKind = n > 1 ? (glyphs[0] < maxGlyph * CAM.firstSmallRatio ? 'small'
        : (glyphs[0] >= maxGlyph * CAM.firstBigRatio ? 'big' : 'mid')) : 'mid';
      var zEnter = zNear + (firstKind === 'small' ? enterZ : (firstKind === 'big' ? -enterZ : 0));
      var settleMix = { none: 0, jump: 0, springX: 0 };
      function settleOf(oi, withCam) {
        if (withCam) { return 'none'; }
        if (oi === focusIdx) { return 'springX'; }
        var gg = glyphs[oi];
        if (gg >= maxGlyph * CAM.settleBigRatio) { return 'jump'; }
        if (gg < maxGlyph * CAM.settleSmallRatio) { return (oi % 2 === 0) ? 'jump' : 'none'; }
        return 'none';
      }
      seg.items = [];
      seg.enterEnds = [];
      tiles.forEach(function (tl, oi) {
        var withCam = (oi === 0 && seg.t0 != null);
        var ang = withCam ? seg.trA : tl.a;
        var rad = (ang + (withCam ? BASE_ANGLE : 0)) * Math.PI / 180;
        var distBase = (Math.abs(Math.cos(rad)) * W * 0.62 + Math.abs(Math.sin(rad)) * H * 0.70)
          * (withCam ? 1.0 : tl.d) * seg.g;
        var born, enterMs;
        if (withCam) {
          born = seg.t0; enterMs = seg.moveMs;
        } else if (oi === 0) {
          enterMs = clamp(seg.firstCue, 240, CAM.enterMs);
          born = Math.max(0, seg.firstCue - enterMs);
        } else {
          var budget;
          if (oi < n - 1) { budget = tiles[oi + 1].cue - tl.cue; }
          else {
            var nxt = segs[seg.si + 1];
            budget = nxt ? (nxt.t0 - tl.cue) : (CAM.enterMs / 0.82);
          }
          enterMs = clamp(budget * 0.82, 130, CAM.enterMs);
          if (!Number.isFinite(enterMs)) { enterMs = CAM.enterMs; }
          born = tl.cue;
        }
        var fx = seg.C.x + (tl.x * W - seg.C.x) * seg.g;
        var fy = seg.C.y + (tl.y * H - seg.C.y) * seg.g;
        var settleKind = settleOf(oi, withCam);
        settleMix[settleKind]++;
        var item = {
          shot: seg.si, order: tl.order, text: tl.text, slot: tl.slotText,
          fx: fx, fy: fy, fx0: tl.x * W, fy0: tl.y * H, wx: 0, wy: 0,
          size: sizes[oi], rot: tl.rot, box: boxes[oi], small: isSmall[oi], settle: settleKind,
          born: born, enterMs: enterMs, withCam: withCam, holdUntil: null,
          ease: withCam ? TRANS_EASE : 'cubic',
          dx: withCam ? 0 : Math.cos(rad) * distBase,
          dy: withCam ? 0 : Math.sin(rad) * distBase,
          dirName: withCam ? '由运镜带入' : '', ang: ang, rad: rad, distBase: distBase,
          exitAt: 0,
        };
        seg.items.push(item); items.push(item);
        seg.enterEnds.push(born + enterMs);
      });
      seg.boxes = boxes; seg.glyphs = glyphs; seg.maxGlyph = maxGlyph;
      seg.focusIdx = focusIdx; seg.firstKind = firstKind; seg.zEnter = zEnter;
      seg.settleMix = settleMix;
      seg.startT = seg.t0 != null ? seg.t1 : seg.enterEnds[0];
      seg.lastLanding = Math.max.apply(null, seg.enterEnds);
      seg.idealEnd = seg.lastLanding + CAM.holdMs;
      seg.zNear = zNear; seg.zHero = zHero; seg.smallZ = smallZ; seg.enterZ = enterZ; seg.panK = panK;
      seg.finalZ = zEnter; seg.finalOff = { x: 0, y: 0 };
      seg.finalCam = { x: 0, y: 0 };
      seg.localCam = [];
      seg.rawKeys = [];
      seg.heroIdx = -1; seg.frameIdxs = [];
      seg.leakGuard = null;
    });

    /* 5) 段内运镜可用窗口：到下一段转场起点或末词落定后 holdMs 为止 */
    segs.forEach(function (seg, i) {
      var next = segs[i + 1];
      var cap = next ? next.t0 : Infinity;
      var me = Math.min(seg.idealEnd, cap);
      if (me < seg.startT) { me = Math.min(seg.startT, cap); }
      if (me < seg.startT) { me = seg.startT; }
      seg.mEnd = me;
      /* 旧词退场：跟着换镜走——保到本段镜头的扫镜结束（t1）才淡完，被镜头带走而不是原地提前消失；
         末段无后续镜头时仍按 holdMs 定时退场。 */
      var ex = next ? next.t1 + 30 : (seg.lastCue + CAM.holdMs);
      if (ex < seg.lastCue + 30) { ex = seg.lastCue + 30; }
      seg.exitAt = ex;
    });
    total = segs[segs.length - 1].idealEnd + CAM.tailMs;

    /* 6) 段内运镜编排（缩放/跟拍/聚焦/收束/圆环） */
    rawKeys.push({ t: 0, z: 1, ease: 'linear', tag: '开场' });
    segs.forEach(function (seg) {
      planSegMotion(seg);
      for (var rk = 0; rk < seg.rawKeys.length; rk++) { rawKeys.push(seg.rawKeys[rk]); }
    });

    /* 7) 世界机位续接 + 转场守卫 + 输出全局 key */
    var worldCx = W / 2, worldCy = H / 2;
    var prevFinalZ = 1;
    var lastCamKeyT = 0, lastCamKeyX = W / 2, lastCamKeyY = H / 2;
    camKeys.push({ t: 0, x: W / 2, y: H / 2, ease: 'linear', tag: '开场' });
    function addCam(t, x, y, ease, tag) {
      if (!(t > 0)) { t = 0; }
      if (t < lastCamKeyT) { t = lastCamKeyT; }
      if (Math.abs(t - lastCamKeyT) < 0.5) {
        if (Math.abs(x - lastCamKeyX) < 0.01 && Math.abs(y - lastCamKeyY) < 0.01) { return; }
        var last = camKeys[camKeys.length - 1];
        last.x = x; last.y = y; last.ease = ease; last.tag = tag;
        lastCamKeyX = x; lastCamKeyY = y;
        return;
      }
      camKeys.push({ t: t, x: x, y: y, ease: ease || 'linear', tag: tag });
      lastCamKeyT = t; lastCamKeyX = x; lastCamKeyY = y;
    }
    segs.forEach(function (seg, si) {
      var baseX, baseY;
      if (si === 0) {
        baseX = W / 2; baseY = H / 2;
        seg.camT0 = null;
      } else {
        var a = TRANS_SEQ[(si - 1) % TRANS_SEQ.length];
        var ar = (a + BASE_ANGLE) * Math.PI / 180;
        var stepK = clamp(Math.pow(seg.moveMs / CAM.moveMs, 0.70), 0.20, 1);
        /* 位移按方向投影画面尺寸：水平 W、竖直 H×1.25（竖屏方向多留一点余量，
           快歌转场变短时旧词也能被镜头完整带出画）；斜向按两轴投影相加。 */
        var step = (Math.abs(Math.cos(ar)) * W + Math.abs(Math.sin(ar)) * H * 1.25) * (CAM.transStepScale || 1.0) * stepK;
        var camX0 = worldCx, camY0 = worldCy;
        var nx = camX0 + Math.cos(ar) * step, ny = camY0 + Math.sin(ar) * step;
        seg.trA = a; seg.trStep = step; seg.camT0 = seg.t0;
        cams.push({
          cam: si - 1, into: si, t0: seg.t0, t1: seg.t1, x0: camX0, y0: camY0, x1: nx, y1: ny,
          ang: a, moveMs: seg.moveMs, name: dirNameOf(a + BASE_ANGLE) + ' ' + Math.round(a) + '°',
        });
        addCam(seg.t0, camX0, camY0, 'linear', '过渡起点');
        addCam(seg.t1, nx, ny, TRANS_EASE, '镜头移向 ' + dirNameOf(a + BASE_ANGLE));
        baseX = nx; baseY = ny;
      }
      /* withCam 首词的遮挡守卫 + 世界坐标 */
      seg.items.forEach(function (it) {
        it.wx = baseX - W / 2 + it.fx;
        it.wy = baseY - H / 2 + it.fy;
        it.exitAt = seg.exitAt;
        if (!it.withCam) { return; }
        var rad = it.rad;
        var want = it.distBase;
        var wxc = baseX - W / 2 + it.fx, wyc = baseY - H / 2 + it.fy;
        var zEnter = seg.zEnter, moveMs = seg.moveMs;
        function outside(d) {
          var ddx = Math.cos(rad) * d, ddy = Math.sin(rad) * d;
          for (var q = 0; q <= 10; q++) {
            var p = P_GUARD * q / 10, e = easeByName(TRANS_EASE, p);
            var zz = lerp(prevFinalZ, zEnter, e) * 0.97;
            var cmx = lerp(camX0, baseX, e), cmy = lerp(camY0, baseY, e);
            var sx = W / 2 + (wxc + ddx * (1 - e) - cmx) * zz;
            var sy = H / 2 + (wyc + ddy * (1 - e) - cmy) * zz;
            var pad = it.size * lerp(T.glyph.scale0, 1, e) * zz * 2.0;
            if (!(sx < -pad || sx > W + pad || sy < -pad || sy > H + pad)) { return false; }
          }
          return true;
        }
        var dist = want;
        var outsideOk = outside(dist);
        it.dx = Math.cos(rad) * dist;
        it.dy = Math.sin(rad) * dist;
        it.holdUntil = Math.max(seg.t0 + moveMs * P_GUARD, seg.t1 - (CAM.revealLeadMs || 0));
        seg.leakGuard = {
          ok: true, outside: outsideOk, want: +want.toFixed(1), used: +dist.toFixed(1),
          holdUntil: it.holdUntil, camT0: seg.t0, camT1: seg.t1,
        };
      });
      /* 段内跟拍 key 平移世界基准 */
      seg.localCam.forEach(function (k) {
        addCam(k.t, baseX + k.ox, baseY + k.oy, k.ease, k.tag);
      });
      /* 圆环跟随落定：聚焦词 / 末词各一次（最多 2 次） */
      var ringDefs = [];
      if (seg.focusIdx > 0) { ringDefs.push({ kind: 'focus', it: seg.items[seg.focusIdx] }); }
      if (seg.focusIdx !== seg.items.length - 1) { ringDefs.push({ kind: 'last', it: seg.items[seg.items.length - 1] }); }
      ringDefs.forEach(function (r) {
        var it = r.it, V = T.wave;
        /* 到位即触发：词落到位那一刻就出发，不等随后的落定小动效（否则一出发就赶上转场） */
        var rb = it.born + it.enterMs;
        /* 圆环大小：小字触发的更小、大字（字高占比越大）触发的更大，再叠每环固定的随机抖动 */
        var rel = seg.maxGlyph > 0 ? clamp(it.size / seg.maxGlyph, 0, 1) : 0.5;
        var rnd = seeded(Math.round(it.born * 13) + it.order * 977 + si * 131 + 7)();
        var jit = 1 + (rnd * 2 - 1) * V.sizeJitter;
        var szK = clamp((it.small ? V.sizeSmall : V.sizeBase + V.sizeSpan * rel) * jit, 0.5, 1.5);
        r.t = rb;
        waves.push({ shot: si, order: it.order, kind: r.kind, born: rb,
          x: it.wx, y: it.wy, end: rb + V.lifeMs, sizeK: szK });
      });
      seg.rings = ringDefs;
      seg.finalCam = { x: baseX + seg.finalOff.x, y: baseY + seg.finalOff.y };
      shotWin.push({
        shot: si, key: seg.key, name: seg.name, phrase: seg.phrase,
        start: seg.startT, bornEnd: seg.lastLanding, end: seg.idealEnd, mEnd: seg.mEnd,
        camT0: seg.t0, camT1: seg.t1, moveMs: seg.moveMs,
        transName: si > 0 ? cams[cams.length - 1].name : null,
        focusIdx: seg.focusIdx, smallN: seg.focusIdx > 0 ? 1 : 0, leakGuard: seg.leakGuard,
        firstKind: seg.firstKind, zEnter: +seg.zEnter.toFixed(3), rings: ringDefs.length,
        settleMix: seg.settleMix, heroIdx: seg.heroIdx,
        frameIdxs: seg.frameIdxs.slice(), finalZ: +seg.finalZ.toFixed(3),
        frameTarget: { x: +seg.finalCam.x.toFixed(2), y: +seg.finalCam.y.toFixed(2) },
        finalOff: { x: +seg.finalOff.x.toFixed(1), y: +seg.finalOff.y.toFixed(1) },
        exitAt: seg.exitAt,
        ringAt: ringDefs.map(function (r) { return { kind: r.kind, order: r.it.order, t: Math.round(r.t) }; }),
      });
      prevFinalZ = seg.finalZ;
      worldCx = seg.finalCam.x; worldCy = seg.finalCam.y;
    });

    /* 8) 缩放关键帧限幅（防眩晕第 2 层） */
    var first = segs[0];
    if (first && first.items && first.items[0] && first.items[0].born > 1 && first.items[0].withCam === false) {
      rawKeys.push({ t: first.items[0].born, z: 1, ease: 'linear', tag: '入场等待' });
    }
    rawKeys.sort(function (a, b) { return a.t - b.t; });
    var uniq = [];
    rawKeys.forEach(function (k) {
      if (k.t < 0) { k.t = 0; }
      if (uniq.length && Math.abs(k.t - uniq[uniq.length - 1].t) < 0.5) {
        var p = uniq[uniq.length - 1];
        if (k.ease === 'linear' && Math.abs(k.z - p.z) < 1e-6) { return; }
        uniq[uniq.length - 1] = k;
      } else { uniq.push(k); }
    });
    if (!uniq.length) { uniq.push({ t: 0, z: 1, ease: 'linear' }); }
    if (uniq[0].t > 0) { uniq.unshift({ t: 0, z: 1, ease: 'linear' }); }
    var prevK = uniq[0], rawAmp = 0, cut = 0;
    zoomKeys.push({ t: prevK.t, z: prevK.z, ease: prevK.ease || 'linear', tag: prevK.tag });
    for (var k = 1; k < uniq.length; k++) {
      var key = uniq[k];
      var dt = Math.max(1, key.t - prevK.t);
      var wantZ = key.z - prevK.z;
      var maxDz = CAM.maxZoomRate * dt / easePeak(key.ease || 'cos');
      var got = clamp(wantZ, -maxDz, maxDz);
      rawAmp += Math.abs(wantZ); cut += Math.abs(wantZ) - Math.abs(got);
      var kk = { t: key.t, z: prevK.z + got, ease: key.ease || 'cos', tag: key.tag };
      zoomKeys.push(kk);
      prevK = kk;
    }
    guardInfo = {
      rate: CAM.maxZoomRate, rawAmp: +rawAmp.toFixed(3), cut: +cut.toFixed(3),
      ratio: rawAmp > 0 ? +(cut / rawAmp).toFixed(3) : 0,
      comfort: +comfort.toFixed(2), triggered: (cut > 0.002 || comfort < 0.999), wordGap: wordGapMs,
      phrases: phrases.length, segments: segs.length,
    };
    timelineReady = true;
  }

  /* 段内运镜编排：返回 seg.finalOff / finalZ，写入 seg.rawKeys（缩放）与 seg.localCam（平移偏移） */
  function planSegMotion(seg) {
    var s0 = seg.startT, lim = seg.mEnd;
    var items2 = seg.items, n = items2.length;
    var enterEnds = seg.enterEnds;
    var focusIdx = seg.focusIdx;
    var zEnter = seg.zEnter, zNear = seg.zNear, zHero = seg.zHero;
    var smallZ = seg.smallZ, enterZ = seg.enterZ, panK = seg.panK;
    var finalZ = zEnter, finalOff = { x: 0, y: 0 }, heroIdx = -1, frameIdxsShot = [];
    var raw = seg.rawKeys = [], local = seg.localCam = [];
    var lastPan = { x: 0, y: 0 };
    function rkey(t, z, ease, tag) {
      if (!(t > s0 + 0.5)) { t = s0 + 0.5; }
      if (t > lim) { t = lim; }
      if (lim <= s0 + 0.25) { return; }
      raw.push({ t: t, z: z, ease: ease || 'cos', tag: tag });
    }
    function ckey(t, ox, oy, ease, tag) {
      if (!(t > s0 + 0.5)) { t = s0 + 0.5; }
      if (t > lim) { t = lim; }
      if (lim <= s0 + 0.25) { return; }
      local.push({ t: t, ox: ox, oy: oy, ease: ease || 'cos', tag: tag });
      lastPan = { x: ox, y: oy };
    }
    function offOf(idx) {
      return { x: (items2[idx].fx - W / 2) * panK, y: (items2[idx].fy - H / 2) * panK };
    }
    function lerpOff(a, b, k) { return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k }; }
    function frameOffFor(idxs) {
      var x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      idxs.forEach(function (oi) {
        var it = items2[oi], rr = it.rot * Math.PI / 180;
        var hw = textWidthEm(it.text) * it.size / 2, hh = it.size * 0.55;
        var ew = Math.abs(hw * Math.cos(rr)) + Math.abs(hh * Math.sin(rr));
        var eh = Math.abs(hw * Math.sin(rr)) + Math.abs(hh * Math.cos(rr));
        x0 = Math.min(x0, it.fx - ew); x1 = Math.max(x1, it.fx + ew);
        y0 = Math.min(y0, it.fy - eh); y1 = Math.max(y1, it.fy + eh);
      });
      var bw = Math.max(1, x1 - x0), bh = Math.max(1, y1 - y0);
      return {
        x: ((x0 + x1) / 2 - W / 2) * panK, y: ((y0 + y1) / 2 - H / 2) * panK,
        w: bw, h: bh,
        fitZ: Math.min((W - 2 * CAM.frameMargin) / bw, (H - 2 * CAM.frameMargin) / bh),
      };
    }

    var enterTag = seg.firstKind === 'small' ? '首词落定 · 甩入小字近景'
      : (seg.firstKind === 'big' ? '首词落定 · 甩出大字远景' : '首词落定 · 甩入近景');
    raw.push({ t: s0, z: zEnter, ease: TRANS_EASE, tag: enterTag });

    var canMove = lim > s0 + 24;
    /* 结构化跳过：小字聚焦→收束完整编排需要 punchMs + focusHoldMs + heroMs；
       剩余窗口不够（rem ≤ 140 或 rem < need）就不拆「聚焦段 + 收束段」，整段跳过聚焦阶段，只做一次单段收束。 */
    var needHero = CAM.punchMs + CAM.focusHoldMs + CAM.heroMs;
    var remFocus = focusIdx > 0 ? lim - enterEnds[focusIdx] : 0;
    var skipFocusStage = focusIdx > 0 && focusIdx < n - 1 && smallZ > 0 && canMove
      && remFocus > 140 && remFocus < needHero;
    if (focusIdx > 0 && smallZ > 0 && canMove && !skipFocusStage) {
      var zFocus = zNear + smallZ;
      var fLand = enterEnds[focusIdx];
      var fOff = offOf(focusIdx);
      var rem = lim - fLand;
      if (rem > 140) {
        if (focusIdx < n - 1) {
          var need = CAM.punchMs + CAM.focusHoldMs + CAM.heroMs;
          var k = Math.min(1, rem / need);
          var punch = CAM.punchMs * k, fhold = CAM.focusHoldMs * k, hero = CAM.heroMs * k;
          var fSettled = fLand + punch;
          var wStart = fSettled + fhold;
          var wEnd = Math.min(wStart + hero, lim);
          var frameIdxs = [n - 1];
          for (var fi2 = 1; fi2 < n - 1; fi2++) {
            if (enterEnds[fi2] > wStart) { frameIdxs.push(fi2); }
          }
          frameIdxs.sort(function (a, b) { return a - b; });
          var hFrame = frameOffFor(frameIdxs);
          var hOff = { x: hFrame.x, y: hFrame.y };
          var zHeroF = Math.min(zHero, hFrame.fitZ);
          var hasHold = lim - wEnd >= 120;
          var pGrad = lerpOff(fOff, hOff, 0.12);
          var panWhipTo = hasHold ? lerpOff(fOff, hOff, 0.88) : hOff;
          /* 限速：起势缓移 + 收束甩镜若超速，先降缓动；连 linear 都放不下就跳过整段收束，镜头留在小字聚焦位 */
          var gradEase = legalPanEase(pGrad.x - fOff.x, pGrad.y - fOff.y, wStart - fSettled, 'cos');
          var heroFrom = gradEase ? pGrad : fOff;
          var heroT0 = gradEase ? wStart : fSettled;
          var heroEase = legalPanEase(panWhipTo.x - heroFrom.x, panWhipTo.y - heroFrom.y, wEnd - heroT0, 'whip');
          frameIdxsShot = heroEase ? frameIdxs : [focusIdx];
          var preBig = -1;
          if (zEnter > zNear + 1e-6) {
            for (var pbi = 1; pbi < focusIdx; pbi++) {
              if (seg.glyphs[pbi] >= seg.maxGlyph * CAM.bigWordRatio) { preBig = pbi; break; }
            }
          }
          if (preBig > 0) {
            var zWide = zNear - enterZ;
            var pbT = enterEnds[preBig], pbHold = pbT - CAM.pullMs;
            if (pbHold > s0 + 30 && pbHold < lim) {
              rkey(pbHold, zEnter + CAM.entryCreepZ, 'cos', '入场缓推');
            }
            if (pbT > s0 + 30 && pbT < lim) {
              rkey(pbT, zWide, 'whip', '大字到位 · 甩开让位');
            }
            if (fLand > pbT + 30 && fLand < lim) {
              rkey(fLand, zWide + (zFocus - zWide) * 0.12, 'cos', '回焦缓推');
            }
          } else if (fLand > s0 + 30 && fLand < lim) {
            rkey(fLand, zEnter + Math.min(CAM.entryCreepZ, Math.max(0, (zFocus - zEnter) * 0.18)), 'cos', '入场缓推');
          }
          rkey(fSettled, zFocus, 'back', '小字聚焦 · 突然拉近');
          var slideIn = fLand > s0 + 30 && fLand < lim;
          var slideEase = slideIn ? legalPanEase(fOff.x * 0.5, fOff.y * 0.5, fLand - s0, 'cos') : null;
          if (slideEase) { ckey(fLand, fOff.x * 0.5, fOff.y * 0.5, slideEase, '入场滑向小字'); }
          var settleEase = slideEase
            ? legalPanEase(fOff.x * 0.5, fOff.y * 0.5, fSettled - fLand, 'cubic')
            : legalPanEase(fOff.x, fOff.y, fSettled - s0, 'cubic');
          if (settleEase) { ckey(fSettled, fOff.x, fOff.y, settleEase, '小字聚焦 · 镜头跟到词上'); }
          rkey(wStart, zFocus + CAM.focusHoldCreepZ, 'cos', '聚焦缓推');
          if (heroEase) {
            raw.push({ t: wEnd, z: zHeroF - (hasHold ? CAM.heroCreepZ : 0), ease: heroEase, tag: '收束末词 · 甩近跟随' });
            if (hasHold) { rkey(lim, zHeroF, 'cos', '收束缓推 · 落定'); }
            else { rkey(lim, zHeroF, 'linear', '落定停留'); }
            if (gradEase) { ckey(wStart, pGrad.x, pGrad.y, gradEase, '聚焦缓移 · 向末词起势'); }
            ckey(wEnd, panWhipTo.x, panWhipTo.y, heroEase, '收束末词 · 镜头甩到末词');
            if (hasHold) { ckey(lim, hOff.x, hOff.y, 'cos', '收束缓推 · 落定'); }
            finalOff = hOff; finalZ = zHeroF; heroIdx = n - 1;
          } else {
            rkey(lim, zFocus + CAM.focusHoldCreepZ, 'linear', '落定停留');
            finalOff = lastPan; finalZ = zFocus + CAM.focusHoldCreepZ; heroIdx = focusIdx;
          }
        } else {
          var punch2 = Math.min(CAM.punchMs, Math.max(40, rem * 0.35));
          var fSettled2 = fLand + punch2;
          var panCreep = lim - fSettled2 >= 150;
          var fPanEnd = panCreep ? { x: fOff.x * 0.90, y: fOff.y * 0.90 } : fOff;
          var fEase = legalPanEase(fPanEnd.x, fPanEnd.y, fSettled2 - s0, 'cubic');
          if (fEase) {
            ckey(fSettled2, fPanEnd.x, fPanEnd.y, fEase, '小字聚焦 · 镜头跟到词上');
            if (panCreep) { ckey(lim, fOff.x, fOff.y, 'cos', '聚焦收尾 · 缓慢推近'); }
            rkey(fSettled2, zFocus, 'back', '小字聚焦 · 突然拉近');
            rkey(lim, zFocus + CAM.focusCreepZ, 'cos', '聚焦收尾 · 缓慢推近');
            finalOff = fOff; finalZ = zFocus + CAM.focusCreepZ; heroIdx = focusIdx;
            frameIdxsShot = [focusIdx];
          } else {
            /* 限速跳过：聚焦滑移放不进窗口，保持入场机位 */
            rkey(lim, zEnter, 'linear', '落定停留');
            finalOff = { x: 0, y: 0 }; finalZ = zEnter; heroIdx = -1; frameIdxsShot = [];
          }
        }
      } else {
        if (focusIdx < n - 1) {
          var frameIdxsB = [n - 1];
          for (var fiB = 1; fiB < n - 1; fiB++) { if (enterEnds[fiB] > lim - CAM.heroMs) { frameIdxsB.push(fiB); } }
          frameIdxsB.sort(function (a, b) { return a - b; });
          var hFrameB = frameOffFor(frameIdxsB);
          var hOffB = { x: hFrameB.x, y: hFrameB.y };
          var zHB = Math.min(zHero, hFrameB.fitZ);
          var heroEaseB = legalPanEase(hOffB.x, hOffB.y, lim - s0, 'whip');
          if (heroEaseB) {
            rkey(lim, zHB, heroEaseB, '收束末词');
            ckey(lim, hOffB.x, hOffB.y, heroEaseB, '收束末词');
            finalOff = hOffB; finalZ = zHB; heroIdx = n - 1; frameIdxsShot = frameIdxsB;
          } else {
            /* 限速跳过：剩余窗口放不下收束，保持入场机位 */
            rkey(lim, zEnter, 'linear', '落定停留');
            finalOff = { x: 0, y: 0 }; finalZ = zEnter; heroIdx = -1;
          }
        } else {
          var focusEaseB = legalPanEase(fOff.x, fOff.y, lim - s0, 'cubic');
          if (focusEaseB) {
            rkey(lim, zFocus, 'back', '小字聚焦 · 突然拉近');
            ckey(lim, fOff.x, fOff.y, focusEaseB, '小字聚焦');
            finalOff = fOff; finalZ = zFocus; heroIdx = focusIdx; frameIdxsShot = [focusIdx];
          } else {
            rkey(lim, zEnter, 'linear', '落定停留');
            finalOff = { x: 0, y: 0 }; finalZ = zEnter; heroIdx = -1;
          }
        }
      }
    } else if ((focusIdx > 0 && smallZ > 0 && canMove && skipFocusStage) || (n > 1 && canMove)) {
      var hStart = Math.max(s0 + 1, enterEnds[n - 1] - CAM.heroMs);
      var hEnd = Math.min(enterEnds[n - 1], lim);
      if (hEnd <= s0 + 30) { hEnd = lim; }
      var frameIdxs2 = [n - 1];
      for (var fi3 = 1; fi3 < n - 1; fi3++) {
        if (enterEnds[fi3] > hStart) { frameIdxs2.push(fi3); }
      }
      frameIdxs2.sort(function (a, b) { return a - b; });
      var hFrame2 = frameOffFor(frameIdxs2);
      var hOff2 = { x: hFrame2.x, y: hFrame2.y };
      var zHeroF2 = Math.min(zHero, hFrame2.fitZ);
      var hasHold2 = (lim - hEnd >= 120) && (hEnd > s0 + 20);
      var creepOn = hStart > s0 + 30 && hStart < hEnd;
      var creepFrom = creepOn ? { x: hOff2.x * 0.10, y: hOff2.y * 0.10 } : { x: 0, y: 0 };
      var creepT = creepOn ? hStart : s0;
      var panWhipTo2 = hasHold2 ? { x: hOff2.x * 0.88, y: hOff2.y * 0.88 } : hOff2;
      var heroEase2 = (hEnd > s0 + 20)
        ? legalPanEase(panWhipTo2.x - creepFrom.x, panWhipTo2.y - creepFrom.y, hEnd - creepT, 'whip')
        : null;
      if (heroEase2) {
        frameIdxsShot = frameIdxs2;
        if (creepOn) {
          rkey(hStart, zEnter + CAM.entryCreepZ, 'cos', '入场缓推');
          ckey(hStart, creepFrom.x, creepFrom.y, 'cos', '入场缓移 · 移向末词');
        }
        raw.push({ t: hEnd, z: zHeroF2 - (hasHold2 ? CAM.heroCreepZ : 0), ease: heroEase2, tag: '收束末词 · 甩近跟随' });
        if (hasHold2) { rkey(lim, zHeroF2, 'cos', '收束缓推 · 落定'); }
        else { rkey(lim, zHeroF2, 'linear', '落定停留'); }
        ckey(hEnd, panWhipTo2.x, panWhipTo2.y, heroEase2, '收束末词 · 镜头甩到末词');
        if (hasHold2) { ckey(lim, hOff2.x, hOff2.y, 'cos', '收束缓推 · 落定'); }
        finalOff = hOff2; finalZ = zHeroF2; heroIdx = n - 1;
      } else {
        /* 限速跳过：收束甩镜连 linear 都超速，保持入场机位 */
        rkey(lim, zEnter, 'linear', '落定停留');
        finalOff = { x: 0, y: 0 }; finalZ = zEnter;
      }
    } else {
      /* 单词（单字句退化）：恒定近景不走位，只保留常驻浮动 */
      if (lim > s0 + 1) { raw.push({ t: lim, z: finalZ, ease: 'linear', tag: '落定停留' }); }
      finalOff = { x: 0, y: 0 };
    }
    seg.finalZ = finalZ; seg.finalOff = finalOff; seg.heroIdx = heroIdx;
    seg.frameIdxs = frameIdxsShot;
  }

  /* ── 8. 相机求值 ─────────────────────────────────────────────────── */
  function evalKey(keys, t, props, easeKey) {
    if (!keys.length) { return null; }
    if (t <= keys[0].t) { return keys[0]; }
    var lo = 0, hi = keys.length - 1;
    if (t >= keys[hi].t) { return keys[hi]; }
    while (lo + 1 < hi) {
      var mid = (lo + hi) >> 1;
      if (keys[mid].t <= t) { lo = mid; } else { hi = mid; }
    }
    var a = keys[lo], b = keys[hi];
    var p = clamp((t - a.t) / Math.max(1, b.t - a.t), 0, 1);
    var e = easeByName(b[easeKey] || 'linear', p);
    var out = { t: t };
    for (var i = 0; i < props.length; i++) {
      var prop = props[i];
      out[prop] = a[prop] + (b[prop] - a[prop]) * e;
    }
    out.ease = b[easeKey];
    out.tag = b.tag;
    return out;
  }
  function zoomAt(t) {
    var k = evalKey(zoomKeys, t, ['z'], 'ease');
    return k ? k.z : 1;
  }
  function camAtRaw(t) {
    var k = evalKey(camKeys, t, ['x', 'y'], 'ease');
    return { x: k ? k.x : W / 2, y: k ? k.y : H / 2, zoom: zoomAt(t), rot: 0 };
  }
  var FLOAT_PERIOD = 25560;
  function floatAt(t) {
    var u = (t / FLOAT_PERIOD) * Math.PI * 2;
    return {
      x: CAM.floatPanX * (0.70 * Math.sin(u * 3 + 0.4) + 0.24 * Math.sin(u * 7 + 1.7) + 0.08 * Math.sin(u * 13 + 0.9)),
      y: CAM.floatPanY * (0.68 * Math.sin(u * 2 + 2.2) + 0.26 * Math.sin(u * 5 + 0.6) + 0.08 * Math.sin(u * 11 + 1.4)),
      z: CAM.floatZoom * (0.68 * Math.sin(u * 3 + 0.9) + 0.32 * Math.sin(u * 8 + 2.4)),
      rot: CAM.floatRoll * (0.64 * Math.sin(u * 4 + 1.0) + 0.36 * Math.sin(u * 10 + 0.2)),
    };
  }
  function transMask(t) {
    var m = 1, edge = 420;
    for (var i = 0; i < cams.length; i++) {
      var c = cams[i], v = 1;
      if (t >= c.t0 && t <= c.t1) { v = 0; }
      else if (t > c.t0 - edge && t < c.t0) { var p = (t - (c.t0 - edge)) / edge, s = p * p * (3 - 2 * p); v = 1 - s; }
      else if (t > c.t1 && t < c.t1 + edge) { var p2 = 1 - (t - c.t1) / edge, s2 = p2 * p2 * (3 - 2 * p2); v = 1 - s2; }
      if (v < m) { m = v; }
    }
    return m;
  }
  function shotAt(t) {
    var si = 0;
    for (var i = 0; i < shotWin.length; i++) { if (t >= shotWin[i].start) { si = i; } }
    return si;
  }
  function camAtView(t) {
    var c = camAtRaw(t);
    var f = floatAt(t), tm = transMask(t);
    c.x += f.x; c.y += f.y;
    c.rot = f.rot;
    var hasShot = shotWin.length > 0;
    var si = hasShot ? shotAt(t) : -1;
    var breathe = hasShot ? tm : 0;
    c.zoom *= 1 + f.z * breathe;
    return c;
  }

  /* ── 9. 渲染 ─────────────────────────────────────────────────────── */
  function makeDots() {
    var r = seeded(20261223 + 1237), o = [], D = T.dots;
    for (var k = 0; k < D.count; k++) {
      o.push({
        x: lerp(D.spreadX[0], D.spreadX[1], r()) * W,
        y: lerp(D.spreadY[0], D.spreadY[1], r()) * H,
        r: lerp(D.minR, D.maxR, Math.pow(r(), D.bias)),
        a: lerp(0.35, 1, r()), dx: r() * Math.PI * 2,
      });
    }
    return o;
  }
  function phaseAt(t) {
    var i = (Math.floor((t - T.phaseStartMs) / (T.phaseMs[0] + T.phaseMs[1])) % 2 + 2) % 2;
    return T.phases[i];
  }
  function hueAt(t, ph) { return ph.hue0 + ph.span * (0.5 + 0.5 * Math.sin(2 * Math.PI * t / 2600)); }
  function bandColorAt(u, shift) {
    var b = T.neon.band, nb = b.length - 1;
    var f = (((u + shift) / T.neon.period) % 1 + 1) % 1, x = f * nb, i0 = Math.floor(x);
    return lerp(b[i0], b[i0 + 1], x - i0);
  }
  function marqueeGradient(ctx, t) {
    var N = T.neon, span = W + H;
    var shift = ((t / N.scrollMs) % 1 + 1) % 1 * N.period;
    var grad = ctx.createLinearGradient(0, 0, span / 2, span / 2), nb = N.band.length - 1, step = N.period / nb, u;
    grad.addColorStop(0, hsla(bandColorAt(0, shift), N.sat, N.light, 1));
    u = step - (shift % step); if (u <= 0) { u += step; }
    for (; u < span; u += step) { grad.addColorStop(u / span, hsla(bandColorAt(u, shift), N.sat, N.light, 1)); }
    grad.addColorStop(1, hsla(bandColorAt(span, shift), N.sat, N.light, 1));
    return grad;
  }
  function rotPoint(x, y, deg) {
    if (!deg) { return { x: x, y: y }; }
    var r = deg * Math.PI / 180, c = Math.cos(r), s = Math.sin(r), dx = x - W / 2, dy = y - H / 2;
    return { x: W / 2 + dx * c - dy * s, y: H / 2 + dx * s + dy * c };
  }
  function paintDots(g, t, cam, dots) {
    var D = T.dots, par = D.parallax, parY = D.parallaxY || par;
    var span = W * 1.3, off = -0.15 * W, spanY = H * 1.3, offY = -0.15 * H;
    var zs = 1 + ((cam.zoom || 1) - 1) * D.zoomParallax;
    g.save();
    for (var k = 0; k < dots.length; k++) {
      var d = dots[k];
      var raw = d.x - cam.x * par - off + Math.sin(t / 2200 + d.dx) * D.drift;
      var x = ((raw % span) + span) % span + off;
      var rawY = d.y - cam.y * parY + Math.cos(t / 2600 + d.dx) * D.drift * 0.6 - offY;
      var y = ((rawY % spanY) + spanY) % spanY + offY;
      x = W / 2 + (x - W / 2) * zs; y = H / 2 + (y - H / 2) * zs;
      var pr = rotPoint(x, y, cam.rot || 0); x = pr.x; y = pr.y;
      g.globalAlpha = clamp(d.a * D.alpha, 0, 1); g.fillStyle = '#fff';
      if (d.r > 2.6) { g.shadowColor = 'rgba(255,255,255,0.6)'; g.shadowBlur = D.glow; } else { g.shadowBlur = 0; }
      g.beginPath(); g.arc(x, y, d.r * (1 + ((cam.zoom || 1) - 1) * (D.zoomR || 0)), 0, Math.PI * 2); g.fill();
    }
    g.restore();
  }
  function ringPath(ctx, cx, cy, r, hole) {
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2);
    if (hole > 0.5) { ctx.moveTo(cx + hole, cy); ctx.arc(cx, cy, hole, 0, Math.PI * 2, true); }
  }
  function paintWaves(ctx, t, cam) {
    var V = T.wave, N = T.neon;
    for (var k = waves.length - 1; k >= 0; k--) {
      var w = waves[k], prog = (t - w.born) / Math.max(1, w.end - w.born);
      if (prog < 0 || prog >= 1) { continue; }
      var pc = rotPoint(W / 2 + (w.x - cam.x) * cam.zoom, H / 2 + (w.y - cam.y) * cam.zoom, cam.rot || 0);
      var cx = pc.x, cy = pc.y;
      var e = easeOutQuad(prog), r = H * lerp(V.r0, V.r1, e) * cam.zoom * (w.sizeK || 1);
      var q = clamp((prog - V.solidUntil) / (1 - V.solidUntil), 0, 1);
      var thick = lerp(1, V.thickEnd, Math.pow(q, V.thinPow)), hole = r * (1 - thick);
      var a = Math.pow(1 - prog, 1.05);
      ctx.save(); ctx.translate(cx, cy); ctx.fillStyle = '#fff'; ctx.shadowColor = '#fff';
      ctx.globalAlpha = a * N.backlight * 0.75 * N.underAlpha; ctx.shadowBlur = V.glow * 1.9;
      ringPath(ctx, 0, 0, r, hole); ctx.fill('evenodd');
      ctx.globalAlpha = a * N.underAlpha; ctx.shadowBlur = V.glow;
      ringPath(ctx, 0, 0, r, hole); ctx.fill('evenodd'); ctx.restore();
    }
  }
  function drawGlyph(ctx, text, x, y, size, rot, alpha, dir, motion, sx, sy, fontCss) {
    var G = T.glyph, N = T.neon;
    ctx.save(); ctx.translate(x, y); ctx.scale(sx || 1, sy || 1); ctx.rotate(rot * Math.PI / 180);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = G.fontWeight + ' ' + size.toFixed(1) + 'px ' + fontCss;
    ctx.fillStyle = '#fff'; ctx.shadowColor = '#fff';
    var layers = Math.round(G.blurLayers * motion);
    for (var k = layers; k >= 1; k--) {
      var off = k * size * 0.05 * motion;
      ctx.save(); ctx.globalAlpha = alpha * G.blurAlpha * (1 - k / (layers + 1));
      ctx.shadowBlur = 0; ctx.fillText(text, -Math.cos(dir) * off, -Math.sin(dir) * off); ctx.restore();
    }
    ctx.save(); ctx.globalAlpha = alpha * N.backlight; ctx.shadowBlur = G.backlightBlur;
    ctx.fillText(text, 0, 0); ctx.restore();
    ctx.globalAlpha = alpha; ctx.shadowBlur = G.glow; ctx.fillText(text, 0, 0); ctx.restore();
  }
  function itemPose(it, t) {
    var age = t - it.born, p = clamp(age / it.enterMs, 0, 1);
    var e = easeByName(it.ease, p);
    var x = it.wx + it.dx * (1 - e), y = it.wy + it.dy * (1 - e);
    var rot = it.rot + (1 - e) * 8, sx = 1, sy = 1, wa = age - it.enterMs;
    if (wa > 0) {
      if (it.settle === 'jump') {
        var st = T.glyph.settle, env = Math.exp(-wa / st.decayMs), ph = wa / 1000 * st.hz * 2 * Math.PI;
        var jump = st.jumpY * Math.abs(Math.sin(ph / 2)) * env, rr = rot * Math.PI / 180, c = Math.cos(ph) * env;
        x += Math.sin(rr) * jump; y -= Math.cos(rr) * jump;
        sx = 1 + st.squash * c; sy = 1 - st.squashY * c;
      } else if (it.settle === 'springX') {
        var sp = T.glyph.spring, ev = Math.exp(-wa / sp.decayMs), ph2 = wa / 1000 * sp.hz * 2 * Math.PI, kk = Math.sin(ph2) * ev;
        sx = 1 + sp.amp * kk; sy = 1 - sp.counter * sp.amp * kk;
      }
    }
    return { x: x, y: y, rot: rot, sx: sx, sy: sy, e: e, age: age };
  }
  function paintGlyphs(ctx, t, cam, fontCss) {
    for (var k = 0; k < items.length; k++) {
      var it = items[k];
      if (t < it.born || t > it.exitAt) { continue; }
      if (it.holdUntil != null && t < it.holdUntil) { continue; }
      var pose = itemPose(it, t), kk = cam.zoom, crot = cam.rot || 0;
      var p0 = rotPoint(W / 2 + (pose.x - cam.x) * kk, H / 2 + (pose.y - cam.y) * kk, crot);
      var sx = p0.x, sy = p0.y;
      var size = it.size * lerp(T.glyph.scale0, 1, pose.e) * kk;
      var cull = size * Math.max(3.2, textWidthEm(it.text) * 0.55);
      if (sx < -cull || sx > W + cull || sy < -cull || sy > H + cull) { continue; }
      var alpha = clamp(pose.age / 90, 0, 1);
      var fade = clamp((it.exitAt - t) / CAM.exitFadeMs, 0, 1);
      alpha *= fade;
      if (alpha <= 0.001) { continue; }
      var dir = Math.atan2(it.dy, it.dx);
      drawGlyph(ctx, it.text, sx, sy, size, pose.rot + crot, alpha, dir, 1 - pose.e, pose.sx, pose.sy, fontCss);
    }
  }

  /* ── 10. 引擎实例 ────────────────────────────────────────────────── */
  window.NeonHalo = {
    create: function (opts) {
      opts = opts || {};
      var host = opts.host;
      var dpr = Number(opts.dpr) || T.dpr || 1;
      var clock = typeof opts.clock === 'function' ? opts.clock : function () { return 0; };
      var canvas = document.createElement('canvas');
      canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
      canvas.style.width = W + 'px'; canvas.style.height = H + 'px';
      if (host) { host.appendChild(canvas); }
      var g = canvas.getContext('2d');
      var mask = document.createElement('canvas');
      mask.width = canvas.width; mask.height = canvas.height;
      var mg = mask.getContext('2d');
      var dots = makeDots();
      var baseFontCss = '"Microsoft YaHei","PingFang SC",sans-serif';
      var fontCss = baseFontCss;
      var running = false, destroyed = false, raf = 0, lastT = -1;
      var api = null;

      function setLines(lines, rawLines) {
        if (destroyed) { return; }
        buildTimeline(lines, rawLines);
        lastT = -1;
        if (!running) { paint(clock()); }
      }
      function setFont(fam) {
        var f = fam ? String(fam).replace(/"/g, '') : '';
        fontCss = f ? ('"' + f + '",' + baseFontCss) : baseFontCss;
      }
      function paint(t) {
        if (!canvas || !g) { return; }
        t = Number(t) || 0;
        var cam = camAtView(t);
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.clearRect(0, 0, canvas.width, canvas.height);
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        paintDots(g, t, cam, dots);
        mg.setTransform(1, 0, 0, 1, 0, 0);
        mg.clearRect(0, 0, mask.width, mask.height);
        mg.setTransform(dpr, 0, 0, dpr, 0, 0);
        paintWaves(mg, t, cam);
        paintGlyphs(mg, t, cam, fontCss);
        mg.globalCompositeOperation = 'source-in';
        mg.fillStyle = marqueeGradient(mg, t);
        mg.fillRect(0, 0, W, H);
        mg.globalCompositeOperation = 'source-over';
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.drawImage(mask, 0, 0);
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
      function tick() {
        if (!running || destroyed) { return; }
        var t = clock();
        if (t !== lastT) { paint(t); lastT = t; }
        raf = requestAnimationFrame(tick);
      }
      function start() {
        if (running || destroyed) { return; }
        running = true; tick();
      }
      function stop() {
        running = false;
        if (raf) { cancelAnimationFrame(raf); raf = 0; }
      }
      function destroy() {
        stop(); destroyed = true;
        resetTimeline();
        if (canvas && canvas.parentNode) { canvas.parentNode.removeChild(canvas); }
        canvas = null; g = null; mask = null; mg = null;
      }

      api = {
        canvas: canvas,
        start: start, stop: stop, paint: paint, destroy: destroy,
        setLines: setLines, setFont: setFont,
        items: items, cams: cams, camKeys: camKeys, zoomKeys: zoomKeys,
        shotWin: shotWin, waves: waves, segments: segments, dots: dots,
        P_GUARD: P_GUARD, R: CAM,
        camAt: camAtView, camPath: camAtRaw, floatAt: floatAt, transMask: transMask,
        dotPositions: function (t) {
          var cam = camAtView(t), D = T.dots, par = D.parallax, parY = D.parallaxY || par;
          var span = W * 1.3, off = -0.15 * W, spanY = H * 1.3, offY = -0.15 * H;
          var zs = 1 + ((cam.zoom || 1) - 1) * D.zoomParallax;
          return dots.map(function (d) {
            var raw = d.x - cam.x * par - off + Math.sin(t / 2200 + d.dx) * D.drift;
            var x = ((raw % span) + span) % span + off;
            var rawY = d.y - cam.y * parY + Math.cos(t / 2600 + d.dx) * D.drift * 0.6 - offY;
            var y = ((rawY % spanY) + spanY) % spanY + offY;
            x = W / 2 + (x - W / 2) * zs; y = H / 2 + (y - H / 2) * zs;
            return rotPoint(x, y, cam.rot || 0);
          });
        },
        state: function () {
          return {
            ready: timelineReady, items: items.length, segments: segments.length,
            shots: shotWin.length, waves: waves.length, total: Math.round(total),
            running: running, comfort: guardInfo.comfort, wordGap: guardInfo.wordGap,
            phrases: guardInfo.phrases || 0,
          };
        },
        info: function () {
          return {
            ready: timelineReady, total: total, guard: guardInfo,
            segments: segments.map(function (s) {
              return {
                shot: s.si, key: s.key, phrase: s.phrase, part: s.part,
                chars: s.tiles.reduce(function (a, t) { return a + t.text.length; }, 0),
                units: s.tiles.reduce(function (a, t) { return a + t.chars.length; }, 0),
                text: joinUnits(s.tiles.reduce(function (a, t) { return a.concat(t.chars); }, [])),
                tiles: s.tiles.map(function (t, i) {
                  var it = s.items[i];
                  return {
                    order: t.order, text: t.text, units: t.chars.length,
                    cue: +t.cue.toFixed(1), born: +it.born.toFixed(1),
                    enterMs: +it.enterMs.toFixed(1), withCam: it.withCam, small: it.small,
                    settle: it.settle, fx: +it.fx.toFixed(1), fy: +it.fy.toFixed(1),
                    exitAt: +it.exitAt.toFixed(1),
                  };
                }),
                startT: +s.startT.toFixed(1), lastCue: +s.lastCue.toFixed(1),
                lastLanding: +s.lastLanding.toFixed(1), idealEnd: +s.idealEnd.toFixed(1),
                mEnd: +s.mEnd.toFixed(1), t0: s.t0 == null ? null : +s.t0.toFixed(1),
                t1: s.t1 == null ? null : +s.t1.toFixed(1), moveMs: s.moveMs ? +s.moveMs.toFixed(1) : 0,
                focusIdx: s.focusIdx, firstKind: s.firstKind, zEnter: +s.zEnter.toFixed(3),
                finalZ: +s.finalZ.toFixed(3), heroIdx: s.heroIdx, frameIdxs: s.frameIdxs,
                finalOff: { x: +s.finalOff.x.toFixed(1), y: +s.finalOff.y.toFixed(1) },
                finalCam: { x: +s.finalCam.x.toFixed(1), y: +s.finalCam.y.toFixed(1) },
                rings: s.rings.length, leakGuard: s.leakGuard,
              };
            }),
            cams: cams, camKeys: camKeys, zoomKeys: zoomKeys,
          };
        },
        _debug: function (t) {
          var cam = camAtView(t);
          return { cam: cam, items: items.filter(function (it) { return t >= it.born && t <= it.exitAt; }).length };
        },
      };
      return api;
    },
  };
})();
