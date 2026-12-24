
  const stage = document.getElementById('stage');
  const list = document.getElementById('list');
  let built = false;
  let lastIdx = -999;
  let lastPrev = -1;
  let lastNext = -1;
  let lastRowSig = '';
  let lastLayoutSig = '';
  let lastModeKey = '';
  function reverseColumns(s) {
    return s.align === 'right' && Number(s.letter_rows) !== 2 && s.lyric_mode !== 'letter';
  }

  function build(lines, splitPlain) {
    ktvIdx = -1;
    ktvSpans = [];
    ktvStyleSig = '';
    ktvLastPos = -1;
    revealIdx = -1;
    revealSpans = [];
    list.innerHTML = '';
    lines.forEach((ln, i) => {
      const div = document.createElement('div');
      div.className = 'line other';
      div.dataset.index = i;
      const row = document.createElement('span');
      row.className = 'row';
      const tri = document.createElement('span');
      tri.className = 'tri'; tri.textContent = '\u25B6';
      row.appendChild(tri);
      const text = document.createElement('span');
      text.className = 'text';
      // 逐字/逐词 span：折行时每个字自然换行，KTV 扫光按 span 上色；
      // 逐字模糊模式遇到无逐字时间戳的 LRC 行时，按整句时长均分出逐字 span 供聚焦使用
      const ws = normalizeWordList(ln) || (splitPlain ? plainWordList(ln) : null);
      if (ws) {
        ws.forEach(w => {
          const sp = document.createElement('span');
          sp.className = 'w';
          sp.dataset.start = w.start_ms;
          sp.dataset.end = w.end_ms;
          sp.textContent = w.text;
          text.appendChild(sp);
        });
      } else {
        const sp = document.createElement('span');
        sp.className = 'w';
        if (Number.isFinite(ln.start_ms) && Number.isFinite(ln.end_ms)) {
          sp.dataset.start = ln.start_ms;
          sp.dataset.end = ln.end_ms;
        }
        sp.textContent = ln.text;
        text.appendChild(sp);
      }
      row.appendChild(text);
      div.appendChild(row);
      list.appendChild(div);
    });
    built = true;
  }

  function applyVars(s) {
    stage.dataset.align = s.align;
    stage.dataset.mode = (s.lyric_mode === 'fan') ? 'fan'
      : (s.lyric_mode === 'letter' ? 'letter' : 'parallel');
    stage.dataset.vertical = s.vertical ? '1' : '0';
    stage.dataset.rows = String(Number(s.letter_rows) === 1 ? 1 : 2);
    stage.style.setProperty('--column-flow', reverseColumns(s) ? 'row-reverse' : 'row');
    // 外圈行向对齐侧偏移，预留同侧内边距，避免字被窗口边缘裁掉
    // （竖版的扇形改在垂直方向展开，不需要这段水平留白）
    const fanPad = (!s.vertical && s.lyric_mode === 'fan' && s.align !== 'center') ? 180 : 0;
    // 信笺双行按拉杆偏移，左右两侧都要留出走位空间
    const offset = Math.max(0, Math.min(600, Number(s.letter_offset) || 0));
    const letterPad = (!s.vertical && s.align !== 'center'
      && Number(s.letter_rows) === 2) ? offset : 0;
    const padLeft = fanPad ? (s.align !== 'right' ? fanPad : 0) : letterPad;
    const padRight = fanPad ? (s.align === 'right' ? fanPad : 0) : letterPad;
    stage.style.setProperty('--fan-pad-left', padLeft + 'px');
    stage.style.setProperty('--fan-pad-right', padRight + 'px');
    stage.classList.toggle('hide-tri', !s.triangle);
    stage.style.setProperty('--font', '"' + s.font_family + '", "' + s.font_family + '", sans-serif');
    stage.style.setProperty('--cur-color', s.cur_color);
    stage.style.setProperty('--cur-size', s.cur_size + 'px');
    stage.style.setProperty('--other-color', s.other_color);
    stage.style.setProperty('--other-size', s.other_size + 'px');
    stage.style.setProperty('--line-gap', s.line_gap + 'px');
    stage.style.setProperty('--speed', s.scroll_speed + 's');
    const triSize = Number(s.tri_size);
    stage.style.setProperty('--tri-size', (Number.isFinite(triSize) ? triSize : 26) + 'px');
    const maxChars = Math.max(6, Math.min(50, Number(s.max_chars) || 10));
    stage.style.setProperty('--max-chars', maxChars);
    stage.classList.toggle('ktv-on', !!s.karaoke);
    stage.classList.toggle('reveal-on', !!s.karaoke_reveal);
    stage.classList.toggle('no-scroll', s.scroll_anim === false);
    stage.style.setProperty('--ktv-color', s.karaoke_color || '#ff4d4d');
    const transparent = s.bg_mode === 'transparent';
    const bg = transparent ? 'transparent' : (s.bg_color || '#00ff00');
    document.documentElement.style.background = bg;
    document.body.style.background = bg;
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

  // 扇形模式：所有行围绕同一个圆心旋转。圆心固定在对齐侧、当前行垂直中心的高度
  // （左对齐在左侧、右对齐在右侧），所以行离当前行越远，旋转角越大、位置也越向外。
  // 半径与行距成反比：行距越大半径越小（弧更弯），行距越小半径越大（弧更平）。
  function fanRadius(s) {
    const gap = Math.max(0, Number(s.line_gap) || 0);
    return Math.min(20000, Math.max(300, 38369 / Math.max(1, gap)));
  }

  function fanStep(s) {
    const spacing = ((Number(s.cur_size) + Number(s.other_size)) / 2) * 1.25 + Number(s.line_gap);
    const radius = fanRadius(s);
    let step = Math.max(Math.PI / 1800, Math.min(Math.PI / 9, spacing / radius));
    const halfLimit = s.vertical ? (MAX_WIN_W - 80) / 2 : (1200 - PAD_TOP - PAD_BOTTOM - SIZE_SLACK) / 2;
    fanSlots(s, (d, length, thickness) => {
      // (radius + text length) * sin(angle) is the outer tip's distance from the axis.
      const room = Math.max(0, halfLimit - thickness);
      step = Math.min(step, Math.asin(Math.min(1, room / (radius + length))) / d);
    });
    return step;
  }

  // Include the slots just outside the visible range: they still paint during the fade.
  function fanReach(s, prev, next) {
    return Math.max(prev, next) + (s.scroll_anim === false ? 0 : 1);
  }

  function fanSlots(s, visit) {
    const cur = Number(s.cur_size), other = Number(s.other_size);
    const chars = Math.min(Number(s.max_chars) || 10, longestLine(s.lines));
    const marker = s.triangle ? 1.35 * Number(s.tri_size || 0) : 0;
    const pair = Number(s.letter_rows) === 2;
    const {prev, next} = visibleRows(s, 0);
    const reach = fanReach(s, prev, next) + (pair && s.scroll_anim !== false ? 1 : 0);
    for (let d = 1; d <= reach; d++) {
      const size = pair && d === 1 ? cur : Math.max(12, other - 12 * (d - 1));
      const length = chars * size * (s.vertical ? 1.25 : 1) +
        (!s.vertical && pair ? Number(s.letter_offset) || 0 : 0);
      visit(d, length, (size * 1.25 + marker) / 2);
    }
  }

  function fanHalfExtent(s) {
    const step = fanStep(s), radius = fanRadius(s);
    let extent = (Number(s.cur_size) * 1.25 + (s.triangle ? 1.35 * s.tri_size : 0)) / 2;
    fanSlots(s, (d, length, thickness) => {
      extent = Math.max(extent, (radius + length) * Math.sin(d * step) + thickness);
    });
    return Math.ceil(extent);
  }

  // 用隐藏测量盒量出每一行的最终布局位置（字号过渡期间 offsetHeight 是中间值）
  function fanGeometry(end) {
    const box = document.createElement('div');
    box.className = 'measure-box';
    const sc = stateCache || {};
    const fanPad = (sc.lyric_mode === 'fan' && sc.align !== 'center') ? 180
      : (sc.lyric_mode === 'letter' && !sc.vertical && sc.align !== 'center'
        ? 2 * (Number(sc.line_gap) || 0) : 0);
    box.style.width = Math.max(40, (window.innerWidth || 0) - 80 - fanPad) + 'px';
    for (let i = 0; i <= end; i++) {
      const src = list.children[i];
      if (!src) break;
      const c = src.cloneNode(true);
      c.classList.remove('off');
      box.appendChild(c);
    }
    stage.appendChild(box);
    const geo = [];
    for (let i = 0; i < box.children.length; i++) {
      const el = box.children[i];
      geo.push({ top: el.offsetTop, h: el.offsetHeight });
    }
    stage.removeChild(box);
    return geo;
  }

  function clearFan(el) {
    el.style.transform = '';
    el.style.transformOrigin = '';
  }

  // 竖版扇形几何：量出每一列在最终字号下的横向位置、列宽与列高
  function verticalFanGeometry(end) {
    const sc = stateCache || {};
    const box = document.createElement('div');
    box.className = 'measure-box';
    box.style.width = Math.max(120, window.innerWidth || 0) + 'px';
    // 高度按当前窗口减去上下留白，列的对齐方式才和真实列表一致
    box.style.height = Math.max(120, (window.innerHeight || 0) - PAD_TOP - PAD_BOTTOM) + 'px';
    box.style.display = 'flex';
    box.style.flexDirection = 'var(--column-flow)';
    box.style.alignItems = Number(sc.letter_rows) === 2 ? 'flex-start' : sc.align === 'right' ? 'flex-end'
      : (sc.align === 'center' ? 'center' : 'flex-start');
    box.style.gap = Math.max(0, Number(sc.line_gap) || 0) + 'px';
    for (let i = 0; i <= end; i++) {
      const src = list.children[i];
      if (!src) break;
      const c = src.cloneNode(true);
      c.classList.remove('off');
      box.appendChild(c);
    }
    stage.appendChild(box);
    const geo = [];
    for (let i = 0; i < box.children.length; i++) {
      const el = box.children[i];
      geo.push({
        left: el.offsetLeft, w: el.offsetWidth,
        top: el.offsetTop, h: el.offsetHeight,
      });
    }
    stage.removeChild(box);
    return geo;
  }

  // 竖版扇形：横版是左右扇，竖版映射成上下扇——
  // 左对齐向上弯（轴在列顶），右对齐向下弯（轴在列底）
  function applyVerticalFan(idx, s) {
    const children = list.children;
    const R = fanRadius(s);
    const stepRad = fanStep(s);
    const stepDeg = stepRad * 180 / Math.PI;
    const geo = verticalFanGeometry(children.length - 1);
    const g0 = geo[idx];
    if (!g0) return;
    const up = s.align !== 'right';
    const side = reverseColumns(s) ? -1 : 1;
    const cx = g0.left + g0.w / 2;   // 扇形的轴心横坐标
    const refTop = g0.top;
    const refBottom = g0.top + g0.h;
    for (let i = 0; i < children.length; i++) {
      const el = children[i];
      const g = geo[i];
      const d = i - idx;
      const origin = up ? 'center top' : 'center bottom';
      if (!g || d === 0) {
        el.style.transform = '';
        el.style.transformOrigin = origin;
        continue;
      }
      const phi = d * stepRad;
      // 列中心落在以「当前列正上方 / 正下方 R」为圆心的弧上
      const dx = (cx + side * R * Math.sin(phi)) - (g.left + g.w / 2);
      // 离当前列越远，扇形张开得越多：左对齐往上、右对齐往下
      const arc = Math.min(180, R * (1 - Math.cos(phi)));
      const dy = Number(s.letter_rows) === 2 ? 0 : up
        ? (refTop - g.top) - arc
        : (refBottom - (g.top + g.h)) + arc;
      const rot = -side * (up ? 1 : -1) * d * stepDeg;
      el.style.transformOrigin = origin;
      el.style.transform = 'translate(' + dx.toFixed(2) + 'px,' +
        dy.toFixed(2) + 'px) rotate(' + rot.toFixed(2) + 'deg)';
    }
  }

  function applyFan(idx, next, s) {
    const children = list.children;
    if (s.lyric_mode !== 'fan' || s.align === 'center') {
      for (let i = 0; i < children.length; i++) clearFan(children[i]);
      return;
    }
    if (s.vertical) {
      applyVerticalFan(Number(s.letter_rows) === 2 ? idx - idx % 2 : idx, s);
      return;
    }
    const R = fanRadius(s);
    // 相邻行的弧长间距约等于设定行距，角度由「行距 / 半径」得到
    const stepRad = fanStep(s);
    const stepDeg = stepRad * 180 / Math.PI;
    // 所有行都预先排到扇形位置（含还未进场的行），进场时才不会从水平位置临时旋转过去
    const last = children.length - 1;
    const geo = fanGeometry(last);
    if (!geo[idx]) return;
    const cy = geo[idx].top + geo[idx].h / 2;   // 固定的圆心高度
    const right = s.align === 'right';
    for (let i = 0; i < children.length; i++) {
      const el = children[i];
      const d = i - idx;
      const g = geo[i];
      if (!g || d === 0) {
        // 当前行回到水平时仍以对齐侧为轴，避免轴心突然跳到中心、看起来像反向旋转
        el.style.transform = '';
        el.style.transformOrigin = right ? 'right center' : 'left center';
        continue;
      }
      const phi = d * stepRad;
      const baseY = g.top + g.h / 2;
      const dy = (cy + R * Math.sin(phi)) - baseY;      // 沿圆弧落位
      // 外圈行向对齐侧偏移：左对齐时整体向左，当前行最靠右
      const dx = (right ? 1 : -1) * Math.min(180, R * (1 - Math.cos(phi)));
      const rot = (right ? -d : d) * stepDeg;
      el.style.transformOrigin = right ? 'right center' : 'left center';
      el.style.transform = 'translate(' + dx.toFixed(2) + 'px,' +
        dy.toFixed(2) + 'px) rotate(' + rot.toFixed(2) + 'deg)';
    }
  }

  // 双行：上一句偏对齐内侧、当前句反向，形成错位；居中不做偏移。
  // 竖版把错位方向从水平映射到垂直：左对齐往上错开，右对齐往下错开。
  function applyLetterOffsets(s) {
    const rows2 = Number(s.letter_rows) === 2;
    const center = s.align === 'center';
    const idx = lastIdx;
    const pairBase = idx - (((idx % 2) + 2) % 2);
    if (s.vertical) return; // The complete second column (including its marker) drops as a unit.
    const on = rows2;
    const step = Math.max(0, Math.min(600, Number(s.letter_offset) || 0));
    const sign = s.align === 'right' ? -1 : 1;
    Array.from(list.children).forEach((el, i) => {
      const text = el.querySelector('.text');
      if (!text) return;
      let dx = 0;
      if (on && !center && step && !el.classList.contains('off')) {
        // 组内上句偏对齐内侧、下句反向
        const lower = i === pairBase + 1;
        dx = (lower ? step : -step) * sign;
      }
      text.style.transform = dx ? 'translateX(' + dx + 'px)' : '';
    });
  }

  // 竖版窗口高度按「本首歌最长的一句」固定：
  // 每换一句都改窗口高度会让透明浮窗反复重排，滚动时看到的就是闪烁；
  // 固定后滚动期间窗口尺寸不再变化，只有换歌/改设置时才调整一次。
  function longestLine(lines) {
    let maxLen = 0;
    for (let i = 0; i < lines.length; i++) {
      const t = lines[i] && lines[i].text;
      if (t && t.length > maxLen) maxLen = t.length;
    }
    return maxLen;
  }

  function verticalSpan(s) {
    const em = Math.max(12, Number(s.cur_size), Number(s.other_size));
    const maxLen = longestLine(s.lines);
    const span = Math.round(maxLen * em) + Math.round(em * 0.25);
    return Math.min(span, 1200 - PAD_TOP - PAD_BOTTOM - SIZE_SLACK);
  }

  // 竖版双行错位的实际错开量：受窗口高度上限（1200）约束，
  // 保证错开后的两列都在浮窗内，不会因为数值过大被裁掉
  function verticalStagger(s, span) {
    if (Number(s.letter_rows) !== 2) return 0;
    const step = Math.max(0, Math.min(600, Number(s.letter_offset) || 0));
    if (!step) return 0;
    const room = 1200 - PAD_TOP - PAD_BOTTOM - SIZE_SLACK - (Number(span) || 0);
    return Math.max(0, Math.min(step, Math.floor(room)));
  }

  function otherSize(s, distance) {
    return Math.max(12, (Number(s.other_size) || 30) - 12 * (distance - 1));
  }

  function updateClasses(idx, prev, next, s) {
    const children = list.children;
    const start = idx - prev;
    const end = idx + next;
    const cur = Number(s.cur_size) || 64;
    // 双行按固定两句一组：组内上下句都用当前歌词样式
    const rows2 = Number(s.letter_rows) === 2;
    const pairBase = rows2 ? idx - (((idx % 2) + 2) % 2) : idx;
    // 模糊模式：组内还没轮到的那一句完全透明；扫光模式正常显示底色
    const hidePending = !!s.karaoke_reveal;
    for (let i = 0; i < children.length; i++) {
      const el = children[i];
      el.classList.remove('current', 'donecur', 'pendcur', 'other', 'near', 'far', 'farther', 'off');
      // 双行时以整组的起点为基准算距离，避免组内切换上下句时
      // 组外行的字号变化，导致滚动目标或窗口高度发生细微位移
      const dist = Math.abs(i - (rows2 ? pairBase : idx));
      const inPair = rows2 && i >= pairBase && i <= pairBase + 1;
      const isDoneCur = inPair && i < idx;
      const isPending = inPair && i > idx;
      // 当前行字号与上下行完全独立：上下行以「上下歌词字号」为起点，
      // 每远一行递减 12px（最低 12px），调当前行不会影响它们
      const size = (dist === 0 || inPair) ? cur
        : otherSize(s, dist);
      el.style.fontSize = size + 'px';
      // 只有可见行参与绘制，其余行隐藏但保留布局占位
      const visible = i >= start && i <= end;
      if (!visible || (isPending && hidePending)) el.classList.add('off');
      if (i === idx) {
        el.classList.add('current');
      } else if (isDoneCur) {
        el.classList.add('donecur');
        // 上一句始终呈「加载完成」：扫光为完全扫光色，模糊为全部清晰
        if (s.karaoke) finishKtvLine(el, s.karaoke_color || '#ff4d4d');
        else if (s.karaoke_reveal) clearRevealLine(el);
      } else if (isPending) {
        el.classList.add('pendcur');
        if (s.karaoke_reveal && !s.karaoke) maskRevealLine(el);
      } else {
        el.classList.add('other');
      }
    }
    // 字号定好后再按固定圆心重排扇形位置
    applyLetterOffsets(s);
    applyFan(idx, next, s);
    if (s.karaoke_reveal && !s.karaoke) {
      // 双行：提前把下一组上句也压成最高模糊，避免它成为当前句时闪现完整文字
      if (rows2) {
        for (let i = Math.max(0, start - 1); i <= Math.min(children.length - 1, end + 1); i++) {
          if (i === idx) continue;
          if (i >= pairBase && i < idx) continue;   // 已完成的上句保持清晰
          maskRevealLine(children[i]);
        }
      }
      // 切当前行时立即套用模糊等级，避免整句清晰文字闪现一帧
      updateReveal(idx, s, livePos(s));
    }
  }

  /* ==========================================================
   * 滚动位移：只在「切换行」时锁定一次目标位置
   *
   * 以前每个轮询（100ms）都读一次 first.offsetTop 再写 transform，
   * 而字号过渡期间 offsetTop 是不断变化的中间值 —— 目标被反复改写，
   * 每次都会重新开始一段过渡，看起来就是「一顿一顿地挪 + 放大缩小」。
   * 现在改成：切换行的瞬间，在隐藏测量盒里按目标字号量出最终位置，
   * 只写一次 transform，让滚动和字号用同样的时长/缓动一起走完。
   * ========================================================== */
  let scrollTargetY = null;      // 已写入的滚动目标
  let scrollVerifyAt = 0;        // 动画结束后用真实 DOM 校验一次
  let scrollDirty = false;       // 窗口宽度/DPI 变化后需要按新宽度重新定位

  // 量出可见行的滚动目标与总高度。
  // 平行模式按 offsetTop 累计；扇形模式按旋转后文字的实际外接范围计算，
  // 保证斜行的两端不会被浮窗上下边缘裁掉。
  // 竖向：可见列并排。用隐藏测量盒按「最终字号」量出横向对齐目标、最高列高
  // 与整窗宽度。直接读实时 offsetWidth 会拿到字号过渡中的中间值，窗口宽度
  // 会跟着来回变，右边一列的字因此被窗口边缘裁掉。
  // 扇形另计弧高与旋转后文字的投影；普通列使用未旋转的布局边界。
  // 只在测量盒补齐首尾空槽；真实列表、歌词索引和逐字时间都不变。
  function missingSlots(box, s, idx, prev, next) {
    if (s.lyric_mode !== 'parallel' || Number(s.letter_rows) === 2 ||
        (idx >= prev && idx + next < s.lines.length)) return [0, 0];
    const first = box.firstElementChild, last = box.lastElementChild;
    const total = s.lines.length;
    const slot = i => {
      const el = first.cloneNode(true);
      el.className = 'line other';
      el.style.fontSize = otherSize(s, Math.abs(idx - i)) + 'px';
      el.querySelector('.text').textContent = '字';
      return el;
    };
    for (let i = -1; i >= idx - prev; i--) box.prepend(slot(i));
    for (let i = total; i <= idx + next; i++) box.append(slot(i));
    const edge = (el, end) => {
      const r = el.getBoundingClientRect();
      if (!s.vertical) return end ? r.bottom : r.top;
      return reverseColumns(s) ? (end ? -r.left : -r.right) : (end ? r.right : r.left);
    };
    return [first === box.firstElementChild ? 0 : edge(first, false) - edge(box.firstElementChild, false),
            last === box.lastElementChild ? 0 : edge(box.lastElementChild, true) - edge(last, true)];
  }

  function measureVertical(s, idx, prev, next, winWidth, extraTop) {
    const lines = (s && s.lines) || [];
    const children = list.children;
    if (!lines.length || !children.length) return null;
    const centeredFan = s.lyric_mode === 'fan' && s.align === 'center';
    const extra = centeredFan && s.scroll_anim !== false ? (Number(s.letter_rows) === 2 ? 2 : 1) : 0;
    const { start, end } = visibleRange(lines.length, idx, prev + extra, next + extra, extraTop);
    if (start > end) return null;
    const winW = Math.max(120, Number(winWidth) || 900);
    const pad = 40;
    const fan = (s.lyric_mode === 'fan' && s.align !== 'center');
    const box = document.createElement('div');
    box.className = 'measure-box';
    box.style.width = winW + 'px';
    box.style.padding = '0 ' + pad + 'px';
    box.style.display = 'flex';
    box.style.flexDirection = 'var(--column-flow)';
    box.style.alignItems = 'flex-start';
    box.style.gap = Math.max(0, Number(s.line_gap) || 0) + 'px';
    for (let i = 0; i <= end; i++) {
      const src = children[i];
      if (!src) continue;
      const c = src.cloneNode(true);
      c.classList.remove('off');
      box.appendChild(c);
    }
    stage.appendChild(box);
    let maxH = 0, minLeft = Infinity, maxRight = -Infinity;
    for (let i = start; i <= end && i < box.children.length; i++) {
      const el = box.children[i];
      if (!el) continue;
      maxH = Math.max(maxH, el.offsetHeight);
      minLeft = Math.min(minLeft, el.offsetLeft);
      maxRight = Math.max(maxRight, el.offsetLeft + el.offsetWidth);
    }
    // Match the same physical edge in the probe and the live list. For reverse flow
    // both right edges move together on resize, so their difference is width independent.
    const reverse = reverseColumns(s);
    let target = reverse ? maxRight - (winW - pad) : minLeft - pad;
    let width = Math.ceil(maxRight - minLeft + 2 * pad);
    const [before, after] = missingSlots(box, s, idx, prev, next);
    target += reverse ? before : -before;
    width += before + after;
    let arcPad = 0;
    if (fan) {
      const pair = Number(s.letter_rows) === 2;
      const anchor = box.children[pair ? start : idx];
      if (anchor) {
        const half = fanHalfExtent(s);
        width = Math.max(120, Math.min(2000, Math.ceil(half * 2 + pad * 2)));
        const center = anchor.offsetLeft + anchor.offsetWidth / 2;
        target = center - (reverse ? winW - width / 2 : width / 2);
        const phi = fanStep(s) * fanReach(s, prev, next);
        arcPad = Math.ceil((pair ? 0 : Math.min(180, fanRadius(s) * (1 - Math.cos(phi))))
          + anchor.offsetWidth / 2 * Math.sin(phi));
      }
    }
    stage.removeChild(box);
    if (!maxH || !(maxRight > minLeft)) return null;
    return {
      axis: 'x',
      target: target,
      span: maxH,
      width: width,
      arcPad: arcPad,
    };
  }

  function measureLayout(s, idx, prev, next, winWidth, extraTop) {
    const lines = (s && s.lines) || [];
    const children = list.children;
    if (!lines.length || !children.length) return null;
    if (s.vertical) return measureVertical(s, idx, prev, next, winWidth, extraTop);
    const fan = s.lyric_mode === 'fan';
    const overscan = fan && s.scroll_anim !== false ? (Number(s.letter_rows) === 2 ? 2 : 1) : 0;
    const { start, end } = visibleRange(lines.length, idx, prev + overscan, next + overscan, !fan && extraTop);
    if (start > end) return null;
    const box = document.createElement('div');
    box.className = 'measure-box';
    const fanPad = (s.lyric_mode === 'fan' && s.align !== 'center') ? 180
      : (s.lyric_mode === 'letter' && !s.vertical && s.align !== 'center'
        ? 2 * (Number(s.line_gap) || 0) : 0);
    box.style.width = Math.max(40, winWidth - 80 - fanPad) + 'px';
    for (let i = 0; i <= end; i++) {
      const src = children[i];
      if (!src) continue;
      const c = src.cloneNode(true);
      c.classList.remove('off');
      box.appendChild(c);
    }
    stage.appendChild(box);
    const first = box.children[start];
    let target = first ? first.offsetTop : 0;
    let span = 0;
    if (first) {
      const last = box.children[box.children.length - 1];
      span = (last.offsetTop + last.offsetHeight) - first.offsetTop;
    }
    if (fan && first) {
      // 扇形行有旋转，不能再用 offsetTop（布局位置不含旋转）；
      // 直接取行内文字相对测量盒的实际外接范围，斜行两端才不会被裁掉。
      const boxRect = box.getBoundingClientRect();
      let minTop = Infinity, maxBottom = -Infinity;
      for (let i = start; i <= end; i++) {
        const el = box.children[i];
        const row = el && el.querySelector('.row');
        if (!row) continue;
        const rr = row.getBoundingClientRect();
        const text = row.querySelector('.text').getBoundingClientRect();
        const top = rr.top - boxRect.top;
        const bottom = rr.bottom - boxRect.top;
        minTop = Math.min(minTop, top, text.top - boxRect.top);
        maxBottom = Math.max(maxBottom, bottom, text.bottom - boxRect.top);
      }
      if (minTop !== Infinity && maxBottom > minTop) {
        // 以「当前行中心」为滚动锚点：当前行始终居中，切行时整列按行距匀速上移；
        // 旋转外扩的部分按上下较大的那一侧对称留白，斜行两端不会被裁掉。
        const curEl = box.children[idx];
        if (curEl) {
          const center = curEl.offsetTop + curEl.offsetHeight / 2;
          const up = Math.max(0, center - minTop);
          const down = Math.max(0, maxBottom - center);
          const h = Math.max(curEl.offsetHeight, 2 * Math.max(up, down,
            s.align === 'center' ? 0 : fanHalfExtent(s)));
          target = center - h / 2;
          span = h;
        }
      }
    }
    const [before, after] = missingSlots(box, s, idx, prev + (extraTop ? 1 : 0), next);
    stage.removeChild(box);
    return { target: target - before, span: span + before + after };
  }

  // 双行按固定两句一组显示（0-1、2-3、4-5……）：
  // 组内上一句先加载并保持完成态，下一句未到之前完全透明；
  // 两句都完成后才滚动到下一组。信笺单行只看当前句。
  function visibleRows(s, idx) {
    let prev = (s && s.prev_rows === undefined) ? 1 : Number(s && s.prev_rows);
    let next = (s && s.next_rows === undefined) ? 1 : Number(s && s.next_rows);
    if (Number(s && s.letter_rows) === 2) {
      const odd = (Number(idx) % 2) === 1;
      prev = odd ? 1 : 0;
      next = odd ? 0 : 1;
    } else if (s && s.lyric_mode === 'letter') { prev = 0; next = 0; }
    return { prev: prev, next: next };
  }

  function scrollSpeedMs() {
    const v = Number(stateCache && stateCache.scroll_speed);
    return Math.max(0, (Number.isFinite(v) ? v : 0.1) * 1000);
  }

  function scrollTransform(s, target) {
    return (s && s.vertical ? 'translateX(' : 'translateY(') + (-target) + 'px)';
  }

  function applyScroll(idx, prev, instant) {
    if (!list.children.length || idx < 0) return;
    const s = stateCache || {};
    const rows = visibleRows(s, idx);
    const m = measureLayout(s, idx, rows.prev, rows.next,
      window.innerWidth || 900, false);
    if (!m) return;
    const target = m.target;
    if (!instant && scrollTargetY !== null && Math.abs(target - scrollTargetY) < 0.5) return;
    scrollTargetY = target;
    const tf = scrollTransform(s, target);
    if (instant) {
      stage.classList.add('no-anim');
      list.style.transform = tf;
      void list.offsetHeight;
      requestAnimationFrame(() => stage.classList.remove('no-anim'));
      scrollVerifyAt = 0;
      return;
    }
    list.style.transform = tf;
    scrollVerifyAt = performance.now() + scrollSpeedMs() + 80;
  }

  // 过渡结束后用真实 DOM 校准（字体回退等极端情况下的兜底）
  function verifyScroll(idx, prev) {
    const s = stateCache || {};
    const rows = visibleRows(s, idx);
    const m = measureLayout(s, idx, rows.prev, rows.next,
      window.innerWidth || 900, false);
    if (!m) return;
    const target = m.target;
    if (scrollTargetY !== null && Math.abs(target - scrollTargetY) <= 1) return;
    scrollTargetY = target;
    list.style.transition = 'transform .12s ease';
    list.style.transform = scrollTransform(s, target);
    setTimeout(() => { list.style.transition = ''; }, 160);
  }

  function placeTriangle(idx) {}

  /* ==========================================================
   * 窗口尺寸 = 可见行的实际高度 + 顶部/底部留白
   * 可见行 = idx-prev ~ idx+next，只由行数配置决定。
   *
   * 高度不再用「字符数 ÷ 单行字数」估算折行（估少了会把下面几行
   * 裁掉，表现就是下一次歌词有时不显示），而是在隐藏测量盒里用
   * 真实字体、真实宽度、真实箭头占位重建这几行，直接量实际高度。
   * ========================================================== */
  const PAD_TOP = 18;         // 顶部预留空白
  const PAD_BOTTOM = 10;
  const SIZE_SLACK = 2;       // 像素余量，避免亚像素舍入裁边
  const MAX_WIN_W = 2000;     // 与 OverlayApi 的原生窗口上限一致

  function computeWidth(s, idx, prev, next) {
    const maxChars = Math.max(6, Math.min(50, Number(s.max_chars) || 10));
    const em = Number(s.cur_size) || 64;
    const fanPad = (s.lyric_mode === 'fan' && s.align !== 'center') ? 180 : 0;
    const letterPad = (!s.vertical && s.align !== 'center'
      && Number(s.letter_rows) === 2)
      ? 2 * Math.max(0, Math.min(600, Number(s.letter_offset) || 0)) : 0;
    return Math.max(120, Math.min(MAX_WIN_W,
      Math.ceil((maxChars + 1.5) * em + 100 + fanPad + letterPad)));
  }

  function visibleRange(total, idx, prev, next, extraTop) {
    return {
      start: Math.max(0, idx - prev - (extraTop ? 1 : 0)),
      end: Math.min(total - 1, idx + next),
    };
  }

  // 过渡结束后再量一次真实 DOM（兜底：字体回退/渲染差异导致测量盒偏小）
  function measureLiveSpan(idx, prev, next) {
    const children = list.children;
    if (!children.length) return 0;
    const { start, end } = visibleRange(children.length, idx, prev, next);
    if (start > end) return 0;
    const s = stateCache || {};
    if (s.vertical) {
      let maxH = 0;
      for (let i = start; i <= end; i++) {
        if (children[i]) maxH = Math.max(maxH, children[i].getBoundingClientRect().height);
      }
      return maxH;
    }
    if (s.lyric_mode === 'fan' && s.align !== 'center') {
      let minTop = Infinity, maxBottom = -Infinity;
      for (let i = start; i <= end; i++) {
        const row = children[i] && children[i].querySelector('.row');
        if (!row) continue;
        const r = row.getBoundingClientRect();
        if (r.top < minTop) minTop = r.top;
        if (r.bottom > maxBottom) maxBottom = r.bottom;
      }
      return maxBottom > minTop ? maxBottom - minTop : 0;
    }
    const a = children[start].getBoundingClientRect();
    const b = children[end].getBoundingClientRect();
    return b.bottom - a.top;
  }

  function heightForSpan(span) {
    return Math.max(50, Math.min(1200, Math.ceil(PAD_TOP + PAD_BOTTOM + span + SIZE_SLACK)));
  }

  let lastWinH = 0, lastSizeAt = 0;
  let lastReqW = -1, widthSettleUntil = 0;
  const WIDTH_SETTLE_MS = 260;

  function fitSize(s, idx, prev, next) {
    if (!s.lines || !s.lines.length) return;
    const now = performance.now();

    // 竖版：列宽与列高只由最终字号决定，和窗口宽度无关，
    // 所以宽度、高度一次量好一起提交，不再走「先改宽再改高」的流程。
    // 宽度必须用测量盒里的最终字号算，读实时宽度会在字号过渡期间
    // 量到中间值，窗口宽度跟着来回跳，边上的字被裁掉。
    if (s.vertical) {
      const measured = measureVertical(s, idx, prev, next,
        window.innerWidth || 900, false);
      if (!measured || !measured.span) { fitSig = ''; return; }
      // 高度固定按「本首歌最长的一句」来算：每换一句都改窗口高度会让透明
      // 浮窗频繁重排，滚动时看到的就是闪烁。固定后滚动期间窗口不再变形。
      const span = Math.max(verticalSpan(s), measured.span);
      // 双行错位量受窗口高度约束，量到实际错开量后再排一次错位
      const stagger = verticalStagger(s, span);
      stage.style.setProperty('--pair-drop', stagger + 'px');
      stage.style.setProperty('--fan-top', (s.align !== 'right' ? measured.arcPad : 0) + 'px');
      stage.style.setProperty('--fan-bottom', (s.align === 'right' ? measured.arcPad : 0) + 'px');
      const w = Math.max(120, Math.min(2000, measured.width));
      const h = heightForSpan(span + stagger + measured.arcPad);
      const drift = Math.abs(window.innerWidth - w) > 3
        || Math.abs(window.innerHeight - h) > 3;
      if (w === lastReqW && h === lastWinH && !(drift && now - lastSizeAt > 800)) return;
      lastReqW = w;
      lastWinH = h;
      lastSizeAt = now;
      pywebview.api.set_overlay_size(w, h);
      return;
    }

    const targetW = computeWidth(s, idx, prev, next);

    // 宽度优先：先只应用宽度，等它真正生效后，再按「实际可用宽度」量高度。
    // 若直接按目标宽度估算高度，一旦实际窗口更窄，真实折行会更多，
    // 下面几行就会被窗口底边裁掉（表现是偶尔不显示）。
    if (targetW > 0 && targetW !== lastReqW) {
      lastReqW = targetW;
      fitSig = '';
      scrollDirty = true;           // 宽度变化会改变折行，滚动位置要按新宽度重算
      widthSettleUntil = now + WIDTH_SETTLE_MS;
      // 先用目标宽度给一个过渡高度，避免等宽度生效的这一小段时间里底部被裁
      const interim = measureLayout(s, idx, prev, next, targetW, true);
      const keepH = (interim && interim.span)
        ? heightForSpan(interim.span)
        : Math.max(50, Math.round(window.innerHeight || 140));
      lastWinH = keepH;
      lastSizeAt = now;
      pywebview.api.set_overlay_size(targetW, keepH, s.align === 'right');
      return;
    }
    if (now < widthSettleUntil) {
      fitSig = '';                  // 宽度生效后允许再排一次
      return;
    }

    const winW = window.innerWidth || (targetW > 0 ? targetW : 900);
    // extraTop：切换当前行时整段歌词要向上滚动一行，
    // 滚出窗口上方的那一行在动画期间仍占着位置，下面几行因此被顶到窗口外。
    // 高度把这一行也算进来，滚动全程都在窗口内，动画结束多余的空白是透明的。
    const measured = measureLayout(s, idx, prev, next, winW, true);
    if (!measured || !measured.span) return;
    const h = heightForSpan(measured.span);
    // 窗口被外部改过尺寸（切换模式/DPI 变化）时兜底纠正，最多 0.8s 一次
    const drift = Math.abs(window.innerHeight - h) > 3;
    if (h === lastWinH && !(drift && now - lastSizeAt > 800)) return;
    lastWinH = h;
    lastSizeAt = now;
    pywebview.api.set_overlay_size(0, h);
  }

  function verifySize(s, idx, prev, next) {
    if (!s.lines || !s.lines.length) return;
    const span = measureLiveSpan(idx, prev, next);
    if (!span) return;
    const h = heightForSpan(span);
    // 只在真实内容比窗口更高时补救，不主动缩小，避免来回抖动
    if (h > lastWinH + 1 && h > window.innerHeight + 1) {
      lastWinH = h;
      lastSizeAt = performance.now();
      pywebview.api.set_overlay_size(0, h);
    }
  }

  let fitTimer = null, fitSig = '', verifyTimer = null, verifyTimer2 = null;

  // 单句字数决定行怎么拆、文字有多宽，但窗口宽度原本要等 scheduleFit 的 60ms
  // 定时器才调整。这几十毫秒里新拆出的文字已经落在旧宽度的窗口里，右对齐时
  // 文字被挤出窗口右边裁掉，等窗口跟上才归位，就是调单句字数时的闪烁。
  // computeWidth 只依赖配置、与当前句无关，所以在重建行元素后用同一个渲染帧
  // 把新宽度发出去，窗口和文字一起到位，右对齐锚点不动，就没有中间错位帧。
  // 这里只改宽度：单句字数只影响拆行、不改变可见行高，高度沿用当前值，
  // 真实高度仍由宽度生效后的常规流程测量，避免提前测量量到中间态把窗口压矮。
  function requestWidth(s) {
    if (s.vertical) return;
    const targetW = computeWidth(s, -1, 0, 0);
    if (targetW <= 0 || targetW === lastReqW) return;
    lastReqW = targetW;
    fitSig = '';
    scrollDirty = true;
    const now = performance.now();
    widthSettleUntil = now + WIDTH_SETTLE_MS;
    lastWinH = Math.max(50, Math.round(window.innerHeight || 140));
    lastSizeAt = now;
    pywebview.api.set_overlay_size(targetW, lastWinH, s.align === 'right');
  }

  function scheduleFit(s, idx, prev, next) {
    const sig = [idx, prev, next, s.cur_size, s.other_size, s.line_gap, s.tri_size,
                 s.font_family, s.max_chars, s.karaoke ? 1 : 0,
                 s.karaoke_reveal ? 1 : 0, s.vertical ? 1 : 0,
                 s.lyric_mode || 'parallel', s.align || 'left',
                 s.letter_offset, s.letter_rows, s.triangle, s.scroll_anim].join('|');
    if (sig === fitSig) return;
    fitSig = sig;
    if (fitTimer) clearTimeout(fitTimer);
    // 用目标样式量高度，不必等字号过渡结束
    fitTimer = setTimeout(() => fitSize(s, idx, prev, next), 60);
    if (verifyTimer) clearTimeout(verifyTimer);
    if (verifyTimer2) clearTimeout(verifyTimer2);
    // 早期一次快速校验：冷启动时字体可能还没生效，测量会偏矮，
    // 不补这一下会有一段时间下面几行露不出来
    verifyTimer2 = setTimeout(() => verifySize(s, idx, prev, next), 260);
    // 过渡完成后再校验一次，防止字体/渲染差异把下面几行裁掉
    const delay = Math.max(150, (Number(s.scroll_speed) || 0) * 1000 + 120);
    verifyTimer = setTimeout(() => verifySize(s, idx, prev, next), delay);
  }

  // 字体真正就绪后重排一次，避免首次测量用到回退字体导致高度偏矮
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => {
      fitSig = '';
      if (stateCache) render(stateCache);
    });
  }

  // 酷狗 KRC 的 words 多数是逐字时间戳。先校验 word 文本能否拼回整行，
  // 能拼回才按字填色；LRC 或数据不完整时回退到整行进度。
  function normalizeWordList(ln) {
    const words = (ln && Array.isArray(ln.words)) ? ln.words : [];
    const ws = words.filter(w => w && typeof w.text === 'string')
      .map(w => ({ start_ms: w.start_ms, end_ms: w.end_ms, text: w.text }));
    if (!ws.length) return null;
    while (ws.length && !ws[0].text.trim()) ws.shift();
    while (ws.length && !ws[ws.length - 1].text.trim()) ws.pop();
    if (!ws.length) return null;
    ws[0].text = ws[0].text.replace(/^\s+/, '');
    ws[ws.length - 1].text = ws[ws.length - 1].text.replace(/\s+$/, '');
    if (ws.map(w => w.text).join('') !== ln.text) return null;
    return ws;
  }

  // 普通 LRC 只有整句时间戳、没有 words：逐字模糊却需要逐字 span 才能逐字对焦。
  // 这里按整句时长和字数均分出显示层逐字时间，只影响浮窗聚焦动画，不改 state.json 原始时间戳。
  function plainWordList(ln) {
    const text = String(ln && ln.text != null ? ln.text : '');
    const chars = Array.from(text);
    const start = Number(ln && ln.start_ms);
    if (!chars.length || !Number.isFinite(start)) return null;
    let end = Number(ln && ln.end_ms);
    if (!Number.isFinite(end) || end <= start) end = start + Math.max(1200, chars.length * 240);
    const span = end - start;
    let acc = 0;
    return chars.map((ch) => {
      const a = acc / chars.length;
      acc += 1;
      const b = acc / chars.length;
      return {
        text: ch,
        start_ms: Math.round(start + span * a),
        end_ms: Math.round(start + span * b),
      };
    });
  }

  /* ==========================================================
   * 单句字数：超过设定字数的歌词按「词 / 字」边界拆成多句，
   * 拆出来的部分当作后续的新句子参与滚动、已播/预备行与逐字扫光，
   * 而不是在当前句里折行成多行。
   * ========================================================== */
  function sliceByChars(text, maxChars) {
    const chunks = [];
    let pos = 0;
    while (pos < text.length) {
      let take = Math.min(maxChars, text.length - pos);
      if (pos + take < text.length) {
        // 尽量在空格处断开，避免把英文单词劈成两半
        const seg = text.slice(pos, pos + take);
        const sp = seg.lastIndexOf(' ');
        if (sp > 0) take = sp + 1;
      }
      const piece = text.slice(pos, pos + take);
      pos += take;
      if (piece.trim()) chunks.push({ text: piece });
    }
    return chunks;
  }

  function sliceByWords(ws, maxChars) {
    const chunks = [];
    let cur = { text: '', words: [] };
    const flush = () => {
      if (cur.text) chunks.push(cur);
      cur = { text: '', words: [] };
    };
    ws.forEach((w) => {
      const text = String(w.text || '');
      const wStart = Number(w.start_ms);
      const wEnd = Number(w.end_ms);
      const len = Math.max(1, text.length);
      let pos = 0;
      while (pos < text.length) {
        if (cur.text.length >= maxChars) { flush(); continue; }
        const piece = text.slice(pos, pos + maxChars - cur.text.length);
        // 一个词被拆到两句时，按字符占比插值时间
        const from = pos / len;
        const to = (pos + piece.length) / len;
        cur.words.push({
          text: piece,
          start_ms: Math.round(wStart + (wEnd - wStart) * from),
          end_ms: Math.round(wStart + (wEnd - wStart) * to),
        });
        cur.text += piece;
        pos += piece.length;
      }
    });
    flush();
    return chunks;
  }

  // 按字符占比把整句时长分给各段（无逐字时间戳或时间戳不可用时的兜底）
  function retimeChunks(chunks, start, end) {
    const total = chunks.reduce((n, c) => n + c.text.length, 0) || 1;
    const span = Math.max(1, end - start);
    let acc = 0;
    chunks.forEach((c) => {
      const a = acc / total;
      acc += c.text.length;
      const b = acc / total;
      c.start_ms = Math.round(start + span * a);
      c.end_ms = Math.round(start + span * b);
    });
  }

  function chunkTimesValid(chunks) {
    for (let i = 0; i < chunks.length; i++) {
      const c = chunks[i];
      if (!Number.isFinite(c.start_ms) || !Number.isFinite(c.end_ms)) return false;
      if (c.end_ms < c.start_ms) return false;
      if (i && c.start_ms < chunks[i - 1].start_ms) return false;
    }
    return true;
  }

  function expandLines(lines, maxChars) {
    if (!(maxChars > 0) || !lines || !lines.length) return lines || [];
    const out = [];
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i];
      const text = String(ln.text == null ? '' : ln.text);
      if (text.length <= maxChars) { out.push(ln); continue; }
      const start = Number(ln.start_ms) || 0;
      let end = Number(ln.end_ms);
      const nextStart = (i + 1 < lines.length) ? Number(lines[i + 1].start_ms) : NaN;
      if (!Number.isFinite(end) || end <= start) {
        end = (Number.isFinite(nextStart) && nextStart > start)
          ? nextStart : start + Math.max(1200, text.length * 240);
      }
      const ws = normalizeWordList(ln);
      const chunks = ws ? sliceByWords(ws, maxChars) : sliceByChars(text, maxChars);
      if (!chunks.length) { out.push(ln); continue; }
      if (ws) {
        chunks.forEach((c) => {
          c.start_ms = c.words[0].start_ms;
          c.end_ms = c.words[c.words.length - 1].end_ms;
        });
      }
      if (!chunkTimesValid(chunks)) retimeChunks(chunks, start, end);
      chunks.forEach((c, k) => {
        const item = { text: c.text, start_ms: c.start_ms, end_ms: c.end_ms };
        if (c.words && c.words.length) item.words = c.words;
        // 最后一段收口到原行结束，避免行尾出现空窗
        if (k === chunks.length - 1 && end > item.end_ms) item.end_ms = end;
        out.push(item);
      });
    }
    return out;
  }

  let ktvIdx = -1;
  let ktvSpans = [];
  let ktvStyleSig = '';
  let ktvColor = '#ff4d4d';
  let ktvBase = '#ffffff';
  let ktvFrame = 0;
  let ktvLastPos = -1;

  function clearKtvLine(lineEl) {
    if (!lineEl) return;
    lineEl.querySelectorAll('.text .w').forEach(w => {
      w.style.color = '';
      w.style.opacity = '';
      w.style.backgroundImage = 'none';
      w.style.webkitBackgroundClip = '';
      w.style.backgroundClip = '';
      w._ktvState = -1;
    });
  }

  // 双行：上一句唱完后保持「完全扫光」状态，切行淡出时不会退回未扫光色
  function finishKtvLine(lineEl, color) {
    if (!lineEl) return;
    lineEl.querySelectorAll('.text .w').forEach(w => {
      w.style.backgroundImage = 'none';
      w.style.webkitBackgroundClip = '';
      w.style.backgroundClip = '';
      w.style.opacity = '';
      w.style.color = color;
      w._ktvState = 1;
    });
  }

  // 逐字/逐词上色：仅当前字每帧更新渐变，其余字只在状态变化时写样式。
  function updateKaraoke(idx, s, pos) {
    const children = list.children;
    if (idx < 0 || idx >= children.length) return;
    const lineEl = children[idx];
    const textEl = lineEl.querySelector('.text');
    if (!textEl) return;
    const styleSig = (s.karaoke_color || '#ff4d4d') + '|' + (s.cur_color || '#ffffff');
    if (ktvIdx !== idx) {
      if (ktvIdx >= 0) {
        if (Number(s.letter_rows) === 2) finishKtvLine(children[ktvIdx], s.karaoke_color || '#ff4d4d');
        else clearKtvLine(children[ktvIdx]);
      }
      ktvIdx = idx;
      ktvSpans = [];
      ktvStyleSig = '';
    }
    if (!ktvSpans.length || ktvStyleSig !== styleSig) {
      ktvColor = s.karaoke_color || '#ff4d4d';
      ktvBase = getComputedStyle(textEl).color;
      ktvSpans = Array.from(textEl.querySelectorAll('.w'));
      ktvSpans.forEach(span => { span._ktvState = -1; });
      ktvStyleSig = styleSig;
    }
    ktvSpans.forEach(span => {
      const st = Number(span.dataset.start);
      const en = Number(span.dataset.end);
      if (!Number.isFinite(st) || !Number.isFinite(en)) return;
      if (pos >= en) {
        if (span._ktvState === 1) return;
        span.style.backgroundImage = 'none';
        span.style.webkitBackgroundClip = '';
        span.style.backgroundClip = '';
        span.style.opacity = '';
        span.style.color = ktvColor;
        span._ktvState = 1;
      } else if (pos <= st) {
        if (span._ktvState === 0) return;
        span.style.backgroundImage = 'none';
        span.style.webkitBackgroundClip = '';
        span.style.backgroundClip = '';
        span.style.color = '';
        span.style.opacity = '';
        span._ktvState = 0;
      } else {
        if (span._ktvState !== 2) {
          span.style.color = 'transparent';
          span.style.opacity = '';
          span.style.webkitBackgroundClip = 'text';
          span.style.backgroundClip = 'text';
          span._ktvState = 2;
        }
        const dur = en - st;
        const p = dur > 0 ? Math.min(1, Math.max(0, (pos - st) / dur)) : 1;
        const pct = (p * 100).toFixed(2) + '%';
        span.style.backgroundImage =
          'linear-gradient(' + (s.vertical ? '180deg' : '90deg') + ', ' + ktvColor + ' 0%, ' + ktvColor + ' ' + pct +
          ', ' + ktvBase + ' ' + pct + ', ' + ktvBase + ' 100%)';
      }
    });
    ktvLastPos = pos;
  }

  function tickKaraoke() {
    ktvFrame = 0;
    const s = stateCache;
    if (!s || !s.karaoke || !built || !s.lines || !s.lines.length) return;
    const pos = livePos(s);
    const styleSig = (s.karaoke_color || '#ff4d4d') + '|' + (s.cur_color || '#ffffff');
    if (pos !== ktvLastPos || ktvIdx !== lastIdx || styleSig !== ktvStyleSig) {
      updateKaraoke(lastIdx, s, pos);
    }
    ktvFrame = requestAnimationFrame(tickKaraoke);
  }

  function syncKaraokeLoop(s) {
    const active = !!(s && s.karaoke && s.lines && s.lines.length);
    if (!active) {
      if (ktvFrame) cancelAnimationFrame(ktvFrame);
      ktvFrame = 0;
      if (ktvIdx >= 0) Array.from(list.children).forEach(clearKtvLine);
      ktvIdx = -1;
      ktvSpans = [];
      ktvLastPos = -1;
      return;
    }
    if (!ktvFrame) ktvFrame = requestAnimationFrame(tickKaraoke);
  }

  let revealIdx = -1;
  let revealSpans = [];
  let revealFrame = 0;
  let revealMasked = false;
  // 未唱到的字统一放大到该倍数；唱到时缩回 1 倍，「从大缩小」才看得出来
  // （若按距离分级，即将唱的字只大一点点，唱到时几乎看不出缩小）
  const REVEAL_SCALE = 1.6;

  function clearRevealLine(lineEl) {
    if (!lineEl) return;
    lineEl.querySelectorAll('.text .w').forEach(w => {
      w.style.opacity = '';
      w.style.filter = '';
      w.style.transform = '';
      w._rvState = -1;
    });
  }

  // 未轮到的那一句先整体压成最高模糊/全透明，避免轮到时闪现完整文字
  function maskRevealLine(lineEl) {
    if (!lineEl) return;
    revealMasked = true;
    const em = Number((stateCache && stateCache.cur_size)) || 64;
    lineEl.querySelectorAll('.text .w').forEach(w => {
      w.style.opacity = '0';
      w.style.filter = 'blur(' + Math.round(0.26 * em) + 'px)';
      w.style.transform = 'scale(' + REVEAL_SCALE + ')';
      w._rvState = 4;
    });
  }

  // 模糊加载：未唱到的字先放大、模糊、半透明，到该字时间点再恢复清晰；数据与扫光相同
  function updateReveal(idx, s, pos) {
    const children = list.children;
    if (idx < 0 || idx >= children.length) return;
    const textEl = children[idx].querySelector('.text');
    if (!textEl) return;
    let switched = false;
    if (revealIdx !== idx) {
      if (revealIdx >= 0) clearRevealLine(children[revealIdx]);
      revealIdx = idx;
      revealSpans = Array.from(textEl.querySelectorAll('.w'));
      revealSpans.forEach(sp => { sp._rvState = -1; });
      // 切到新的一句时，初始模糊态必须瞬时落地：此时 .current 上的过渡刚生效，
      // 若照常设置样式，整句会先清晰显示一帧再慢慢糊掉（闪一下完整句子）。
      revealSpans.forEach(sp => { sp.style.transition = 'none'; });
      switched = true;
    }
    const em = Number(s.cur_size) || 64;
    // 已唱字数，用来计算每个字距离当前演唱位置有几个字
    let sung = 0;
    revealSpans.forEach(sp => {
      const st = Number(sp.dataset.start);
      if (Number.isFinite(st) && pos >= st) sung += Math.max(1, (sp.textContent || '').length);
    });
    let acc = 0;
    revealSpans.forEach(sp => {
      const len = Math.max(1, (sp.textContent || '').length);
      const startChar = acc;
      acc += len;
      const off = startChar - sung;         // 0 = 即将唱的第一个字
      const lv = off < 0 ? 0 : Math.min(4, off + 1);
      const prevLv = sp._rvState;
      if (prevLv === lv) return;
      sp._rvState = lv;
      if (lv === 0) {
        sp.style.opacity = '';
        sp.style.filter = '';
        sp.style.transform = '';
      } else {
        // 未唱到的字：统一放大到 REVEAL_SCALE，并按距离逐级变透明变糊；
        // 唱到后由 CSS 过渡缩回 1 倍并变清晰（对焦感，不作回弹）。
        // 预览确认值：放大 1.6x、未唱不透明 45%、聚焦时长 400ms（见 overlay.css）。
        const cfg = lv === 1 ? [0.28, 0.09]
          : lv === 2 ? [0.17, 0.15]
          : lv === 3 ? [0.08, 0.22]
          : [0, 0.26];
        sp.style.opacity = String(cfg[0]);
        sp.style.filter = 'blur(' + Math.round(cfg[1] * em) + 'px)';
        sp.style.transform = 'scale(' + REVEAL_SCALE + ')';
      }
    });
    if (switched) {
      // 强制回流，让「无过渡」的初始模糊态先提交，再恢复过渡；
      // 之后某个字唱到时的清晰化才会走 400ms 对焦动画。
      void textEl.offsetWidth;
      revealSpans.forEach(sp => { sp.style.transition = ''; });
    }
  }

  function tickReveal() {
    revealFrame = 0;
    const s = stateCache;
    if (!s || !s.karaoke_reveal || s.karaoke || !built || !s.lines || !s.lines.length) return;
    updateReveal(lastIdx, s, livePos(s));
    revealFrame = requestAnimationFrame(tickReveal);
  }

  function syncRevealLoop(s) {
    const active = !!(s && s.karaoke_reveal && !s.karaoke && s.lines && s.lines.length);
    if (!active) {
      if (revealFrame) cancelAnimationFrame(revealFrame);
      revealFrame = 0;
      if (revealIdx >= 0) clearRevealLine(list.children[revealIdx]);
      if (revealMasked) {
        Array.from(list.children).forEach(clearRevealLine);
        revealMasked = false;
      }
      revealIdx = -1;
      revealSpans = [];
      return;
    }
    if (!revealFrame) revealFrame = requestAnimationFrame(tickReveal);
  }

  // 播放中的位置只进不退：酷狗进度条本身是约 1 秒粒度的阶梯刷新，快照又按 ts
  // 外推，两次快照的「位置增量」常小于「时间增量」，直接采用会让歌词/逐字回跳百来毫秒。
  // 小幅回退一律吞掉；拖动进度与切歌都是大幅跳变，仍照常跟随。
  let liveLast = 0;
  let liveKey = '';
  function livePos(s) {
    const key = (s.title || '') + '|' + (s.artist || '');
    if (key !== liveKey) { liveKey = key; liveLast = 0; }
    let p = s.position_ms || 0;
    if (s.playing && s.ts) {
      const lag = Date.now() / 1000 - s.ts;
      if (lag > 0 && lag < 2) p += lag * 1000;
    }
    // 钳制不含 offset 的原始位置，用户调歌词偏移时不受影响
    if (s.playing && p < liveLast && liveLast - p < 600) p = liveLast;
    if (p > liveLast) liveLast = p;
    return Math.max(0, p + (s.offset_ms || 0));
  }

  let stateCache = null;
  let lastSig = '';
  function linesSig(lines) {
    return lines.length + '|' + (lines[0] ? lines[0].text : '') + '|' +
           (lines.length ? lines[lines.length - 1].text : '');
  }
  function showHint(s, html) {
    list.innerHTML = '';
    const div = document.createElement('div');
    div.className = 'line current';
    div.style.cssText = 'text-align:center;position:relative;top:50%;transform:translateY(-50%);';
    div.innerHTML = html;
    list.appendChild(div);
    list.style.transform = 'translateY(0)';
    // 已显示过歌词的信笺保留画幅，整首无歌词时也只替换提示文字。
    if (s.lyric_mode === 'letter' && lastReqW > 0) return;
    if (lastWinH !== 140) {
      lastWinH = 140;
      pywebview.api.set_overlay_size(0, 140);
    }
  }

  // 影响行高的配置：任一变化都要重新排字号并重新定位滚动目标
  // 影响行高的配置：任一变化都要重新排字号并重新定位滚动目标
  function layoutSig(s) {
    return [s.cur_size, s.other_size, s.line_gap, s.max_chars,
            s.font_family, s.tri_size, s.triangle ? 1 : 0,
            s.vertical ? 1 : 0,
            s.lyric_mode || 'parallel', s.align || 'left',
            s.letter_offset, s.letter_rows, s.scroll_anim, s.karaoke_reveal].join('|');
  }

  let expandKey = '';
  let expandOut = null;
  function expandedLines(s, maxChars) {
    const raw = s.lines || [];
    const key = maxChars + '|' + linesSig(raw);
    if (key === expandKey) return expandOut;
    expandKey = key;
    expandOut = expandLines(raw, maxChars);
    return expandOut;
  }

  function render(s) {
    stateCache = s;
    applyVars(s);
    // 单句字数：先按字数把长句拆成多句，后面所有逻辑都按拆分后的句子走
    const maxChars = Math.max(6, Math.min(50, Number(s.max_chars) || 10));
    // 字号很大时单句会顶到浮窗宽度上限被裁掉，按可用宽度再收一层；
    // 竖版一列排到底，改为按窗口高度上限（1200）收，否则最后一列会超出窗口被裁掉
    const em = Math.max(Number(s.cur_size) || 64, Number(s.other_size) || 30);
    const pair = Number(s.letter_rows) === 2;
    const fan = s.lyric_mode === 'fan' && s.align !== 'center';
    let room = s.vertical ? 1200 - PAD_TOP - PAD_BOTTOM - SIZE_SLACK : MAX_WIN_W - 80;
    if (s.vertical) {
      if (pair) room -= Number(s.letter_offset) || 0;
      if (fan) {
        const {prev, next} = visibleRows(s, 0);
        const phi = Math.PI / 9 * fanReach(s, prev, next);
        room -= Math.min(180, fanRadius(s) * (1 - Math.cos(phi))) + (1.25 * em + 1.35 * s.tri_size) / 2;
      }
      room -= em * .25;
    } else {
      room -= (fan ? 180 : 0) + (s.triangle ? 1.35 * s.tri_size : 0);
      if (pair && s.align !== 'center') room -= 2 * (Number(s.letter_offset) || 0);
    }
    const fitChars = Math.max(1, Math.floor(room / em));
    s.lines = expandedLines(s, Math.min(maxChars, fitChars));
    syncKaraokeLoop(s);
    syncRevealLoop(s);
    const sig = linesSig(s.lines || []);
    if (sig !== lastSig) {
      lastSig = sig; built = false; lastIdx = -999; lastPrev = -1; lastNext = -1;
      lastRowSig = ''; lastLayoutSig = '';
      scrollTargetY = null; scrollVerifyAt = 0;
      clearTimeout(fitTimer);
      clearTimeout(verifyTimer);
      clearTimeout(verifyTimer2);
      fitSig = '';
      stage.classList.add('no-anim');
      list.style.transform = 'translateY(0)';
      requestAnimationFrame(() => stage.classList.remove('no-anim'));
    }
    // 信笺分段、竖向排版和折行字数决定 DOM 结构，切换后需要重建行元素
    const modeKey = [s.lyric_mode || 'parallel', s.vertical ? 1 : 0,
                     s.max_chars, s.letter_rows,
                     (s.karaoke_reveal && !s.karaoke) ? 1 : 0].join('|');
    if (modeKey !== lastModeKey) {
      lastModeKey = modeKey;
      built = false;
      scrollTargetY = null;
    }
    if (!s.lines || s.lines.length === 0) {
      let msg = '';
      if (!s.connected) msg = '未检测到' + (PLAYER_NAMES[s.player] || '播放器') +
        '，请打开播放器并播放歌曲';
      else if (s.lyric_status === 'searching') msg = '正在搜索歌词...';
      else if (s.lyric_status === 'none') msg = (s.lyric_error || '暂无歌词');
      else msg = '等待播放...';
      showHint(s, msg);
      placeTriangle(-1);
      return;
    }
    const pos = livePos(s);
    const idx = findIdx(s.lines, pos);
    const rows = visibleRows(s, idx);
    const prev = rows.prev;
    const next = rows.next;
    if (!built) {
      const hadRows = list.children.length > 0;
      build(s.lines, !!s.karaoke_reveal && !s.karaoke);
      // 重建行元素和申请新宽度放在同一渲染帧，避免新文字先落在旧宽度的窗口里被裁（见 requestWidth）
      if (hadRows) requestWidth(s);
    }
    const rowSig = idx + '|' + prev + '|' + next;
    const lsig = layoutSig(s);
    if (rowSig !== lastRowSig || lsig !== lastLayoutSig) {
      // 拖动进度/切歌造成的大跨度跳转直接归位，避免缓慢滑过几十行
      const jump = Math.abs(idx - lastIdx) > 1 || lsig !== lastLayoutSig;
      lastIdx = idx;
      lastPrev = prev;
      lastNext = next;
      lastRowSig = rowSig;
      lastLayoutSig = lsig;
      updateClasses(idx, prev, next, s);
      applyScroll(idx, prev, jump);
    }
    if (scrollVerifyAt && performance.now() >= scrollVerifyAt) {
      scrollVerifyAt = 0;
      verifyScroll(idx, prev);
    }
    if (scrollDirty) {
      scrollDirty = false;
      applyScroll(idx, prev, true);
    }
    placeTriangle(idx);
    scheduleFit(s, idx, prev, next);
  }

  // 轮询避免重入：上一次 get_state 未返回时跳过本轮，
  // 否则响应乱序会让歌词位置偶尔回跳、下面几行闪现又消失。
  let loopBusy = false;
  async function loop() {
    if (loopBusy) return;
    loopBusy = true;
    try {
      const raw = await pywebview.api.get_state();
      render(JSON.parse(raw));
    } catch (e) {
    } finally {
      loopBusy = false;
    }
  }
  setInterval(loop, 100);
  loop();

  // 移动模式下整窗可拖：走 Python 侧跟随鼠标，避免 pywebview JS 拖拽的坐标问题
  document.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    try {
      pywebview.api.begin_drag();
    } catch (err) {
    }
  });

  let lastResizeFix = 0;
  let lastWinW = window.innerWidth;
  window.addEventListener('resize', () => {
    placeTriangle(lastIdx);
    if (window.innerWidth !== lastWinW) {
      lastWinW = window.innerWidth;
      scrollDirty = !stateCache || !stateCache.vertical;
    }
    // 窗口被外部改了尺寸（切换鼠标模式 / 跨屏 DPI 变化）后，视口高度会和
    // 上次算出的不一致，主动重排一次，否则下面几行会一直露不出来。
    const now = performance.now();
    if (now - lastResizeFix < 400) return;
    lastResizeFix = now;
    if (!stateCache || lastIdx < 0) return;
    if (Math.abs(window.innerHeight - lastWinH) <= 3) return;
    lastSizeAt = 0;          // 强制走一次尺寸纠正
    fitSig = '';
    fitSize(stateCache, lastIdx, Math.max(0, lastPrev), Math.max(0, lastNext));
  });
