const $ = (id) => document.getElementById(id);

const TITLES = {
  play: '播放与同步',
  style: '歌词样式',
  layout: '布局与输出',
  bg: '背景与鼠标',
};

// 浏览器直接打开时用内置状态预览；pywebview 内则走真实 API
function apiAvailable() {
  return !!(window.pywebview && window.pywebview.api &&
            typeof window.pywebview.api.get_state === 'function');
}
const MOCK_STATE = {
  version: '', player: 'kugou',
  font_family: 'Microsoft YaHei',
  cur_color: '#ffffff', cur_size: 64,
  other_color: '#9a9a9a', other_size: 30,
  align: 'left', triangle: true, tri_size: 26, line_gap: 14,
  lyric_mode: 'parallel', letter_rows: 1, letter_offset: 200,
  prev_rows: 1, next_rows: 2, scroll_speed: 0.45, offset_ms: 0,
  bg_color: '#00ff00', bg_mode: 'green', max_chars: 22,
  click_through: false, karaoke: false, karaoke_color: '#ff4d4d',
  karaoke_reveal: false, vertical: false, scroll_anim: true,
  connected: true, playing: true, title: '真的爱你', artist: 'BEYOND',
  position_ms: 5200, duration_ms: 225000, ts: 0,
  lyric_status: 'ok', lyric_error: '', overlay_open: false,
  lines: [
    { start_ms: 0, end_ms: 4000, text: '带出温暖永远在背后' },
    { start_ms: 4000, end_ms: 8000, text: '无法可修饰的一对手' },
    { start_ms: 8000, end_ms: 12000, text: '纵使啰嗦始终关注' },
    { start_ms: 12000, end_ms: 16000, text: '不懂珍惜太内疚' },
  ],
};

function call(name, ...args) {
  const api = window.pywebview && window.pywebview.api;
  if (api && typeof api[name] === 'function') return api[name](...args);
  if (name === 'get_state') return Promise.resolve(JSON.stringify(MOCK_STATE));
  if (name === 'get_fonts') {
    return Promise.resolve(JSON.stringify([
      'Microsoft YaHei', 'SimHei', 'KaiTi', 'FangSong', 'DengXian',
      'SimSun', 'YouYuan', 'STXihei', 'Arial', 'Impact',
    ]));
  }
  return Promise.resolve('ok');
}

let S = Object.assign({}, MOCK_STATE);
let maxCharsTimer = null;
let maxCharsLocalUntil = 0;

function fmt(ms) {
  const t = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0');
}

function livePos(s) {
  // 后端已按本地时钟推进位置且保证不回跳，这里不再二次加时，避免暂停时小幅回退
  const p = Number(s.position_ms) || 0;
  return Math.max(0, p + (Number(s.offset_ms) || 0));
}

function rangeFill(el) {
  const min = Number(el.min) || 0;
  const max = Number(el.max) || 100;
  const val = Number(el.value);
  const p = max === min ? 0 : ((val - min) / (max - min)) * 100;
  el.style.setProperty('--p', p + '%');
}

/* ---------- 自定义下拉 ---------- */
// 选项被点选后到后端配置落盘之间有短暂窗口，期间以本地值为准，避免 300ms 轮询把标签拉回旧值
const pickerLocal = {};

function pickerSet(id, value) {
  const p = $(id);
  if (!p || p.dataset.current === value) return;
  const opts = Array.from(p.querySelectorAll('.picker-opt'));
  const hit = opts.find(o => !o.disabled && o.dataset.value === value);
  if (!hit) return;
  p.dataset.current = value;
  opts.forEach(o => o.setAttribute('aria-selected', String(o === hit)));
  const label = p.querySelector('.picker-label');
  label.textContent = hit.textContent.trim();
  label.style.fontFamily = hit.dataset.font ? '"' + hit.dataset.font + '"' : '';
}

function syncPicker(id, value) {
  const local = pickerLocal[id];
  if (local && Date.now() < local.until) value = local.value;
  if (value) pickerSet(id, value);
}

function closePickers() {
  document.querySelectorAll('.picker.open').forEach(p => {
    p.classList.remove('open');
    const btn = p.querySelector('.picker-btn');
    if (btn) btn.setAttribute('aria-expanded', 'false');
  });
}

function initPicker(id, onSelect) {
  const p = $(id);
  const btn = p.querySelector('.picker-btn');
  const menu = p.querySelector('.picker-menu');
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = !p.classList.contains('open');
    closePickers();
    if (!open) return;
    p.classList.add('open');
    btn.setAttribute('aria-expanded', 'true');
  });
  menu.addEventListener('click', (e) => {
    const opt = e.target.closest('.picker-opt');
    if (!opt || opt.disabled) return;
    e.stopPropagation();
    pickerSet(id, opt.dataset.value);
    pickerLocal[id] = { value: opt.dataset.value, until: Date.now() + 1500 };
    closePickers();
    if (onSelect) onSelect(opt.dataset.value, opt);
  });
}

document.addEventListener('click', closePickers);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closePickers();
});

/* ---------- 字体列表 ---------- */
let fontList = [];
let fontsLoaded = false;

function appendFontOption(family) {
  const menu = $('fontPicker').querySelector('.picker-menu');
  const o = document.createElement('button');
  o.type = 'button';
  o.className = 'picker-opt font-opt';
  o.setAttribute('role', 'option');
  o.dataset.value = family;
  o.dataset.font = family;
  // 预渲染：选项在页面加载时就以自身字体渲染，打开面板时不会出现字形跳变
  o.style.fontFamily = '"' + family + '"';
  o.textContent = family;
  menu.appendChild(o);
}

function fillFonts(cur) {
  const menu = $('fontPicker').querySelector('.picker-menu');
  menu.innerHTML = '';
  const list = fontList.slice();
  if (cur && !list.includes(cur)) list.unshift(cur);
  list.forEach(appendFontOption);
  delete $('fontPicker').dataset.current;
}

async function loadFonts(cur) {
  try {
    const list = JSON.parse(await call('get_fonts'));
    if (Array.isArray(list) && list.length) fontList = list;
  } catch (e) {}
  fontsLoaded = true;
  fillFonts(cur);
}

/* ---------- 布局：一个下拉同时决定模式、对齐、行数 ---------- */
const LAYOUT_MAP = {
  'parallel-left-1': ['parallel', 'left', 1],
  'parallel-center-1': ['parallel', 'center', 1],
  'parallel-right-1': ['parallel', 'right', 1],
  'fan-left-1': ['fan', 'left', 1],
  'fan-right-1': ['fan', 'right', 1],
  'letter-left-2': ['letter', 'left', 2],
};

// 该布局下不适用的设置项（行上的 data-freeze 值）
const LAYOUT_FREEZE = {
  'parallel-left-1': ['offset'],
  'parallel-center-1': ['offset'],
  'parallel-right-1': ['offset'],
  'fan-left-1': ['offset'],
  'fan-right-1': ['offset'],
  'letter-left-2': ['rows'],
};

function layoutKey(s) {
  const rows = Number(s.letter_rows) === 1 ? 1 : 2;
  const mode = s.lyric_mode || 'parallel';
  const align = s.align || 'left';
  const key = mode + '-' + align + '-' + rows;
  if (LAYOUT_MAP[key]) return key;
  // 兼容旧配置：映射到菜单里最接近的一项（双行只有左对齐）
  if (mode === 'letter' || rows === 2) return 'letter-left-2';
  if (mode === 'fan') return align === 'center' ? 'parallel-center-1' : 'fan-' + align + '-1';
  return 'parallel-' + (align === 'center' ? 'center' : (align === 'right' ? 'right' : 'left')) + '-1';
}

function applyFreeze(page, keys) {
  document.querySelectorAll('.page[data-page="' + page + '"] .row[data-freeze]').forEach(row => {
    const locked = keys.includes(row.dataset.freeze);
    row.classList.toggle('is-locked', locked);
    row.querySelectorAll('input, button').forEach(el => {
      if (locked) {
        if (!el.disabled) { el.disabled = true; el.dataset.lockDisabled = '1'; }
      } else if (el.dataset.lockDisabled) {
        el.disabled = false;
        delete el.dataset.lockDisabled;
      }
    });
  });
}

function applyLayoutFreeze(key) {
  applyFreeze('layout', LAYOUT_FREEZE[key] || []);
}

/* ---------- 同步界面 ---------- */
function syncRange(id, value, labelId, format) {
  const el = $(id);
  const active = document.activeElement === el;
  const v = active ? Number(el.value) : Number(value);
  if (!active) el.value = v;
  rangeFill(el);
  if (labelId) $(labelId).textContent = format ? format(v) : v;
}

function syncColor(id, value) {
  // 正在取色时以本地取色器为准，避免 300ms 轮询把颜色拉回旧值
  if (cpTarget === id) return;
  setColorValue(id, String(value || '#000000').toLowerCase());
}

/* ---------- 取色器（替代系统颜色弹窗） ---------- */
const CP_PRESETS = [
  '#ffffff', '#c8c8c8', '#8a8a8a', '#ffd60a', '#ff9f0a', '#ff453a',
  '#ff2d55', '#bf5af2', '#0a84ff', '#32d74b', '#64d2ff', '#101216',
];
let cpTarget = null;   // 当前取色的颜色控件 id
let cpApply = null;    // 颜色变更回调
let cpLastApply = 0;
let cpTimer = null;
let cpHsv = { h: 0, s: 0, v: 100 };
let cpFmt = 'hex';   // 输入框显示格式：hex / rgb / hsl

function colorOf(id) {
  return String($(id).dataset.color || '#000000').toLowerCase();
}

function setColorValue(id, hex) {
  const el = $(id);
  el.dataset.color = hex;
  el.style.setProperty('--c', hex);
}

function hexToRgb(hex) {
  let h = String(hex).replace('#', '');
  if (h.length === 3) h = h.split('').map(c => c + c).join('');
  const n = parseInt(h, 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

function rgbToHex(r, g, b) {
  const to = v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return '#' + to(r) + to(g) + to(b);
}

function rgbToHsv({ r, g, b }) {
  const rn = r / 255, gn = g / 255, bn = b / 255;
  const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn), d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: max > 0 ? (d / max) * 100 : 0, v: max * 100 };
}

function hsvToHex({ h, s, v }) {
  const sn = s / 100, vn = v / 100;
  const c = vn * sn;
  const x = c * (1 - Math.abs((h / 60) % 2 - 1));
  const m = vn - c;
  const seg = h / 60;
  let r = 0, g = 0, b = 0;
  if (seg < 1) { r = c; g = x; }
  else if (seg < 2) { r = x; g = c; }
  else if (seg < 3) { g = c; b = x; }
  else if (seg < 4) { g = x; b = c; }
  else if (seg < 5) { r = x; b = c; }
  else { r = c; b = x; }
  return rgbToHex((r + m) * 255, (g + m) * 255, (b + m) * 255);
}

function rgbToHsl({ r, g, b }) {
  const rn = r / 255, gn = g / 255, bn = b / 255;
  const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn), d = max - min;
  const l = (max + min) / 2;
  let h = 0, s = 0;
  if (d > 0) {
    s = d / (1 - Math.abs(2 * l - 1));
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: s * 100, l: l * 100 };
}

function hslToRgb(h, s, l) {
  const sn = s / 100, ln = l / 100;
  const c = (1 - Math.abs(2 * ln - 1)) * sn;
  const x = c * (1 - Math.abs((h / 60) % 2 - 1));
  const m = ln - c / 2;
  const seg = h / 60;
  let r = 0, g = 0, b = 0;
  if (seg < 1) { r = c; g = x; }
  else if (seg < 2) { r = x; g = c; }
  else if (seg < 3) { g = c; b = x; }
  else if (seg < 4) { g = x; b = c; }
  else if (seg < 5) { r = x; b = c; }
  else { r = c; b = x; }
  return rgbToHex((r + m) * 255, (g + m) * 255, (b + m) * 255);
}

function cpPaint() {
  $('cpSv').style.backgroundColor = `hsl(${cpHsv.h} 100% 50%)`;
  $('cpDot').style.left = cpHsv.s + '%';
  $('cpDot').style.top = (100 - cpHsv.v) + '%';
  $('cpHueDot').style.left = (cpHsv.h / 360 * 100) + '%';
}

// 输入框按当前格式（HEX / RGB / HSL）显示色值
function cpSyncValue() {
  const hex = hsvToHex(cpHsv);
  const { r, g, b } = hexToRgb(hex);
  if (cpFmt === 'rgb') {
    $('cpHex').value = `${r}, ${g}, ${b}`;
    return;
  }
  if (cpFmt === 'hsl') {
    const o = rgbToHsl({ r, g, b });
    $('cpHex').value = `hsl(${Math.round(o.h)} ${Math.round(o.s)}% ${Math.round(o.l)}%)`;
    return;
  }
  $('cpHex').value = hex;
}

// 解析输入框内容，返回 {h,s,v}；非法返回 null
function cpParseValue(text) {
  const v = String(text).trim();
  if (cpFmt === 'rgb') {
    const m = v.match(/^(\d{1,3})\D+(\d{1,3})\D+(\d{1,3})$/);
    if (!m) return null;
    const [r, g, b] = [+m[1], +m[2], +m[3]];
    if ([r, g, b].some(c => c > 255)) return null;
    return rgbToHsv({ r, g, b });
  }
  if (cpFmt === 'hsl') {
    const m = v.match(/^hsl?\(?\s*(\d{1,3})(?:\D+(\d{1,3}))?(?:\D+(\d{1,3}))?/i);
    if (!m) return null;
    const h = Math.min(360, +m[1]);
    const s = Math.min(100, +(m[2] || 100));
    const l = Math.min(100, +(m[3] || 50));
    return rgbToHsv(hexToRgb(hslToRgb(h, s, l)));
  }
  if (!/^#?[0-9a-f]{6}$/i.test(v)) return null;
  return rgbToHsv(hexToRgb(v.charAt(0) === '#' ? v : '#' + v));
}

// 拖动时即时改本地色块，回调最多每 80ms 触发一次
function cpCommit() {
  if (!cpTarget) return;
  const hex = hsvToHex(cpHsv);
  setColorValue(cpTarget, hex);
  const run = () => {
    if (cpApply) cpApply(hex);
  };
  if (Date.now() - cpLastApply >= 80) {
    cpLastApply = Date.now();
    run();
  } else {
    clearTimeout(cpTimer);
    cpTimer = setTimeout(() => {
      cpLastApply = Date.now();
      run();
    }, 90);
  }
}

function cpPlace(anchor) {
  const pop = $('cpPop');
  const a = anchor.getBoundingClientRect();
  const w = pop.offsetWidth;
  const h = pop.offsetHeight;
  let top = a.bottom + 8;
  if (top + h > window.innerHeight - 8) top = a.top - h - 8;
  const left = Math.max(8, Math.min(a.left, window.innerWidth - w - 8));
  pop.style.left = left + 'px';
  pop.style.top = Math.max(8, top) + 'px';
}

function cpOutside(e) {
  if ($('cpPop').contains(e.target)) return;
  if (cpTarget && $(cpTarget) === e.target) return;
  closeColorPicker();
}

function closeColorPicker() {
  if (!cpTarget) return;
  $(cpTarget).setAttribute('aria-expanded', 'false');
  cpTarget = null;
  cpApply = null;
  $('cpPop').hidden = true;
  document.removeEventListener('pointerdown', cpOutside, true);
  document.removeEventListener('keydown', cpEsc, true);
}

function cpEsc(e) {
  if (e.key !== 'Escape') return;
  closeColorPicker();
}

function openColorPicker(id, apply) {
  closePickers();
  cpTarget = id;
  cpApply = apply;
  cpHsv = rgbToHsv(hexToRgb(colorOf(id)));
  const pop = $('cpPop');
  pop.hidden = false;
  $(id).setAttribute('aria-expanded', 'true');
  cpPaint();
  cpSyncValue();
  cpPlace($(id));
  document.addEventListener('pointerdown', cpOutside, true);
  document.addEventListener('keydown', cpEsc, true);
}

function cpInit() {
  const box = $('cpPresets');
  CP_PRESETS.forEach((hex) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.style.background = hex;
    b.setAttribute('aria-label', hex);
    b.addEventListener('click', () => {
      cpHsv = rgbToHsv(hexToRgb(hex));
      cpPaint();
      cpSyncValue();
      cpCommit();
    });
    box.appendChild(b);
  });

  // 右侧按钮点击循环切换 HEX → RGB → HSL
  const fmt = $('cpFmt');
  fmt.textContent = cpFmt.toUpperCase();
  fmt.addEventListener('click', () => {
    cpFmt = cpFmt === 'hex' ? 'rgb' : cpFmt === 'rgb' ? 'hsl' : 'hex';
    fmt.textContent = cpFmt.toUpperCase();
    cpSyncValue();
    $('cpHex').focus();
  });

  // 屏幕吸管：优先走 Python 侧全局取色（WebView2 不支持 EyeDropper），
  // 浏览器预览时退回 EyeDropper
  const drop = $('cpDrop');
  const apiPick = () => apiAvailable() &&
    typeof window.pywebview.api.pick_screen_color === 'function';
  drop.addEventListener('click', async () => {
    if (drop.getAttribute('aria-busy') === 'true') return;
    drop.setAttribute('aria-busy', 'true');
    try {
      let hex = '';
      if (apiPick()) {
        hex = await call('pick_screen_color');
      } else if (window.EyeDropper) {
        hex = (await new window.EyeDropper().open()).sRGBHex;
      }
      if (hex && /^#[0-9a-f]{6}$/i.test(hex)) {
        cpHsv = rgbToHsv(hexToRgb(hex));
        cpPaint();
        cpSyncValue();
        cpCommit();
      }
    } catch (err) {
      // 用户取消取色
    } finally {
      drop.removeAttribute('aria-busy');
    }
  });

  const sv = $('cpSv');
  const svMove = (e) => {
    const r = sv.getBoundingClientRect();
    cpHsv.s = Math.max(0, Math.min(100, (e.clientX - r.left) / r.width * 100));
    cpHsv.v = Math.max(0, Math.min(100, (1 - (e.clientY - r.top) / r.height) * 100));
    cpPaint();
    cpSyncValue();
    cpCommit();
  };
  sv.addEventListener('pointerdown', (e) => {
    sv.setPointerCapture(e.pointerId);
    svMove(e);
  });
  sv.addEventListener('pointermove', (e) => {
    if (e.buttons === 1) svMove(e);
  });

  const hue = $('cpHue');
  const hueMove = (e) => {
    const r = hue.getBoundingClientRect();
    cpHsv.h = Math.max(0, Math.min(359.9, (e.clientX - r.left) / r.width * 360));
    cpPaint();
    cpSyncValue();
    cpCommit();
  };
  hue.addEventListener('pointerdown', (e) => {
    hue.setPointerCapture(e.pointerId);
    hueMove(e);
  });
  hue.addEventListener('pointermove', (e) => {
    if (e.buttons === 1) hueMove(e);
  });

  const hex = $('cpHex');
  hex.addEventListener('input', () => {
    const parsed = cpParseValue(hex.value);
    if (!parsed) return;
    cpHsv = parsed;
    cpPaint();
    cpCommit();
  });
  hex.addEventListener('blur', () => {
    if (cpTarget) cpSyncValue();
  });
}

function setPressed(containerId, attr, value) {
  document.querySelectorAll('#' + containerId + ' button').forEach(b => {
    b.setAttribute('aria-pressed', String(b.dataset[attr] === String(value)));
  });
}

function setSwitch(id, on) {
  $(id).setAttribute('aria-checked', String(!!on));
}

function setStatus(id, tone, text) {
  const el = $(id);
  el.querySelector('i').className = tone;
  el.querySelector('span').textContent = text;
}

function syncOverlayBtn(open) {
  $('overlayLabel').textContent = open ? '关闭歌词窗口' : '开启歌词窗口';
  $('overlayBtn').classList.toggle('is-open', !!open);
}

function syncOffset(v) {
  v = Math.max(-3000, Math.min(3000, Math.round(Number(v) || 0)));
  const r = $('offsetRange'), n = $('offsetNum');
  if (document.activeElement !== r) r.value = v;
  if (document.activeElement !== n) n.value = v;
  rangeFill(r);
}

function syncUI(s) {
  // 正在拖动的控件以本地值为准，避免 300ms 轮询用旧值把它拉回去造成闪烁
  const ae = document.activeElement;
  const val = id => Number($(id).value);
  if (ae === $('maxChars') || Date.now() < maxCharsLocalUntil) {
    s.max_chars = Math.max(6, Math.min(50, val('maxChars')));
  }
  if (ae === $('curSize')) s.cur_size = val('curSize');
  if (ae === $('otherSize')) s.other_size = val('otherSize');
  if (ae === $('triSize')) s.tri_size = val('triSize');
  if (ae === $('lineGap')) s.line_gap = val('lineGap');
  if (ae === $('scrollSpeed')) s.scroll_speed = val('scrollSpeed') / 100;
  if (ae === $('offsetRange') || ae === $('offsetNum')) {
    s.offset_ms = Math.max(-3000, Math.min(3000, Number($('offsetRange').value) || 0));
  }
  if (cpTarget === 'curColor') s.cur_color = colorOf('curColor');
  if (cpTarget === 'otherColor') s.other_color = colorOf('otherColor');
  if (cpTarget === 'ktvColor') s.karaoke_color = colorOf('ktvColor');
  if (cpTarget === 'bgColor') s.bg_color = colorOf('bgColor');
  if (ae === $('letterOffset')) s.letter_offset = val('letterOffset');
  S = Object.assign({}, S, s);

  $('verText').textContent = (s.version ? 'v' + s.version + ' ' : '') + '正式版';

  const pos = livePos(S);
  const dur = Number(s.duration_ms) || 0;
  $('playCounter').textContent = fmt(pos) + ' / ' + (dur > 0 ? fmt(dur) : '--:--');
  $('playTitle').textContent = s.title || '未在播放';
  $('playArtist').textContent = s.artist || '';

  const pct = dur > 0 ? Math.max(0, Math.min(100, pos / dur * 100)) : 0;
  $('progressFill').style.width = pct + '%';
  $('progressNote').style.left = pct + '%';

  const pName = PLAYER_NAMES[s.player] || PLAYER_NAMES.kugou;
  setStatus('connStatus', s.connected ? 'ok' : 'bad', s.connected ? '已连接' : '未连接');
  const lyricMap = { ok: '歌词就绪', searching: '搜索中', none: '无歌词', idle: '等待播放' };
  const lyricOk = s.lyric_status === 'ok';
  setStatus('lyricStatus',
    lyricOk ? 'ok' : (s.lyric_status === 'searching' ? 'warn' : 'bad'),
    lyricMap[s.lyric_status] || '等待播放');

  const hasLines = !!(s.lines && s.lines.length);
  const wordSync = hasLines && s.lines.some(l => l.words && l.words.length);
  const hint = s.lyric_error || (hasLines
    ? (wordSync ? '歌词已加载（逐字）' : '歌词已加载（LRC，无逐字效果）')
    : '等待歌词…');
  $('statusText').textContent =
    (s.connected ? pName + '窗口正常' : '未检测到' + pName) + ' · ' + hint;

  $('footTitle').textContent = s.title || '未在播放';
  $('footPlayer').textContent = pName;
  $('footState').textContent = s.playing ? '播放中' : '待命';
  $('footLive').classList.toggle('on', !!s.playing);

  syncOverlayBtn(!!s.overlay_open);

  syncRange('curSize', s.cur_size, 'curSizeVal');
  syncRange('otherSize', s.other_size, 'otherSizeVal');
  syncRange('triSize', s.tri_size, 'triSizeVal', v => (v > 0 ? String(v) : '关'));
  syncRange('lineGap', s.line_gap, 'lineGapVal');
  syncRange('letterOffset', Math.round(Number(s.letter_offset) || 0), 'letterOffsetVal');
  syncRange('scrollSpeed', Math.round((Number(s.scroll_speed) || 0) * 100),
    'scrollSpeedVal', v => (v > 0 ? (v / 100).toFixed(2) : '关'));
  const mc = Math.max(6, Math.min(50, Number(s.max_chars) || 10));
  syncRange('maxChars', mc, 'maxCharsVal');

  syncColor('curColor', s.cur_color);
  syncColor('otherColor', s.other_color);
  syncColor('ktvColor', s.karaoke_color || '#ff4d4d');
  syncColor('bgColor', s.bg_color || '#00ff00');

  if (fontsLoaded) {
    const menu = $('fontPicker').querySelector('.picker-menu');
    if (s.font_family && !Array.from(menu.querySelectorAll('.picker-opt'))
      .some(o => o.dataset.value === s.font_family)) {
      // 配置里的字体可能不在系统字体列表里（如旧配置），补一个选项避免标签空白
      appendFontOption(s.font_family);
    }
    syncPicker('fontPicker', s.font_family);
  }

  syncPicker('playerPicker', s.player || 'kugou');
  const key = layoutKey(s);
  syncPicker('layoutPicker', key);
  applyLayoutFreeze(key);

  setPressed('prevSeg', 'prev', s.prev_rows);
  setPressed('nextSeg', 'next', s.next_rows);
  setPressed('bgSeg', 'bg', s.bg_mode || 'green');
  setPressed('ctSeg', 'ct', s.click_through ? '1' : '0');
  setSwitch('topmostSwitch', s.topmost);
  setPressed('dirSeg', 'dir', s.vertical ? 'v' : 'h');
  setSwitch('ktvSwitch', s.karaoke);
  setSwitch('ktvRevealSwitch', s.karaoke_reveal);
  applyFreeze('bg', s.bg_mode === 'transparent' ? ['bgcolor'] : []);

  syncOffset(s.offset_ms);
}

/* ---------- 控件绑定 ---------- */
function bindRange(id, labelId, apply, format) {
  const el = $(id);
  el.addEventListener('input', () => {
    const v = Number(el.value);
    rangeFill(el);
    if (labelId) $(labelId).textContent = format ? format(v) : v;
    apply(v);
  });
}

function bindColor(id, apply) {
  $(id).addEventListener('click', () => {
    if (cpTarget === id) closeColorPicker();
    else openColorPicker(id, apply);
  });
}

function bindSeg(containerId, attr, apply) {
  const box = $(containerId);
  box.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn || btn.disabled) return;
    box.querySelectorAll('button').forEach(b =>
      b.setAttribute('aria-pressed', String(b === btn)));
    apply(btn.dataset[attr]);
  });
}

function bindSwitch(id, apply) {
  const el = $(id);
  el.addEventListener('click', () => {
    const on = el.getAttribute('aria-checked') !== 'true';
    el.setAttribute('aria-checked', String(on));
    apply(on);
  });
}

bindRange('curSize', 'curSizeVal', v => { S.cur_size = v; call('set_cur_size', v); });
bindRange('otherSize', 'otherSizeVal', v => { S.other_size = v; call('set_other_size', v); });
bindRange('triSize', 'triSizeVal', v => {
  S.tri_size = v;
  call('set_tri_size', v);
  const on = v > 0;  // 箭头大小拉到 0 即隐藏三角标记
  if (S.triangle !== on) {
    S.triangle = on;
    call('set_triangle', on);
  }
}, v => (v > 0 ? String(v) : '关'));
bindRange('lineGap', 'lineGapVal', v => { S.line_gap = v; call('set_line_gap', v); });
bindRange('letterOffset', 'letterOffsetVal', v => {
  S.letter_offset = v;
  call('set_letter_offset', v);
});
bindRange('scrollSpeed', 'scrollSpeedVal', v => {
  S.scroll_speed = v / 100;
  call('set_scroll_speed', v / 100);
  const anim = v > 0;  // 速度拉到 0 即无滚动动画
  if (S.scroll_anim !== anim) {
    S.scroll_anim = anim;
    call('set_scroll_anim', anim);
  }
}, v => (v > 0 ? (v / 100).toFixed(2) : '关'));
bindRange('maxChars', 'maxCharsVal', v => {
  S.max_chars = v;
  maxCharsLocalUntil = Date.now() + 800;
  // 本地预览立即跟随；写配置/浮窗窗口防抖，避免拖动时反复改宽高
  clearTimeout(maxCharsTimer);
  maxCharsTimer = setTimeout(() => call('set_max_chars', v), 120);
});

bindColor('curColor', v => { S.cur_color = v; call('set_cur_color', v); });
bindColor('otherColor', v => { S.other_color = v; call('set_other_color', v); });
bindColor('ktvColor', v => { S.karaoke_color = v; call('set_karaoke_color', v); });
bindColor('bgColor', v => { S.bg_color = v; call('set_bg_color', v); });
cpInit();

initPicker('playerPicker', (pid) => {
  if (!PLAYER_NAMES[pid]) return;
  S.player = pid;
  call('set_player', pid);
});

initPicker('fontPicker', (family) => {
  S.font_family = family;
  call('set_font', family);
});

initPicker('layoutPicker', (key) => {
  const it = LAYOUT_MAP[key];
  if (!it) return;
  S.lyric_mode = it[0];
  S.align = it[1];
  S.letter_rows = it[2];
  applyLayoutFreeze(key);
  if (it[2] === 2 || it[0] === 'letter') {
    S.prev_rows = 0;
    S.next_rows = 0;
    setPressed('prevSeg', 'prev', 0);
    setPressed('nextSeg', 'next', 0);
  }
  call('set_layout_mode', key);
});

bindSeg('dirSeg', 'dir', v => {
  S.vertical = v === 'v';
  call('set_vertical', v === 'v');
});
bindSeg('prevSeg', 'prev', v => {
  S.prev_rows = Number(v);
  call('set_prev_rows', v);
});
bindSeg('nextSeg', 'next', v => {
  S.next_rows = Number(v);
  call('set_next_rows', v);
});
bindSeg('bgSeg', 'bg', v => {
  S.bg_mode = v;
  applyFreeze('bg', v === 'transparent' ? ['bgcolor'] : []);
  call('set_bg_mode', v);
});
bindSeg('ctSeg', 'ct', v => {
  S.click_through = v === '1';
  call('set_click_through', v === '1');
});
bindSwitch('topmostSwitch', on => {
  S.topmost = on;
  call('set_topmost', on);
});

bindSwitch('ktvSwitch', on => {
  S.karaoke = on;
  if (on) { S.karaoke_reveal = false; setSwitch('ktvRevealSwitch', false); }
  call('set_karaoke', on);
});
bindSwitch('ktvRevealSwitch', on => {
  S.karaoke_reveal = on;
  if (on) { S.karaoke = false; setSwitch('ktvSwitch', false); }
  call('set_karaoke_reveal', on);
});

/* ---------- 延迟补偿：滑杆即时生效，数字框防抖 ---------- */
const offRange = $('offsetRange');
const offNum = $('offsetNum');
let offTimer = null;
function applyOffset(v, from) {
  v = Math.max(-3000, Math.min(3000, Math.round(Number(v) || 0)));
  if (from !== 'range') offRange.value = v;
  if (from !== 'num' && document.activeElement !== offNum) offNum.value = v;
  rangeFill(offRange);
  S.offset_ms = v;
  call('set_sync_offset', v);
}
offRange.addEventListener('input', () => applyOffset(offRange.value, 'range'));
offNum.addEventListener('input', () => {
  const raw = offNum.value;
  if (raw === '' || raw === '-' || isNaN(Number(raw))) return;
  if (offTimer) clearTimeout(offTimer);
  offTimer = setTimeout(() => applyOffset(raw, 'num'), 180);
});
offNum.addEventListener('change', () => {
  if (offTimer) { clearTimeout(offTimer); offTimer = null; }
  applyOffset(offNum.value, 'num');
});

/* ---------- 侧栏 tab ---------- */
$('nav').addEventListener('click', (e) => {
  const item = e.target.closest('.nav-item');
  if (!item) return;
  const key = item.dataset.page;
  document.querySelectorAll('.nav-item').forEach(n => {
    const on = n === item;
    n.classList.toggle('on', on);
    if (on) n.setAttribute('aria-current', 'page');
    else n.removeAttribute('aria-current');
  });
  document.querySelectorAll('.page').forEach(p => {
    p.classList.toggle('on', p.dataset.page === key);
  });
  $('crumbs').textContent = TITLES[key] || '';
  $('content').scrollTop = 0;
  closePickers();
});

/* ---------- 操作按钮 ---------- */
$('overlayBtn').addEventListener('click', async () => {
  if (!apiAvailable()) {
    S.overlay_open = !S.overlay_open;
    syncOverlayBtn(S.overlay_open);
    return;
  }
  try {
    const s = JSON.parse(await call('get_state'));
    if (s.overlay_open) await call('stop_overlay');
    else await call('start_overlay');
  } catch (e) {}
  setTimeout(refresh, 200);
  setTimeout(refresh, 800);
});

$('reloadBtn').addEventListener('click', () => call('refresh_lyrics'));

$('minBtn').addEventListener('click', () => call('minimize_console'));
$('closeBtn').addEventListener('click', () => call('close_console'));

// 顶栏整条是拖动区：窗口按钮自己拦下 mousedown，避免点击时被拖拽吃掉
document.querySelector('.win').addEventListener('mousedown', (e) => e.stopPropagation());

// 顶栏与 logo 区拖动窗口：走 Python 侧跟随鼠标，缩放屏上也不会错位
document.querySelectorAll('.logo, .topbar').forEach((zone) => {
  zone.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || !apiAvailable()) return;
    if (e.target.closest('button, input, select, textarea, a, .swatch')) return;
    call('begin_drag');
  });
});

/* ---------- 启动 ---------- */
let busy = false;
let pollTimer = null;
let realStarted = false;

async function refresh() {
  if (!apiAvailable() || busy) return;
  busy = true;
  try {
    const raw = await call('get_state');
    syncUI(JSON.parse(raw));
  } catch (e) {
  } finally {
    busy = false;
  }
}

async function onApiReady() {
  if (!apiAvailable()) return;
  const first = !realStarted;
  realStarted = true;
  if (first) {
    // 先拿到真实配置里的字体名，再重建字体下拉，避免按预览默认值选中导致空白
    await refresh();
    await loadFonts(S.font_family);
    syncUI(S);
  } else {
    await refresh();
  }
  if (!pollTimer) pollTimer = setInterval(refresh, 300);
}

// pywebview 的 API 在页面加载后注入；就绪后再切到真实数据
window.addEventListener('pywebviewready', onApiReady);

async function boot() {
  await loadFonts(S.font_family);
  if (apiAvailable()) {
    onApiReady();
  } else {
    // 浏览器预览：先用内置状态渲染，等 pywebviewready 再接管
    syncUI(MOCK_STATE);
  }
}

boot();
