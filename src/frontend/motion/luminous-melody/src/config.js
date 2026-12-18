/* 流光乐章 · 配置（设计坐标一律以 1920×1080 为基准，运行时整体缩放） */
(function () {
  const LM = (window.LM = window.LM || {});

  LM.CONFIG = {
    // 设计画布加宽到 2400×1350（仍为 16:9），让五线谱端点和高音谱号完整落入画布内，
    // 避免内容画到画布外被窗口矩形裁切。所有归一化坐标基于此画布。
    design: { w: 2400, h: 1350 },

    // 规范 6.1 主色体系
    colors: {
      lyricMain: 0xffe3a3,
      lyricMainHi: 0xfff4d6,
      lyricSub: 0xe8eaf3,
      staff: 0xf5d69a,
      note: 0xffe0a0,
      white: 0xffffff,
      cool: 0x7ba8e8,
    },

    // 规范 2.2 构图（归一化）
    layout: {
      centerX: 0.5,
      lyricMainY: 0.300,           // 主歌词基线中心
      lyricSubY: 0.400,            // 副歌词基线中心
      lyricMaxW: 0.62,             // 歌词最大宽度（避免与右侧高音谱号重叠）
      // 单句字数上限：超出的长句由 bridge.js 调 LM.splitLines 拆成后续的句子（不折行）。
      // 一行放得下约 13 字，13～22 字之间仍是单句，但会整体等比缩小以适应 lyricMaxW。
      lyricPer: 22,
      clefX: 0.900,
      clefY: 0.300,
      clefSize: 210,
    },

    counts: {
      staffCurves: 5,
      notes: 16,
      dust: 54,
      spark: 9,
      flow: 34,
    },

    // 五线谱基准锚点：左低进入 → 中部起伏 → 右侧上扬至高音谱号
    // 端点 x 重新映射到 [0.02, 0.98]（原范围 [-0.22, 1.18]），
    // 配合加宽后的 2400 画布，曲线两端各留约 48px 余量，音符/谱号不会被窗口裁切。
    staffAnchors: [
      { x: 0.020, y: 0.590 },
      { x: 0.212, y: 0.552 },
      { x: 0.308, y: 0.606 },
      { x: 0.404, y: 0.700 },
      { x: 0.500, y: 0.664 },
      { x: 0.596, y: 0.558 },
      { x: 0.692, y: 0.494 },
      { x: 0.788, y: 0.376 },
      { x: 0.980, y: 0.300 },
    ],
  };

  // 音符/谱号字形字体（Windows 自带购音乐符号表）
  LM.GLYPH_FONT = '"Segoe UI Symbol", "Segoe UI Historic", "Noto Music", "Arial Unicode MS", sans-serif';

  // 动效模式下唯一允许用户更改的项：字体
  LM.FONTS = [
    { id: 'serif-en',   label: '衬线 · Georgia（默认）', css: 'Georgia, "Times New Roman", serif' },
    { id: 'serif-elegant', label: '优雅衬线 · Playfair', css: '"Playfair Display", Georgia, "Times New Roman", serif' },
    { id: 'yahei',      label: '无衬线 · 微软雅黑',        css: '"Microsoft YaHei", "PingFang SC", sans-serif' },
    { id: 'heiti',      label: '无衬线 · 苹方 / 思源黑',   css: '"PingFang SC", "Source Han Sans SC", "Microsoft YaHei", sans-serif' },
    { id: 'song',       label: '宋体 · SimSun',           css: '"SimSun", "Songti SC", serif' },
    { id: 'kai',        label: '楷体 · KaiTi',            css: '"KaiTi", "Kaiti SC", "STKaiti", serif' },
  ];
})();
