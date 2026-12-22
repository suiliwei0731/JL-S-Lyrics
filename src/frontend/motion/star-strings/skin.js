/* 星弦 · SDK 生命周期适配（只做接入，不改视觉与动画实现）
   - 引擎构造 / init 放进 mount(ctx)，时钟统一读 ctx.clock
   - render(frame) 只消费 SDK 数据：pair 模式的 frame.next 交给 setLyric
   - dispose() 只清理本皮肤资源 */
(function () {
  'use strict';
  const LM = window.LM;

  let engine = null;
  let lastFont = '';
  let disposed = false;

  window.JL_SKIN = {
    async mount(ctx) {
      if (disposed) return;
      engine = new LM.Engine({ host: document.getElementById('stage'), clock: ctx.clock });
      window.__lm = { engine };  // 保留调试 / 离屏截图句柄（motion-lab/tools 依赖）
      await engine.init();
    },

    render(frame) {
      if (disposed || !engine || !engine.ready) return;
      const fam = String(frame.fontFamily || '');
      if (fam && fam !== lastFont) {
        lastFont = fam;
        engine.params.fontCss = '"' + fam + '", sans-serif';
        engine.refreshLyric();
      }
      engine.setLyric(frame.line, frame.pos, frame.playing, frame.next);
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      if (engine && typeof engine.destroy === 'function') engine.destroy();
      engine = null;
    },
  };
})();
