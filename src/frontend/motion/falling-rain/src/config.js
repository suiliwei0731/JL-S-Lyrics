/* 落雨 · 配置（星弦的纯歌词版 + 逐字落水涟漪：去掉五线谱/音符/粒子/环境光/高音谱号装饰，
   只留散字歌词，并在每个字出现时叠水波涟漪扩散）
   设计坐标一律以 1920×1080 为基准，运行时整体缩放 */
(function () {
  const LM = (window.LM = window.LM || {});

  LM.CONFIG = {
    // 设计画布 2400×1350（16:9），与星弦保持一致；歌词版式坐标基于此画布，
    // 去掉装饰后歌词居中排布，留白更多。
    design: { w: 2400, h: 1350 },

    // 构图（归一化）：只保留歌词排版所需字段，数值与星弦一致（歌词版式不改动）
    layout: {
      centerX: 0.5,
      lyricMainY: 0.500,           // 主歌词基线中心：落雨无下部装饰，字组垂直居中（星弦 0.300 是给下部五线谱/音符留位）
      lyricMaxW: 0.82,             // 歌词最大宽度
      // 生产拆句字数由本皮肤 effect.json 的 splitPer 声明、SDK 统一执行；
      // 下面这个旧值只供 motion-lab 离屏调试脚本复现历史基线，生产链路不读取。
      // 一行放得下约 13 字，13～22 字之间仍是单句，但会整体等比缩小以适应 lyricMaxW。
      lyricPer: 22,
    },
  };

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
