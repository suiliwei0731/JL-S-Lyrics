/* 视觉引擎：场景 / 图层管理 / 统一帧循环 / 自适应缩放 */
(function () {
  const LM = window.LM;

  /* ── 单句字数：长句拆成后续的句子，不在句内折行 ──
     规则与基础浮窗（js/overlay.js 的 expandLines）一致：有逐字时间戳就按「词」边界拆，
     否则按字符占比把整句时长摊给各段。拆出来的段各带自己的起止时间，
     于是各自作为独立句子走动效入场，而不是把一句挤进一行再整体缩小。
     每行字数由 config.js 的 layout.lyricPer 定；本目录自包含，不与其它动效共用文件。 */
  function wordList(ln) {
    const ws = (ln && Array.isArray(ln.words) ? ln.words : []).filter(w => w && typeof w.text === 'string')
      .map(w => ({ start_ms: w.start_ms, end_ms: w.end_ms, text: w.text }));
    if (!ws.length) return null;
    while (ws.length && !ws[0].text.trim()) ws.shift();
    while (ws.length && !ws[ws.length - 1].text.trim()) ws.pop();
    if (!ws.length) return null;
    ws[0].text = ws[0].text.replace(/^\s+/, '');
    ws[ws.length - 1].text = ws[ws.length - 1].text.replace(/\s+$/, '');
    // 逐字文本必须能拼回整句，拼不回说明时间戳与正文不同源，宁可退回整句时长摊分
    return ws.map(w => w.text).join('') === ln.text ? ws : null;
  }
  function sliceByChars(text, n) {
    const out = []; let pos = 0;
    while (pos < text.length) {
      let take = Math.min(n, text.length - pos);
      // 尽量在空格处断开，避免把英文单词劈成两半
      if (pos + take < text.length) { const sp = text.slice(pos, pos + take).lastIndexOf(' '); if (sp > 0) take = sp + 1; }
      const piece = text.slice(pos, pos + take); pos += take;
      if (piece.trim()) out.push({ text: piece });
    }
    return out;
  }
  function sliceByWords(ws, n) {
    const out = []; let cur = { text: '', words: [] };
    const flush = () => { if (cur.text) out.push(cur); cur = { text: '', words: [] }; };
    ws.forEach(w => {
      const text = String(w.text || ''), a = Number(w.start_ms), b = Number(w.end_ms), len = Math.max(1, text.length);
      let pos = 0;
      while (pos < text.length) {
        if (cur.text.length >= n) { flush(); continue; }
        const piece = text.slice(pos, pos + n - cur.text.length);
        // 一个词被拆到两句时，按字符占比插值时间
        cur.words.push({
          text: piece,
          start_ms: Math.round(a + (b - a) * (pos / len)),
          end_ms: Math.round(a + (b - a) * ((pos + piece.length) / len)),
        });
        cur.text += piece; pos += piece.length;
      }
    });
    flush();
    return out;
  }
  function retime(chunks, start, end) {
    const total = chunks.reduce((s, c) => s + c.text.length, 0) || 1, span = Math.max(1, end - start);
    let acc = 0;
    chunks.forEach(c => {
      const a = acc / total; acc += c.text.length; const b = acc / total;
      c.start_ms = Math.round(start + span * a); c.end_ms = Math.round(start + span * b);
    });
  }
  function timesOk(chunks) {
    for (let i = 0; i < chunks.length; i++) {
      const c = chunks[i];
      if (!Number.isFinite(c.start_ms) || !Number.isFinite(c.end_ms) || c.end_ms < c.start_ms) return false;
      if (i && c.start_ms < chunks[i - 1].start_ms) return false;
    }
    return true;
  }
  LM.splitLines = function (lines, per) {
    if (!(per > 0) || !lines || !lines.length) return lines || [];
    const out = [];
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i], text = String(ln.text == null ? '' : ln.text);
      if (text.length <= per) { out.push(ln); continue; }
      const start = Number(ln.start_ms) || 0;
      let end = Number(ln.end_ms);
      const next = i + 1 < lines.length ? Number(lines[i + 1].start_ms) : NaN;
      if (!Number.isFinite(end) || end <= start) {
        end = (Number.isFinite(next) && next > start) ? next : start + Math.max(1200, text.length * 240);
      }
      const ws = wordList(ln);
      const chunks = ws ? sliceByWords(ws, per) : sliceByChars(text, per);
      if (!chunks.length) { out.push(ln); continue; }
      if (ws) chunks.forEach(c => { c.start_ms = c.words[0].start_ms; c.end_ms = c.words[c.words.length - 1].end_ms; });
      if (!timesOk(chunks)) retime(chunks, start, end);
      chunks.forEach((c, k) => {
        const item = { text: c.text, start_ms: c.start_ms, end_ms: c.end_ms };
        if (c.words && c.words.length) item.words = c.words;
        // 最后一段收口到原句结束，避免句尾出现空窗
        if (k === chunks.length - 1 && end > item.end_ms) item.end_ms = end;
        out.push(item);
      });
    }
    return out;
  };

  LM.Engine = class Engine {
    constructor(opts) {
      this.host = opts.host;
      // SDK 统一时钟；没有 SDK 的沙盒/离屏脚本仍走下面的旧本地外推（兼容调试工具）
      this.clock = opts.clock || null;
      this.params = Object.assign({
        glow: 1, speed: 1, particles: 1, motion: 1,
        fontCss: LM.FONTS[0].css,
        // 双行歌词的字号见 config.js 的 layout.lyricMainSize / lyricSubSize；
        // 这里保留 fontSize 仅为兼容旧调用方，歌词层不再使用。
        fontSize: 120,
      }, opts.params || {});
      this.layers = [];
      this.t = 0;
      this._line = null;
      this._next = null;
      this._lineKey = '';
      this._pos = 0;
      this._posAt = 0;
      this._playing = false;
      this._frames = 0;
      this._fpsT = 0;
      this._fps = 0;
      this.ready = false;
    }

    async init() {
      const app = new PIXI.Application();
      this.app = app;
      await app.init({
        canvas: this.host.querySelector('canvas'),
        backgroundAlpha: 0,
        antialias: true,
        autoDensity: true,
        resolution: Math.min(window.devicePixelRatio || 1, 2),
        preference: 'webgl',
        powerPreference: 'high-performance',
        // WebView2 透明窗口下，PixiJS 自动渲染可能不清屏导致帧叠加（旧歌词残影）。
        // 禁用自动渲染，由 ticker 手动 clear + render，确保每帧先清屏再绘制。
        autoRender: false,
        clearBeforeRender: true,
      });

      this.world = new PIXI.Container();
      app.stage.addChild(this.world);

      // 不做四边渐隐蒙版：内容直接延伸到画布边界，由窗口矩形自然裁切，
      // 反而更接近「直播画面里内容铺满」的观感（参考 http-test.png 的正确效果）。
      this.buildCurves();

      this.ambient = new LM.AmbientLayer(this);
      this.staff = new LM.StaffLayer(this);
      this.particles = new LM.ParticleLayer(this);
      this.notes = new LM.NoteLayer(this);
      this.lyrics = new LM.LyricsLayer(this);
      this.ornaments = new LM.OrnamentLayer(this);

      this.layers = [this.ambient, this.staff, this.particles, this.notes, this.lyrics, this.ornaments];
      for (const l of this.layers) this.world.addChild(l.root);

      // Fade the staff and its moving highlights together; notes have their own fade.
      const D = LM.CONFIG.design;
      const hFade = new PIXI.Sprite(LM.horizontalFadeTexture(D.w, D.h, 0.12));
      hFade.width = D.w; hFade.height = D.h;
      this.staff.root.mask = hFade;
      this.world.addChild(hFade);

      this.resize();
      this.ro = new ResizeObserver(() => this.resize());
      this.ro.observe(this.host);

      // 不要设 ticker.maxFPS = 60：PixiJS 内部用 Math.round(1000/maxFPS)=17ms 做跳帧判断，
      // 而 60Hz 下 rAF 实际间隔 16.67ms，取整后每帧都被判定为「太早」→ 稳定掉到 30 FPS。
      // 交给 rAF / vsync 自然限帧即可，运动位移用 dt 计算，与帧率无关。
      app.ticker.add((tk) => {
        const dt = Math.min(0.05, tk.deltaMS / 1000);
        this.t += dt;
        for (const l of this.layers) l.update(dt, this.t);

        // 手动渲染：autoRender 已禁用，必须主动调用。
        // app.render() 内部会先 clear（clearBeforeRender=true）再绘制，
        // 杜绝 WebView2 透明模式下可能出现的帧叠加 / 旧歌词残影。
        app.render();

        // 自计数 FPS：PixiJS 的 ticker.FPS 是 1000/elapsedMS 的瞬时值，
        // 会被合成器节流放大成 60/30 反复跳，无法反映真实帧率。
        this._frames++;
        this._fpsT += tk.deltaMS / 1000;    // 用真实墙钟间隔，不能用被 clamp 过的 dt
        if (this._fpsT >= 0.5) {
          this._fps = this._frames / this._fpsT;
          this._frames = 0;
          this._fpsT = 0;
        }
      });

      this.ready = true;
    }

    /* 五条轻微错位的曲线：左低进入、中部起伏、右侧上扬至高音谱号 */
    buildCurves() {
      const C = LM.CONFIG;
      const W = C.design.w, H = C.design.h;
      const n = C.counts.staffCurves;
      this.curves = [];
      for (let i = 0; i < n; i++) {
        const t = (i - (n - 1) / 2) / ((n - 1) / 2 || 1);   // -1..1
        const anchors = C.staffAnchors.map((a, k) => ({
          x: a.x * W + t * 7 + Math.sin(k * 1.3 + i * 1.1) * 5,
          y: a.y * H + t * 15 + Math.sin(k * 1.9 + i * 0.7) * 5,
        }));
        const m = LM.measure(LM.spline(anchors, 26));
        this.curves.push({
          i, m,
          total: m.total,
          alpha: 0.55 + 0.35 * Math.cos(i * 1.1),
          width: 2.3 + (i % 2) * 0.7,
          speed: 150 + i * 21,
          phase: i * 0.37,
        });
      }
    }

    resize() {
      const r = this.host.getBoundingClientRect();
      const W = Math.max(1, Math.floor(r.width));
      const H = Math.max(1, Math.floor(r.height));
      this.app.renderer.resize(W, H);
      const D = LM.CONFIG.design;
      const s = Math.min(W / D.w, H / D.h);
      this.scale = s;
      this.world.scale.set(s);
      this.world.position.set((W - D.w * s) / 2, (H - D.h * s) / 2);
    }

    /* 播放时钟（毫秒，与歌词时间戳同一基准）：以桥接每次轮询同步的播放位置为起点，
       用动画时钟在两次轮询之间做线性外推，让逐字清晰化的精度不取决于 100ms 轮询粒度。
       暂停时冻结在同步值上；外推最多 1s，轮询中断（worker 卡死）时歌词不会一路跑飞。 */
    now() {
      // 唯一时间基准：SDK 的 clock.position() 已包含 offset 与暂停/外推/切歌规则
      if (this.clock && typeof this.clock.position === 'function') return this.clock.position();
      if (!this._playing) return this._pos;
      return this._pos + Math.min(1, this.t - this._posAt) * 1000;
    }

    /* 歌词更新只走歌词图层；曲线 / 音符 / 粒子状态保持不变。
       双行歌词：line 为当前句（上句金色大字），next 为下一句（下句银色小字）。
       同一对句子（start_ms + 文本）只同步播放时钟、不重建字形；
       句子变化时由歌词图层处理「下句升格 + 旧上句退场 + 新下句入场」。 */
    setLyric(line, posMs, playing, next) {
      this._pos = Number(posMs) || 0;
      this._posAt = this.t;
      this._playing = !!playing;

      const curText = line && line.text ? String(line.text) : '';
      const nextText = next && next.text ? String(next.text) : '';
      const key = curText
        ? line.start_ms + '|' + curText + '|' + (nextText ? next.start_ms + '|' + nextText : '')
        : '';
      if (key === this._lineKey) return;
      this._lineKey = key;
      this._line = key ? line : null;
      this._next = key && nextText ? next : null;
      if (this.lyrics) this.lyrics.setLines(this._line, this._next);
    }

    /* 换字体：字形贴图必须按新字体重建 */
    refreshLyric() {
      if (this.lyrics) this.lyrics.setLines(this._line, this._next, true);
    }

    /* 销毁清理：只在 dispose() 的销毁路径调用，正常播放时不触发。
       停 ticker、断开 ResizeObserver、释放 Pixi 资源、丢弃图层引用。 */
    destroy() {
      if (this._destroyed) return;
      this._destroyed = true;
      if (this.ro) { try { this.ro.disconnect(); } catch (e) { /* noop */ } this.ro = null; }
      if (this.app) {
        try { this.app.ticker.stop(); } catch (e) { /* noop */ }
        try { this.app.destroy(); } catch (e) { /* noop */ }
        this.app = null;
      }
      this.layers = [];
      this.world = null;
      this._line = this._next = null;
      this._lineKey = '';
    }

    fps() { return this._fps; }

    count() { return this.particles ? this.particles.activeCount : 0; }
  };
})();
