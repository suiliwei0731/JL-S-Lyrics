/* 云歌 · SDK 生命周期适配（只做接入，不改视觉与动画实现）
   - brocade 的构建放进 mount(ctx)，时钟统一读 ctx.clock
   - render(frame) 只消费 SDK 数据：字体沿用 fx.applyFont，歌词交给 setLine
   - dispose() 只清理本皮肤资源 */
(function () {
  'use strict';
  let fx = null;
  let lastFont = '';
  let disposed = false;

  window.JL_SKIN = {
    async mount(ctx) {
      if (disposed) return;
      // 只移动执行时机：brocade 内部的贴图烘焙、随机数与图层顺序完全不变
      fx = window.CB.brocade(window.CB_THEME, { clock: ctx.clock });
      window.__fx = fx;  // 保留调试 / 离屏截图句柄（motion-lab/tools 依赖）
    },

    render(frame) {
      if (disposed || !fx) return;
      const fam = String(frame.fontFamily || '');
      if (fam && fam !== lastFont) { lastFont = fam; fx.applyFont(fam); }
      fx.setLine(frame.line, frame.pos);
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      if (fx && typeof fx.destroy === 'function') fx.destroy();
      fx = null;
    },
  };
})();
