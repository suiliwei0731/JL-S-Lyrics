/* 「黑金」场景渲染：按 layout.js 的图层顺序搭出 DOM 场景（图片层 / 粒子层），再压一层歌词。
   与沙盒摆位台「动效验收」窗口同一套渲染（layer-motion / particle-layer / lyric-layer），
   区别只在这里直接读内嵌的 window.CB_LAYOUT，且不铺黑底 —— 动效窗口必须是真透明。
   场景只搭一次，由 skin.js 的 mount 调用本函数（只移动执行时机，内部顺序不变）；
   歌词由 SDK 的 render 经 skin.js 按播放位置驱动 window.__fx。 */
window.CB_BUILD_SCENE = function (clock) {
  'use strict';
  const L = window.CB_LAYOUT;
  const W = L.canvas.w, H = L.canvas.h;
  const stage = document.getElementById('stage');
  stage.style.cssText = `width:${W}px;height:${H}px;` + stage.style.cssText;

  // 图层位置一律用整张 PNG 的比例给出（与摆位台一致）：left/top/width 用百分比，
  // 图片高度交给 height:auto 按原图比例走，所以永不拉伸。
  function position(d, it) {
    d.style.left = (it.x * 100) + '%';
    d.style.top = (it.y * 100) + '%';
    d.style.width = (it.w * 100) + '%';
    if (it.kind === 'particle') d.style.height = (it.h * 100) + '%';
  }

  // 数组顺序就是绘制顺序：先搭的在下面
  for (const it of L.items) {
    if (it.visible === false) continue;
    if (it.kind === 'particle') {
      const host = document.createElement('div');
      host.style.position = 'absolute';
      position(host, it);
      stage.append(host);
      ParticleLayer.mount(host, it, true, { layers: L.items, width: W, height: H });
      continue;
    }
    const im = document.createElement('img');
    im.alt = it.id;
    im.style.cssText = 'position:absolute;height:auto';
    position(im, it);
    im.src = it.src;
    stage.append(im);
    LayerMotion.play(im, it);
    if (it.motion && it.motion.type === 'ribbon' && it.motion.glow === true) {
      const host = document.createElement('div');
      host.style.cssText = 'position:absolute;pointer-events:none';
      position(host, it);
      stage.append(host);
      im.decode().then(() => {
        if (!host.isConnected) return;
        const width = W * it.w, height = width * im.naturalHeight / im.naturalWidth;
        host.style.height = height + 'px';
        ParticleLayer.ribbonGlow(host, { ...it, src_size: [im.naturalWidth, im.naturalHeight] }, true, width, height);
      }).catch(() => {});
    }
  }

  // 歌词压在所有图层之上。素材目录与页面同在 assets/ 下；黑金用两行版式，由 lyricTheme 选中。
  const fx = LyricLayer.mount(stage, { width: W, height: H, assets: 'assets/', lyricTheme: 'black-gold-dj', clock: clock });
  window.__fx = fx;
};
