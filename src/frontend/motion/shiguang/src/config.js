/* 拾光 · 配置（设计坐标一律以 1920×1080 为基准，运行时整体缩放）
   学生风直播间动效：蓝色大光晕 + 教室线稿（左窗右黑板）+ 星点 + 双行歌词。 */
(function () {
  const LM = (window.LM = window.LM || {});

  LM.CONFIG = {
    design: { w: 1920, h: 1080 },

    // 学生风配色：暖白歌词 + 冷蓝光晕 + 浅蓝白线稿
    colors: {
      lyricMain: 0xfff6e4,       // 已唱到的字：暖白
      lyricDim: 0xd7e3ff,        // 还没唱到的字：冷白（略暗）
      lyricGlowMain: 0xffc470,   // 已唱字背发光（暖金，饱和一些背光才透得出来）
      lyricGlowDim: 0x8fb2ff,    // 未唱字背发光（冷蓝）
      ink: '242,248,255',        // 线稿墨色（浅蓝白，rgb 串，绘制时配不同 alpha）
      star: 0xf3f8ff,
      starWarm: 0xfff1d2,
    },

    layout: {
      // 单句最多 10 个字：超出的长句由 bridge.js 调 LM.splitLines 拆成后续的句子（不折行）。
      // 每句再拆成上下两行：上行前一半、下行后一半（10 字即 5 + 5）。
      splitPer: 10,
      // 两行整体左右错开（上行偏左、下行偏右），模拟参考图的错落排布
      topCx: 0.452,
      bottomCx: 0.556,
      topY: 0.405,
      bottomY: 0.590,
      // 上行：两侧字号大、中间小。edge 为最外侧字号，midFactor 为正中最小字号相对比例
      topEdgeSize: 242,
      topMidFactor: 0.64,
      topGap: -18,               // 上行字间距（设计坐标，负值收紧，让字互相贴近）
      // 下行：字号统一
      bottomSize: 140,
      bottomGap: -12,            // 下行字间距（设计坐标，负值收紧）
      // 整行向右上角倾斜（弧度，负值 = 逆时针，右端抬高）
      tiltTop: -0.058,
      tiltBottom: -0.050,
      maxW: 0.84,                // 整行最大宽度（归一化），超出时整行等比缩小
    },

    counts: {
      bokeh: 15,                 // 蓝色大光晕数量
      stars: 26,                 // 细小星点（克制一点，不抢歌词）
      sparkles: 5,               // 十字星芒
    },
  };

  // 动效模式下唯一允许用户更改的项：字体（默认用有手写感的楷体，贴近学生风）
  LM.FONTS = [
    { id: 'kai',          label: '楷体 · KaiTi（默认）',      css: '"KaiTi", "Kaiti SC", "STKaiti", "FangSong", serif' },
    { id: 'song',         label: '宋体 · SimSun',             css: '"SimSun", "Songti SC", serif' },
    { id: 'yahei',        label: '无衬线 · 微软雅黑',          css: '"Microsoft YaHei", "PingFang SC", sans-serif' },
    { id: 'heiti',        label: '无衬线 · 苹方 / 思源黑',     css: '"PingFang SC", "Source Han Sans SC", "Microsoft YaHei", sans-serif' },
    { id: 'serif-en',     label: '衬线 · Georgia',            css: 'Georgia, "Times New Roman", serif' },
    { id: 'serif-elegant', label: '优雅衬线 · Playfair',      css: '"Playfair Display", Georgia, "Times New Roman", serif' },
  ];
})();
