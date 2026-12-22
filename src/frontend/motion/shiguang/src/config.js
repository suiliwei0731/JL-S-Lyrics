/* 拾光 · 配置（设计坐标一律以 1920×1080 为基准，运行时整体缩放）
   学生风直播间动效：蓝色大光晕 + 教室线稿（左窗右黑板）+ 星点 + 双行歌词。 */
(function () {
  const LM = (window.LM = window.LM || {});

  LM.CONFIG = {
    design: { w: 1920, h: 1080 },

    // 学生风配色：上行金色扫光（暖白字 + 暖金光晕）/ 下行银色歌词 + 冷蓝光晕 + 浅蓝白线稿
    colors: {
      topMain: 0xfff6e4,         // 上行已扫光的字：暖白（沿用原金色扫光的字色）
      topGlow: 0xffc470,         // 上行已扫字背发光：暖金（沿用原金色扫光的光晕）
      bottomMain: 0xe2e8f0,      // 下行已扫光的字：银色
      bottomGlow: 0xd6dfeb,      // 下行已扫字背发光：银色
      unsung: 0x627796,          // 未扫光（还没唱到）的字：深灰蓝
      unsungGlow: 0x4f6484,      // 未扫光字的背发光：深灰蓝（压暗一点，不抢已扫字）
      ink: '242,248,255',        // 线稿墨色（浅蓝白，rgb 串，绘制时配不同 alpha）
      star: 0xf3f8ff,
      starWarm: 0xfff1d2,
    },

    layout: {
      // 拆句字数由本皮肤 effect.json 的 splitPer 声明，SDK 统一执行算法，此处不再保留第二份值。
      // 每句再拆成上下两行：上行先排满 5 字，剩余放下行（最多 5 字）；
      // 超过 10 字的部分已由 SDK 按 splitPer=10 拆到下一句，不在本句内继续折行。
      // 两行整体左右错开（上行偏左、下行偏右），模拟参考图的错落排布
      topCx: 0.452,
      bottomCx: 0.556,
      topY: 0.405,
      bottomY: 0.590,
      // 上行：两侧字号大、中间小。edge 为最外侧字号，midFactor 为正中最小字号相对比例
      topEdgeSize: 242,
      topMidFactor: 0.64,
      topGap: 0,                 // 上行字间距（设计坐标，留一点间隙，不贴字）
      // 外侧字相对中心字的上抬比例：减到很小，只保留“越靠中间底线越高”，
      // 但不做到中线对齐（中心同高）——外包字仍比中间字微高一点，
      // 底线错落也不超过纯中线对齐时因字号差自然产生的幅度
      topLift: 0.020,
      // 下行：字号统一
      bottomSize: 140,
      bottomGap: 0,              // 下行字间距（设计坐标，留一点间隙，不贴字）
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
