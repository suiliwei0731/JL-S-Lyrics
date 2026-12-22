/* 星弦 · 配置（设计坐标一律以 1920×1080 为基准，运行时整体缩放） */
(function () {
  const LM = (window.LM = window.LM || {});

  LM.CONFIG = {
    // 设计画布加宽到 2400×1350（仍为 16:9），让五线谱端点和高音谱号完整落入画布内，
    // 避免内容画到画布外被窗口矩形裁切。所有归一化坐标基于此画布。
    design: { w: 2400, h: 1350 },

    // 规范 6.1 主色体系
    colors: {
      lyricMain: 0xffe3a3,       // 上句金色字
      lyricMainHi: 0xfff4d6,
      lyricMainGlow: 0xffc978,   // 上句背发光（金色）
      lyricSub: 0xe8eaf3,        // 下句银色字
      lyricSubGlow: 0xc3d3ee,    // 下句背发光（银色）
      staff: 0xf5d69a,
      note: 0xffe0a0,
      white: 0xffffff,
      cool: 0x7ba8e8,
    },

    // 规范 2.2 构图（归一化）
    layout: {
      centerX: 0.5,
      // 设计坐标 × 0.28 即 672×378 浮窗上的像素：+10px 屏上位移 = +36 设计坐标
      lyricMainY: 0.3267,          // 上句基线中心（原 0.300 整体下移 10px 屏）
      lyricSubY: 0.4534,           // 下句基线中心（0.4267 基础上再下移 10px 屏）
      lyricMaxW: 0.68,             // 歌词最大宽度：居中后右端到 0.84，仍在高音谱号（0.9）左侧；
                                   // 10 字上句 162 设计像素刚好整行放下，16 字长句才等比缩小
      // 生产拆句字数由本皮肤 effect.json 的 splitPer 声明、SDK 统一执行；
      // 下面这个旧值只供 motion-lab 离屏调试脚本（lm-shot.js）复现历史基线，生产链路不读取。
      lyricPer: 16,
      // 双行歌词字号（设计坐标，屏上约 ×0.28）：上句金色大字、下句银色小字；
      // 162 / 90 即原 144 / 72 各 +5px 屏（+18 设计坐标），后面要调改这里即可。
      lyricMainSize: 162,
      lyricSubSize: 90,
      clefX: 0.900,
      clefY: 0.300,
      clefSize: 210,
      // 左侧点缀的双梁连音符 ♬（两横两豆），浮在左段五线谱上方
      bassClefX: 0.192,
      bassClefY: 0.492,
      bassClefSize: 200,
    },

    counts: {
      staffCurves: 5,
      notes: 16,
      dust: 54,
      spark: 9,
      flow: 34,
    },

    // 五线谱基准锚点：一条有弧度的波浪线——
    // 左段小拱（在大连音符下方）→ 中段下沉成谷 → 中右小拱肩作停顿 → 再抬升一段 →
    // 尾段走平并从大音符（高音谱号，底部约 0.422）下方穿过，不碰上行歌词（字底约 0.364）
    // 端点 x 重新映射到 [0.02, 0.98]，配合 2400 画布两端各留约 48px 余量。
    staffAnchors: [
      { x: 0.020, y: 0.600 },
      { x: 0.100, y: 0.571 },
      { x: 0.190, y: 0.552 },   // 左段小拱顶（♬ 下方）
      { x: 0.250, y: 0.572 },
      { x: 0.320, y: 0.636 },
      { x: 0.400, y: 0.699 },   // 中段谷底
      { x: 0.465, y: 0.690 },
      { x: 0.530, y: 0.640 },
      { x: 0.585, y: 0.594 },
      { x: 0.625, y: 0.585 },   // 中右弧肩
      { x: 0.665, y: 0.590 },
      { x: 0.705, y: 0.560 },
      { x: 0.750, y: 0.508 },
      { x: 0.795, y: 0.467 },
      { x: 0.845, y: 0.449 },
      { x: 0.900, y: 0.446 },   // 尾段走平，从高音谱号下方穿过
      { x: 0.945, y: 0.447 },
      { x: 0.986, y: 0.453 },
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
