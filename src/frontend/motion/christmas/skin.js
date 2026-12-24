/* 圣诞 · SDK 生命周期适配（不拆句、不建第二套时钟）
 * - 引擎在 mount(ctx) 内创建，时间源统一读 ctx.clock.position()
 * - render(frame) 只消费 SDK 已拆好的 frame.line / frame.fontFamily
 * - dispose() 只停 rAF、移除画布并清理本皮肤状态 */
(function () {
  'use strict';

  let engine = null;
  let disposed = false;
  let lastFont = '';

  window.JL_SKIN = {
    async mount(ctx) {
      if (disposed) return;
      engine = window.CD.create({
        host: document.getElementById('stage'),
        clock: ctx.clock,
      });
      window.__fx = engine;      // 调试 / 离屏截图句柄
      engine.start();
    },

    render(frame) {
      if (disposed || !engine) return;
      const fam = String(frame.fontFamily || '');
      if (fam && fam !== lastFont) {
        lastFont = fam;
        engine.setFont(fam);
      }
      engine.setLine(frame.line || null, Number(frame.pos) || 0);
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      if (engine && typeof engine.destroy === 'function') engine.destroy();
      engine = null;
      lastFont = '';
      window.__fx = null;
    },
  };
})();
