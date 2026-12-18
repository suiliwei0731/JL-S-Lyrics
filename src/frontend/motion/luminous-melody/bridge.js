/* pywebview 桥接：轮询播放状态，把当前歌词交给动效引擎。
   本文件是「流光乐章」专用的一套桥接，与基础浮窗（js/overlay.js）互不耦合。 */
(function () {
  const LM = window.LM;

  const engine = new LM.Engine({ host: document.getElementById('stage') });
  window.__lm = { engine };

  let lastFont = '';
  let liveLast = 0;
  let liveKey = '';

  // 与基础浮窗一致的取句逻辑：酷狗进度按 ts 外推，小幅回退吞掉，
  // 拖动进度与切歌是大跳变，仍照常跟随。
  function livePos(s) {
    const key = (s.title || '') + '|' + (s.artist || '');
    if (key !== liveKey) { liveKey = key; liveLast = 0; }
    let p = s.position_ms || 0;
    if (s.playing && s.ts) {
      const lag = Date.now() / 1000 - s.ts;
      if (lag > 0 && lag < 2) p += lag * 1000;
    }
    if (s.playing && p < liveLast && liveLast - p < 600) p = liveLast;
    if (p > liveLast) liveLast = p;
    return Math.max(0, p + (s.offset_ms || 0));
  }

  function findIdx(lines, pos) {
    let idx = -1;
    for (let i = 0; i < lines.length; i++) {
      if (pos >= lines[i].start_ms && pos < lines[i].end_ms) { idx = i; break; }
    }
    if (idx === -1) {
      for (let i = lines.length - 1; i >= 0; i--) {
        if (pos >= lines[i].start_ms) { idx = i; break; }
      }
    }
    return idx;
  }

  // 长句先按 config.js 的 layout.lyricPer 拆成后续的句子（不折行），再从拆分结果里取当前句。
  // state 每轮都是新解析出来的对象，用签名比对，避免每 100ms 重拆一遍。
  let splitKey = '', splitOut = [];
  function splitLines(s) {
    const raw = (s && s.lines) || [];
    const per = LM.CONFIG.layout.lyricPer;
    const key = per + '|' + raw.length + '|' + (raw[0] ? raw[0].text : '') + '|' +
      (raw.length ? raw[raw.length - 1].text : '');
    if (key !== splitKey) { splitKey = key; splitOut = LM.splitLines(raw, per); }
    return splitOut;
  }

  // 动效画面只显示正在演唱的这一句：整行交出行对象（含逐字时间戳），
  // 由歌词图层按字自己控制浮现与清晰化，不再需要「当前句 + 下一句」的成对切换。
  function pickLine(s, pos) {
    const lines = splitLines(s);
    const idx = findIdx(lines, pos);
    return idx < 0 ? null : lines[idx];
  }

  // 动效模式下唯一开放的参数是字体；字号、颜色与其余视觉参数保持引擎默认，
  // 背景固定透明（由 style.css 保证），不跟随基础模式的绿幕 / 透明设置。
  function applyFont(s) {
    const fam = String(s.font_family || '');
    if (!fam || fam === lastFont) return;
    lastFont = fam;
    engine.params.fontCss = '"' + fam + '", sans-serif';
    engine.refreshLyric();
  }

  function render(s) {
    applyFont(s);
    const pos = livePos(s);
    // 每轮都同步一次播放位置：同一句内部靠逐字时间戳推进，跨轮询的推进由引擎外推。
    engine.setLyric(pickLine(s, pos), pos, s.playing);
  }

  // 轮询避免重入：上一次 get_state 未返回时跳过本轮，防止响应乱序让歌词回跳。
  let loopBusy = false;
  async function loop() {
    if (loopBusy) return;
    if (!window.pywebview || !window.pywebview.api) return;
    loopBusy = true;
    try {
      const raw = await pywebview.api.get_state();
      render(JSON.parse(raw));
    } catch (e) {
    } finally {
      loopBusy = false;
    }
  }

  // 拖动整窗：走 Python 侧跟随鼠标，避免 pywebview JS 拖拽的坐标问题。
  document.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    try {
      pywebview.api.begin_drag();
    } catch (err) {
    }
  });

  engine.init().then(() => {
    setInterval(loop, 100);
    loop();
  });
})();
