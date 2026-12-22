/* 黑金 · SDK 生命周期适配（只做接入，不改视觉与动画实现）
   - scene.js 的场景构建整体搬进 mount(ctx.clock)，只移动执行时机，内部顺序不变
   - render(frame) 只消费 SDK 数据：字体沿用 fx.setFont，歌词交给 fx.setLine
   - dispose() 只清理本皮肤资源 */
(function () {
  'use strict';
  let lastFont = '';
  let disposed = false;

  window.JL_SKIN = {
    async mount(ctx) {
      if (disposed) return;
      window.CB_BUILD_SCENE(ctx.clock);  // 内部仍由 scene.js 设置 window.__fx 调试句柄
    },

    render(frame) {
      if (disposed || !window.__fx) return;
      const fam = String(frame.fontFamily || '');
      if (fam && fam !== lastFont) { lastFont = fam; window.__fx.setFont(fam); }
      window.__fx.setLine(frame.line, frame.pos);
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      if (window.__fx && typeof window.__fx.destroy === 'function') window.__fx.destroy();
      const stage = document.getElementById('stage');
      // 移除 DOM：WAAPI 动画与粒子层 rAF 循环（检测 isConnected）随之停止
      if (stage) stage.innerHTML = '';
      window.__fx = null;
    },
  };
})();
