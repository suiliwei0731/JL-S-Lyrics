/* 幻脉 · SDK 生命周期适配（不拆句、不建第二套时钟）
 * - 引擎在 mount(ctx) 内创建，时间源统一读 ctx.clock.position()
 * - render(frame) 消费 SDK 已拆好的 frame.lines / frame.fontFamily；ctx.status().lines 只作为整词 / 原句边界提示
 * - 整曲时间轴由引擎按真实时间戳重建；引擎自己的 rAF 读同一时钟绘制，任意 seek 一帧到位
 * - dispose() 只停 rAF、移除画布并清理本皮肤状态 */
(function () {
  'use strict';
  var HM = window.NeonHalo;
  var T = window.NH_THEME;

  var engine = null, disposed = false, lastFont = '', sig = '', clockNow = null, statusNow = null;

  function rawLinesOf() {
    if (!statusNow) { return null; }
    try {
      var snap = statusNow();
      return snap && Array.isArray(snap.lines) ? snap.lines : null;
    } catch (e) { return null; }
  }

  function rawSigOf(rawLines) {
    if (!rawLines || !rawLines.length) { return ''; }
    var h = 2166136261, cnt = 0;
    for (var i = 0; i < rawLines.length; i++) {
      var t = String(rawLines[i] && rawLines[i].text != null ? rawLines[i].text : '');
      for (var j = 0; j < t.length; j++) {
        h = ((h ^ t.charCodeAt(j)) * 16777619) | 0;
        cnt++;
      }
      h = ((h ^ 10) * 16777619) | 0;
    }
    return rawLines.length + ':' + cnt + ':' + (h >>> 0).toString(36);
  }

  function signatureOf(frame, rawLines) {
    var lines = frame.lines || [];
    var first = lines.length ? lines[0] : null;
    var last = lines.length ? lines[lines.length - 1] : null;
    var sum = 0;
    for (var i = 0; i < lines.length; i++) {
      var ln = lines[i] || {};
      sum = (sum + String(ln.text == null ? '' : ln.text).length +
        (Number(ln.start_ms) || 0) + (Number(ln.end_ms) || 0)) | 0;
    }
    return [
      frame.track ? frame.track.title : '', frame.track ? frame.track.artist : '',
      lines.length, sum,
      first ? (first.text + '@' + first.start_ms) : '',
      last ? (last.text + '@' + last.end_ms) : '',
      rawSigOf(rawLines),
    ].join('|');
  }

  window.JL_SKIN = {
    async mount(ctx) {
      if (disposed) { return; }
      clockNow = ctx.clock.position;
      statusNow = typeof ctx.status === 'function' ? ctx.status : null;
      engine = HM.create({
        host: document.getElementById('stage'),
        dpr: T.dpr,
        clock: clockNow,
      });
      window.__hm = engine;      // 调试 / 离屏截图句柄
      engine.start();
    },

    render(frame) {
      if (disposed || !engine) { return; }
      var dirty = false;
      var fam = String(frame.fontFamily || '');
      if (fam && fam !== lastFont) {
        lastFont = fam;
        engine.setFont(fam);
        dirty = true;
      }
      var rawLines = rawLinesOf();
      var s = signatureOf(frame, rawLines);
      if (s !== sig) {
        sig = s;
        engine.setLines(frame.lines || [], rawLines);
        dirty = true;
      }
      if (dirty) {
        var pos = Number(frame.pos);
        engine.paint(Number.isFinite(pos) ? pos : (clockNow ? clockNow() : 0));
      }
    },

    dispose() {
      if (disposed) { return; }
      disposed = true;
      if (engine && typeof engine.destroy === 'function') { engine.destroy(); }
      engine = null;
      clockNow = null;
      statusNow = null;
      sig = '';
      lastFont = '';
      window.__hm = null;
    },
  };
})();
