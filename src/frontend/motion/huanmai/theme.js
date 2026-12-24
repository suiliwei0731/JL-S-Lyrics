/* theme.js 样式层（幻脉 · 分镜版）：布局词位、运镜节奏、配色与字形参数。
 * 背景保持透明：不铺底色、不画暗角与底光，背景由宿主控制。
 * 引擎由 engine.js 实现，所有视觉/节奏数值集中在这里调。 */
(function () {
  'use strict';
  window.NH_THEME = {
    W: 880, H: 468, dpr: 1,
    transparent: true,

    // 6 组分镜库（孤岛已移除，新增双排；与 motion-lab 工作台导出的词位一致；词位 (x,y,scale,rot,tier) 固定）
    layout: {
      version: 2,
      effect: 'neon-halo',
      canvas: { w: 880, h: 468 },
      transition: { mode: 'all', angle: 0, seq: [0, 135, -45, 90, 180, -90, 45, -135] },
      gather: 0.88,
      shots: [
        { key: 'tri', name: '三角', tiles: [
          { order: 1, slotText: '撒公', x: 0.3739, y: 0.398, scale: 1.564, rot: -9.7, tier: 3, a: -135, d: 0.82 },
          { order: 2, slotText: '司', x: 0.5857, y: 0.405, scale: 1, rot: 22.2, tier: 3, a: -45, d: 0.82 },
          { order: 3, slotText: '的公', x: 0.4854, y: 0.548, scale: 1.488, rot: -7.5, tier: 3, a: 90, d: 0.70 },
        ] },
        { key: 'curve', name: '曲线', tiles: [
          { order: 1, slotText: '嘎嘎', x: 0.3558, y: 0.3216, scale: 1, rot: -12.1, tier: 3, a: -90, d: 0.70 },
          { order: 2, slotText: '说的', x: 0.4575, y: 0.3189, scale: 1, rot: -3.6, tier: 3, a: -135, d: 0.78 },
          { order: 3, slotText: '司的', x: 0.6079, y: 0.336, scale: 2.078, rot: -5.3, tier: 3, a: 0, d: 0.62 },
          { order: 4, slotText: '的公', x: 0.3905, y: 0.549, scale: 2.675, rot: -9, tier: 3, a: 135, d: 0.78 },
          { order: 5, slotText: '撒公', x: 0.6225, y: 0.6001, scale: 2.139, rot: 18.3, tier: 3, a: 90, d: 0.70 },
        ] },
        { key: 'row', name: '横向', tiles: [
          { order: 1, slotText: '撒公', x: 0.3552, y: 0.2735, scale: 1, rot: 0, tier: 3, a: 180, d: 0.62 },
          { order: 2, slotText: '的公', x: 0.2440, y: 0.4018, scale: 1.504, rot: 0, tier: 3, a: -135, d: 0.72 },
          { order: 3, slotText: '司', x: 0.3633, y: 0.4380, scale: 1, rot: 15.1, tier: 3, a: 90, d: 0.70 },
          { order: 4, slotText: '司的', x: 0.4712, y: 0.5034, scale: 1.31, rot: -12.7, tier: 3, a: 135, d: 0.70 },
          { order: 5, slotText: '司', x: 0.5895, y: 0.4094, scale: 1.242, rot: 0, tier: 3, a: -90, d: 0.70 },
          { order: 6, slotText: '说的', x: 0.7126, y: 0.3387, scale: 1.378, rot: 10.8, tier: 3, a: 0, d: 0.62 },
          { order: 7, slotText: '嘎嘎', x: 0.4853, y: 0.2124, scale: 1.711, rot: 0, tier: 3, a: -90, d: 0.55 },
        ] },
        { key: 'cluster', name: '聚集', tiles: [
          { order: 1, slotText: '我把', x: 0.455, y: 0.435, scale: 1.60, rot: -6, tier: 3, a: 135, d: 0.62 },
          { order: 2, slotText: '你', x: 0.585, y: 0.575, scale: 1.05, rot: 12, tier: 3, a: 0, d: 0.58 },
        ] },
        { key: 'diag', name: '对角梯次', tiles: [
          { order: 1, slotText: '手心', x: 0.335, y: 0.300, scale: 1.00, rot: -10, tier: 3, a: -135, d: 0.70 },
          { order: 2, slotText: '那', x: 0.445, y: 0.395, scale: 1.18, rot: 6, tier: 3, a: -90, d: 0.66 },
          { order: 3, slotText: '几个', x: 0.565, y: 0.500, scale: 1.38, rot: -7, tier: 3, a: 0, d: 0.62 },
          { order: 4, slotText: '说出', x: 0.705, y: 0.375, scale: 1.60, rot: 9, tier: 3, a: 90, d: 0.66 },
        ] },
        { key: 'pair', name: '双排', tiles: [
          { order: 1, slotText: '落在', x: 0.320, y: 0.300, scale: 1.04, rot: -6, tier: 3, a: 180, d: 0.62 },
          { order: 2, slotText: '轻轻', x: 0.480, y: 0.275, scale: 1.30, rot: 5, tier: 3, a: -90, d: 0.70 },
          { order: 3, slotText: '我的', x: 0.640, y: 0.305, scale: 1.14, rot: -3, tier: 3, a: 90, d: 0.66 },
          { order: 4, slotText: '掌心', x: 0.295, y: 0.520, scale: 1.00, rot: 7, tier: 3, a: -135, d: 0.70 },
          { order: 5, slotText: '像风', x: 0.450, y: 0.550, scale: 1.46, rot: -5, tier: 3, a: 0, d: 0.62 },
          { order: 6, slotText: '经过', x: 0.610, y: 0.520, scale: 1.78, rot: 4, tier: 3, a: 135, d: 0.58 },
        ] },
      ],
    },

    // 节奏与运镜（与 shot-preview 验收参数一致；运行时按歌词实际时间压缩/拉伸）
    camera: {
      moveMs: 1050,
      moveMinMs: 200,
      moveLeadMs: 1050,       // 换句转场最早只在下一段首词起唱前这么久开始（与 moveMs 对齐：长间奏时上一镜多停留，不拉长转场）
      transStepScale: 1.0,    // 段间转场位移系数：恢复分镜整场平移的大步换镜（旧词会被镜头带出画）
      revealLeadMs: 220,      // 新分镜首词最多提前这么久（相对起唱）露面，避免下一分镜提前出现
      maxPanSpeed: 1100,      // 段内平移峰值速度上限（px/s）：超过先换更缓的缓动，窗口放不下（连 linear 都超速）就跳过这次运镜
      enterMs: 820,
      holdMs: 1200,
      tailMs: 900,
      exitFadeMs: 240,
      phraseGapMs: 650,
      maxPhraseChars: 28,
      wordGapRefMs: 420,
      comfortMin: 0.55,
      floatPanX: 2.2, floatPanY: 1.6, floatRoll: 1.5, floatZoom: 0.018,
      frameMargin: 36,
      entryCreepZ: 0.04, focusHoldCreepZ: 0.03, focusCreepZ: 0.065, heroCreepZ: 0.07,
      zNear: 1.14, smallZoom: 0.32, heroZoom: 0.66, enterZoom: 0.12,
      smallRatio: 0.72, smallGlyphRatio: 0.85,
      firstSmallRatio: 0.65, firstBigRatio: 0.97,
      bigWordRatio: 0.78,
      punchMs: 250, focusHoldMs: 300, heroMs: 400, pullMs: 400,
      settleBigRatio: 0.90, settleSmallRatio: 0.70,
      maxZoomRate: 0.0105,
      tierK: { 1: 0.62, 2: 0.80, 3: 1.00, 4: 1.24, 5: 1.52 },
    },

    // 样式层（圆点 / 霓虹 / 圆环 / 字）
    dots: {
      count: 12, minR: 0.9, maxR: 4.2, bias: 2.2, drift: 5, alpha: 0.9, glow: 2,
      spreadX: [-0.15, 1.15], spreadY: [-0.12, 1.12],
      parallax: 0.34, parallaxY: 0.28, zoomParallax: 0.45, zoomR: 0.30,
    },
    neon: {
      period: 420, scrollMs: 2600, sat: 100, light: 70,
      band: [180, 218, 268, 328, 45, 180], backlight: 0.55, underAlpha: 0.62,
    },
    phases: [{ hue0: 330, span: 70 }, { hue0: 175, span: 95 }],
    phaseStartMs: 0, phaseMs: [5060, 4700],
    wave: {
      lifeMs: 720, r0: 0.03, r1: 0.72, solidUntil: 0.07, thickEnd: 0.03, thinPow: 0.32, glow: 8,
      // 圆环大小：小字触发的更小、大字触发的更大，再叠 ±sizeJitter 的随机抖动（每环固定种子）
      sizeSmall: 0.76, sizeBase: 0.86, sizeSpan: 0.42, sizeJitter: 0.18,
    },
    glyph: {
      enterMs: 460, fontWeight: 400, blurLayers: 2, blurAlpha: 0.08, backlightBlur: 12, glow: 5.0,
      scale0: 0.86,
      settle: { jumpY: 16, squash: 0.20, squashY: 0.16, hz: 2.5, decayMs: 420 },
      spring: { amp: 0.24, counter: 0.45, hz: 3.2, decayMs: 380 },
    },
  };
})();
