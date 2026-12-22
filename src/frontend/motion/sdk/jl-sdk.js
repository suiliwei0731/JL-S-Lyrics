/* jl-sdk.js — JL-S-StreamLyrics 全项目唯一 SDK（api 1）
 *
 * 职责：等待宿主注入、获取 get_state()、读取 motion 配置、统一拆句、
 * 统一播放时钟、组织当前/下一句、管理字体值、调度皮肤 mount/render/dispose、
 * 统一窗口拖动。不负责皮肤内部视觉绘制。
 *
 * 运行环境：file:// 经典脚本。禁止 type="module" / import / fetch / XMLHttpRequest。
 */
(function () {
  'use strict';

  var API = 1;
  var VERSION = '1.0.0';
  var POLL_MS = 100;        // 约 10Hz，与旧 bridge 一致
  var INJECT_WAIT_MS = 50;  // pywebview 在导航完成后才注入

  var JITTER_MS = 600;      // 反向回退小于此值视为采样抖动
  var LOCAL_MAX_MS = 1000;  // 两次轮询之间本地外推封顶 1s
  var HOST_LAG_MAX_S = 2;   // 宿主采样延迟达到 2s 停止外推

  /* ── 统一拆句：按现有六份实现原样迁移 ──────────────────────────────
     wordList 校验、空格边界 sliceByChars、sliceByWords、retime、末段收口，
     与 CB.splitLines / LM.splitLines / LyricLayer.splitLines 逐行一致。      */
  function wordList(ln) {
    var ws = (ln && Array.isArray(ln.words) ? ln.words : []).filter(function (w) {
      return w && typeof w.text === 'string';
    }).map(function (w) {
      return { start_ms: w.start_ms, end_ms: w.end_ms, text: w.text };
    });
    if (!ws.length) return null;
    while (ws.length && !ws[0].text.trim()) ws.shift();
    while (ws.length && !ws[ws.length - 1].text.trim()) ws.pop();
    if (!ws.length) return null;
    ws[0].text = ws[0].text.replace(/^\s+/, '');
    ws[ws.length - 1].text = ws[ws.length - 1].text.replace(/\s+$/, '');
    // 逐字文本必须能拼回整句，拼不回说明时间戳与正文不同源，宁可退回整句时长摊分
    return ws.map(function (w) { return w.text; }).join('') === ln.text ? ws : null;
  }

  function sliceByChars(text, n) {
    var out = [], pos = 0;
    while (pos < text.length) {
      var take = Math.min(n, text.length - pos);
      // 尽量在空格处断开，避免把英文单词劈成两半
      if (pos + take < text.length) {
        var sp = text.slice(pos, pos + take).lastIndexOf(' ');
        if (sp > 0) take = sp + 1;
      }
      var piece = text.slice(pos, pos + take);
      pos += take;
      if (piece.trim()) out.push({ text: piece });
    }
    return out;
  }

  function sliceByWords(ws, n) {
    var out = [], cur = { text: '', words: [] };
    var flush = function () {
      if (cur.text) out.push(cur);
      cur = { text: '', words: [] };
    };
    ws.forEach(function (w) {
      var text = String(w.text || ''), a = Number(w.start_ms), b = Number(w.end_ms);
      var len = Math.max(1, text.length), pos = 0;
      while (pos < text.length) {
        if (cur.text.length >= n) { flush(); continue; }
        var piece = text.slice(pos, pos + n - cur.text.length);
        // 一个词被拆到两句时，按字符占比插值时间
        cur.words.push({
          text: piece,
          start_ms: Math.round(a + (b - a) * (pos / len)),
          end_ms: Math.round(a + (b - a) * ((pos + piece.length) / len)),
        });
        cur.text += piece;
        pos += piece.length;
      }
    });
    flush();
    return out;
  }

  function retime(chunks, start, end) {
    var total = chunks.reduce(function (s, c) { return s + c.text.length; }, 0) || 1;
    var span = Math.max(1, end - start), acc = 0;
    chunks.forEach(function (c) {
      var a = acc / total;
      acc += c.text.length;
      var b = acc / total;
      c.start_ms = Math.round(start + span * a);
      c.end_ms = Math.round(start + span * b);
    });
  }

  function timesOk(chunks) {
    for (var i = 0; i < chunks.length; i++) {
      var c = chunks[i];
      if (!Number.isFinite(c.start_ms) || !Number.isFinite(c.end_ms) || c.end_ms < c.start_ms) return false;
      if (i && c.start_ms < chunks[i - 1].start_ms) return false;
    }
    return true;
  }

  function splitLines(lines, per) {
    if (!(per > 0) || !lines || !lines.length) return lines || [];
    var out = [];
    for (var i = 0; i < lines.length; i++) {
      var ln = lines[i], text = String(ln.text == null ? '' : ln.text);
      if (text.length <= per) { out.push(ln); continue; }
      var start = Number(ln.start_ms) || 0;
      var end = Number(ln.end_ms);
      var next = i + 1 < lines.length ? Number(lines[i + 1].start_ms) : NaN;
      if (!Number.isFinite(end) || end <= start) {
        end = (Number.isFinite(next) && next > start) ? next : start + Math.max(1200, text.length * 240);
      }
      var ws = wordList(ln);
      var chunks = ws ? sliceByWords(ws, per) : sliceByChars(text, per);
      if (!chunks.length) { out.push(ln); continue; }
      if (ws) chunks.forEach(function (c) {
        c.start_ms = c.words[0].start_ms;
        c.end_ms = c.words[c.words.length - 1].end_ms;
      });
      if (!timesOk(chunks)) retime(chunks, start, end);
      chunks.forEach(function (c, k) {
        var item = { text: c.text, start_ms: c.start_ms, end_ms: c.end_ms };
        if (c.words && c.words.length) item.words = c.words;
        // 最后一段收口到原句结束，避免句尾出现空窗
        if (k === chunks.length - 1 && end > item.end_ms) item.end_ms = end;
        out.push(item);
      });
    }
    return out;
  }

  /* ── 统一播放时钟 ─────────────────────────────────────────────────
     SDK 是唯一时间基准；position() 已包含 offset，皮肤不得再加一次。    */
  function Clock() {
    this.trackKey = '';
    this.anchorPos = 0;   // 采样时刻的外推位置（未加 offset）
    this.anchorWall = 0;  // 采样对应的本地墙钟（ms）
    this.lastPos = 0;     // 单调高水位（未加 offset），用于吞小抖动
    this.playing = false;
    this.frozen = false;  // lag >= 2s：宿主与本地都不再外推
    this.offset = 0;
  }

  Clock.prototype.reset = function () {
    this.anchorPos = 0;
    this.anchorWall = Date.now();
    this.lastPos = 0;
    this.frozen = false;
    this.offset = 0;
  };

  Clock.prototype.update = function (s) {
    var key = (s.title || '') + '|' + (s.artist || '');
    if (key !== this.trackKey) {  // 切歌：清除旧外推状态，重建采样基准
      this.trackKey = key;
      this.reset();
    }
    var playing = !!s.playing;
    var raw = Number(s.position_ms) || 0;
    var ts = Number(s.ts) || 0;
    var p = raw;
    this.frozen = false;
    if (playing && ts > 0) {
      var lag = Date.now() / 1000 - ts;
      if (lag > 0 && lag < HOST_LAG_MAX_S) p += lag * 1000;
      else if (lag >= HOST_LAG_MAX_S) this.frozen = true;  // 冻结，不得用本地 rAF 绕过
    }
    // 反向回退 <600ms 视为抖动忽略；>=600ms 视为 Seek 立即跟随并重建基准
    if (playing && p < this.lastPos && this.lastPos - p < JITTER_MS) p = this.lastPos;
    if (p > this.lastPos || p < this.lastPos - JITTER_MS) this.lastPos = p;
    this.anchorPos = p;
    this.anchorWall = Date.now();
    this.playing = playing;
    this.offset = Number(s.offset_ms) || 0;  // offset 只在这里记一次，由 position() 应用
  };

  Clock.prototype.position = function () {
    var p = this.anchorPos;
    if (this.playing && !this.frozen) {
      p += Math.min(Math.max(0, Date.now() - this.anchorWall), LOCAL_MAX_MS);
    }
    return Math.max(0, p + this.offset);
  };

  function findIdx(lines, pos) {
    var idx = -1;
    for (var i = 0; i < lines.length; i++) {
      if (pos >= lines[i].start_ms && pos < lines[i].end_ms) { idx = i; break; }
    }
    if (idx === -1) {
      for (var j = lines.length - 1; j >= 0; j--) {
        if (pos >= lines[j].start_ms) { idx = j; break; }
      }
    }
    return idx;
  }

  /* ── 运行时状态 ─────────────────────────────────────────────────── */
  var clock = new Clock();
  var started = false, disposed = false, mounted = false, mountPending = false;
  var disposeAfterMount = false, loopBusy = false;
  var skin = null, ctx = null, lastState = null;
  var pollTimer = null, waitTimer = null;
  var splitSig = '', splitOut = [], lastSplitWarn = '';

  function apiReady() {
    var api = window.pywebview && window.pywebview.api;
    return !!(api && typeof api.get_state === 'function');
  }

  function motionOf(s) {
    return (s && s.motion && typeof s.motion === 'object') ? s.motion : {};
  }

  function validPer(v) {
    return typeof v === 'number' && Number.isFinite(v) && v > 0 && Math.floor(v) === v;
  }

  // 输入歌词完整内容 + splitPer + lineFeed 三者变化才重新拆句；
  // 不只检查首尾文本或数组引用。
  function processedLines(s, per, lineFeed) {
    var raw = Array.isArray(s.lines) ? s.lines : [];
    if (!validPer(per)) {
      var reason = 'splitPer=' + String(per);
      if (reason !== lastSplitWarn) {
        lastSplitWarn = reason;
        console.warn('[JL-SDK] 皮肤 ' + String(motionOf(s).id || '(unknown)') +
          ' 的 splitPer 非法（' + reason + '），本次不拆句，保留原始歌词');
      }
      return raw;  // 不允许静默使用任意默认字数
    }
    var sig = per + '|' + lineFeed + '|' + JSON.stringify(raw);
    if (sig !== splitSig) {
      splitSig = sig;
      splitOut = splitLines(raw, per);
    }
    return splitOut;
  }

  function frameOf(s) {
    var m = motionOf(s);
    var per = m.splitPer;
    var lineFeed = m.lineFeed || 'current';
    var lines = processedLines(s, per, lineFeed);
    var pos = clock.position();
    var idx = findIdx(lines, pos);
    return {
      status: String(s.lyric_status == null ? '' : s.lyric_status),
      track: { title: s.title || '', artist: s.artist || '' },
      lines: lines,
      line: idx < 0 ? null : lines[idx],
      next: (lineFeed === 'pair' && idx >= 0) ? (lines[idx + 1] || null) : null,
      pos: pos,
      playing: !!s.playing,
      fontFamily: String(s.font_family || ''),
    };
  }

  function buildCtx() {
    var s = lastState || {}, m = motionOf(s);
    var size = Array.isArray(m.size) ? m.size : [0, 0];
    return {
      env: {
        id: m.id || '',
        width: Number(size[0]) || 0,
        height: Number(size[1]) || 0,
        splitPer: m.splitPer,
        lineFeed: m.lineFeed || 'current',
        fontFamily: String(s.font_family || ''),
      },
      clock: { position: function () { return clock.position(); } },
      status: function () { return Object.freeze(Object.assign({}, lastState || {})); },
      params: (m.params && typeof m.params === 'object') ? m.params : {},
    };
  }

  async function fetchState() {
    var raw = await window.pywebview.api.get_state();
    var s = (typeof raw === 'string') ? JSON.parse(raw) : raw;
    if (!s || typeof s !== 'object') return null;
    lastState = s;
    clock.update(s);
    return s;
  }

  // 每次成功 get_state 后调用一次 render(frame)；重入保护防响应乱序。
  async function tick() {
    if (loopBusy || disposed || !mounted || !apiReady()) return;
    loopBusy = true;
    try {
      var s = await fetchState();
      if (s && !disposed && mounted && skin && typeof skin.render === 'function') {
        skin.render(frameOf(s));
      }
    } catch (e) {
      // 读取失败沿用上次状态，不打断轮询
    } finally {
      loopBusy = false;
    }
  }

  function disposeSkin() {
    if (skin && typeof skin.dispose === 'function') {
      try { skin.dispose(); } catch (e) { console.warn('[JL-SDK] dispose 失败', e); }
    }
    skin = null;
    mounted = false;
  }

  function onDrag(e) {
    if (e.button !== 0) return;
    try { window.pywebview.api.begin_drag(); } catch (err) { /* 尚未注入时忽略 */ }
  }

  // pagehide 触发一次；异步 mount 未完成时先记标记，mount 完成后再清理。
  function doDispose() {
    if (disposed) return;
    disposed = true;
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    if (waitTimer) { clearInterval(waitTimer); waitTimer = null; }
    if (typeof document !== 'undefined' && document.removeEventListener) {
      document.removeEventListener('mousedown', onDrag);
    }
    if (mountPending) { disposeAfterMount = true; return; }
    disposeSkin();
  }

  async function onApiReady() {
    if (started || disposed) return;
    started = true;
    var def = window.JL_SKIN;
    if (!def || typeof def.mount !== 'function') {
      console.error('[JL-SDK] 未找到 window.JL_SKIN.mount');
      return;
    }
    // 先取一次数据以构造 ctx 与时钟基准（不 render）
    try { await fetchState(); } catch (e) { /* 宿主暂时不可用时仍允许 mount */ }
    if (disposed) return;
    ctx = buildCtx();
    mountPending = true;
    try {
      await def.mount(ctx);  // 允许 Promise：PixiJS 等异步引擎就绪后才 render
    } catch (e) {
      mountPending = false;
      console.error('[JL-SDK] mount 失败', e);
      return;
    }
    mountPending = false;
    if (disposed) {
      if (disposeAfterMount && typeof def.dispose === 'function') {
        try { def.dispose(); } catch (e) { console.warn('[JL-SDK] dispose 失败', e); }
      }
      return;
    }
    mounted = true;
    skin = def;
    tick();  // 立即一轮（这一次成功 get_state 会触发首帧 render）
    pollTimer = setInterval(tick, POLL_MS);
  }

  function waitForApi() {
    if (apiReady()) { onApiReady(); return; }
    waitTimer = setInterval(function () {
      if (disposed) return;
      if (apiReady()) {
        clearInterval(waitTimer);
        waitTimer = null;
        onApiReady();
      }
    }, INJECT_WAIT_MS);
  }

  function boot() {
    if (typeof document !== 'undefined' && document.addEventListener) {
      document.addEventListener('mousedown', onDrag);
      window.addEventListener('pagehide', doDispose);
    }
    var start = function () { waitForApi(); };
    if (typeof document !== 'undefined' && document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', start);
    } else {
      start();
    }
  }

  window.JL = { api: API, version: VERSION, splitLines: splitLines };
  boot();
})();
