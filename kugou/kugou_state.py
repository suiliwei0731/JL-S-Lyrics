# -*- coding: utf-8 -*-
"""
酷狗播放状态：合并 GSMTC（歌名/歌手/状态）与 UIA（实时进度/时长）。
后台线程轮询（0.5s），两次采样间用本地时钟插值，使歌词滚动更平滑。
切歌时自动触发歌词搜索（在独立线程，不阻塞轮询）。

注意：WinRT 异步操作不能在子线程的 asyncio 里 await（会死锁），
这里用 completed 回调 + Event 做同步等待。
"""
import ctypes
import json
import re
import threading
import time

import uiautomation as auto
from winsdk.windows.media.control import (
    GlobalSystemMediaTransportControlsSessionManager as SessionManager,
)

from app_paths import STATE_PATH
from lyric_provider import LyricProvider

TIME_RE = re.compile(r'(\d{1,2}):(\d{2})\s*/\s*(\d{1,2}):(\d{2})')

# GSMTC playback_status: 4=Playing 5=Paused
STATUS_PLAYING = 4


def _await_op(op, timeout=8):
    """同步等待 WinRT 异步操作完成（子线程安全，不依赖 asyncio）。"""
    ev = threading.Event()
    box = {}
    def on_done(operation, status):
        try:
            box['result'] = operation.get_results()
        except Exception as e:
            box['err'] = e
        ev.set()
    try:
        op.completed = on_done
    except Exception as e:
        raise RuntimeError(f"set completed failed: {e!r}")
    if not ev.wait(timeout):
        raise TimeoutError("winrt op timeout")
    if 'err' in box:
        raise box['err']
    return box['result']


def _get_proc_name(pid):
    h = ctypes.windll.kernel32.OpenProcess(0x1000, False, pid)
    if not h:
        return ""
    name = ctypes.create_unicode_buffer(260)
    size = ctypes.c_ulong(260)
    ctypes.windll.kernel32.QueryFullProcessImageNameW(h, 0, name, ctypes.byref(size))
    ctypes.windll.kernel32.CloseHandle(h)
    return name.value


def _get_window_text(win):
    """读取顶层窗口的 Win32 标题。

    UIA 的 Name 对酷狗主窗口只返回“酷狗音乐”，歌曲名在 Win32 标题里，
    形如“花粥 - 早起歌 - 酷狗音乐”。GSMTC 元数据可能滞后于切歌，
    因此当前歌曲优先使用这里的标题。
    """
    try:
        hwnd = win.NativeWindowHandle
        if hwnd:
            buf = ctypes.create_unicode_buffer(512)
            ctypes.windll.user32.GetWindowTextW(hwnd, buf, 512)
            text = (buf.value or "").strip()
            if text:
                return text
    except Exception:
        pass
    try:
        return (win.Name or "").strip()
    except Exception:
        return ""


def _parse_window_track(window_text):
    """从酷狗主窗口标题解析 (title, artist)。

    典型标题：“花粥 - 早起歌 - 酷狗音乐” → (“早起歌”, “花粥”)。
    解析失败返回空字符串，调用方回退到 GSMTC。
    """
    text = (window_text or "").strip()
    if not text or "酷狗音乐" not in text:
        return "", ""
    core = text.replace("酷狗音乐", "").strip(" -–—")
    if " - " not in core:
        return "", ""
    artist, title = core.split(" - ", 1)
    artist = artist.strip()
    title = title.strip()
    if not title:
        return "", ""
    return title, artist


def _bfs_find(win, predicate, max_nodes=5000):
    q = [win]
    n = 0
    while q and n < max_nodes:
        c = q.pop(0)
        n += 1
        try:
            if predicate(c):
                return c
        except Exception:
            pass
        try:
            q.extend(c.GetChildren())
        except Exception:
            pass
    return None


class KugouState:
    POLL_INTERVAL = 0.5  # 秒
    GSMTC_TIMEOUT = 1.5  # GSMTC 兜底读取最长等待，避免拖住切歌更新

    def __init__(self):
        self.provider = LyricProvider()
        self.lock = threading.Lock()
        self.title = ""
        self.artist = ""
        self.playing = False
        self.duration_s = 0
        self.lines = []
        self.lyric_status = "idle"   # idle / searching / ok / none
        self.lyric_error = ""
        self.connected = False
        # UIA 原始采样（用于插值）
        self._uia_pos_s = 0
        self._uia_read_time = 0.0
        self._last_title = ""
        self._last_artist = ""
        self._last_duration = 0
        self._stop = False
        self._thread = None
        self._win = None  # 命中后的酷狗窗口缓存，避免每次 tick 全量枚举
        self._restore_last_state()

    def _restore_last_state(self):
        """worker 被看门狗重启后，从上次快照接管进度/时长/歌词。

        否则新进程从 0 开始，而 UIA 进度一时读不到时会显示 0:00、歌词停在第一句。
        只在最近 30 秒内的快照上补时间差，避免几天后启动时把旧进度当成本次进度。
        """
        try:
            with open(STATE_PATH, "r", encoding="utf-8") as f:
                snap = json.load(f)
            title = (snap.get("title") or "").strip()
            if not title:
                return
            pos = max(0.0, float(snap.get("position_ms") or 0) / 1000.0)
            dur = max(0.0, float(snap.get("duration_ms") or 0) / 1000.0)
            ts = float(snap.get("ts") or 0)
            if snap.get("playing") and ts:
                gap = time.time() - ts
                if 0 < gap < 30:
                    pos += gap
            if dur > 0:
                pos = min(pos, dur)
            with self.lock:
                self.title = title
                self.artist = snap.get("artist") or ""
                self.duration_s = dur
                self._uia_pos_s = pos
                self._uia_read_time = time.monotonic()
                self.lines = snap.get("lines") or []
                if self.lines:
                    self.lyric_status = "ok"
                self._last_title = self.title
                self._last_artist = self.artist
                self._last_duration = dur
        except Exception:
            pass

    # ---------- 公共接口 ----------
    def start(self):
        self._thread = threading.Thread(target=self._run_loop, daemon=True)
        self._thread.start()

    def stop(self):
        self._stop = True

    def refresh_lyrics(self, force=False):
        with self.lock:
            t, a, d = self.title, self.artist, self.duration_s
        self._fetch_lyrics(t, a, d, force=force)

    def snapshot(self):
        with self.lock:
            if self.playing and self._uia_read_time:
                # 有上次采样（或重启时从快照继承的位置）才按本地时钟外推。
                # 没有锚点时不能外推，否则会把系统运行时长当成播放进度。
                gap = time.monotonic() - self._uia_read_time
                interp = self._uia_pos_s + max(0.0, gap)
            else:
                interp = float(self._uia_pos_s)
            # 位置不超过歌曲时长
            if self.duration_s > 0:
                interp = min(interp, self.duration_s)
            return {
                "title": self.title,
                "artist": self.artist,
                "playing": self.playing,
                "connected": self.connected,
                "position_ms": int(max(0, interp) * 1000),
                "duration_ms": int(self.duration_s * 1000),
                "lines": self.lines,
                "lyric_status": self.lyric_status,
                "lyric_error": self.lyric_error,
            }

    # ---------- 后台循环 ----------
    def _run_loop(self):
        # UIA 在子线程必须先初始化 COM（CoInitialize），否则报“尚未调用 CoInitialize”
        with auto.UIAutomationInitializerInThread():
            while not self._stop:
                try:
                    self._tick()
                except Exception as e:
                    print(f"[kugou] tick error: {e!r}", flush=True)
                time.sleep(self.POLL_INTERVAL)

    def _find_window(self):
        """全局查找酷狗主窗口：进程名含 kugou 或标题含“酷狗”。

        不依赖安装路径/注册表；命中后缓存在 _win，句柄失效才重新全局扫描。
        """
        win = self._win
        if win is not None:
            try:
                if win.Exists(0, 0):
                    # 主窗口标题带“歌手 - 歌名 - 酷狗音乐”；只有品牌名的
                    # 是辅助窗口，不能继续用，否则会读不到歌曲/进度。
                    text = _get_window_text(win)
                    if "酷狗音乐" in text and " - " in text:
                        return win
            except Exception:
                pass
            self._win = None
        # 酷狗有多个同进程顶层窗口，必须优先选带当前歌曲标题的主窗口，
        # 不能拿枚举到的第一个（可能是隐藏辅助窗口，标题为空）。
        best = None
        best_score = -1
        try:
            for w in auto.GetRootControl().GetChildren():
                try:
                    proc = _get_proc_name(w.ProcessId).lower()
                    uia_name = (w.Name or "").strip()
                    win_text = _get_window_text(w)
                    if "kugou" not in proc and "酷狗音乐" not in win_text \
                            and not uia_name.startswith("酷狗音乐"):
                        continue
                    if " - " in win_text and "酷狗音乐" in win_text:
                        score = 3      # 主窗口，标题里有歌手/歌名
                    elif "酷狗音乐" in win_text or uia_name.startswith("酷狗音乐"):
                        score = 2      # 酷狗窗口，但暂无歌曲
                    else:
                        score = 1      # 仅进程名命中
                    if score > best_score:
                        best, best_score = w, score
                        if score == 3:
                            break
                except Exception:
                    continue
        except Exception:
            pass
        self._win = best
        return best

    def _read_gsmtc(self):
        """读取 GSMTC 会话，只作为窗口标题不可用时的兜底。

        GSMTC 偶发卡住时不能拖住整个采集 tick，否则切歌后要等很久才更新
        歌名/歌词；这里把超时压到 GSMTC_TIMEOUT。
        """
        g_title = g_artist = ""
        g_playing = None
        g_session = False
        try:
            mgr = _await_op(SessionManager.request_async(), timeout=GSMTC_TIMEOUT)
            for s in mgr.get_sessions():
                aumid = (s.source_app_user_model_id or "").lower()
                if "kugou" not in aumid and "酷狗" not in aumid:
                    continue
                g_session = True
                props = _await_op(s.try_get_media_properties_async(), timeout=GSMTC_TIMEOUT)
                info = s.get_playback_info()
                g_title = props.title or ""
                g_artist = props.artist or ""
                g_playing = (info.playback_status == STATUS_PLAYING)
                break
        except Exception:
            pass
        return g_title, g_artist, g_playing, g_session

    def _tick(self):
        # 1) 先读 UIA/窗口标题：窗口标题与进度同源，切歌后应立即更新
        u_pos_ms = u_dur_ms = None
        u_playing = None
        w_title = w_artist = ""
        win = self._find_window()
        if win:
            w_title, w_artist = _parse_window_track(_get_window_text(win))
        try:
            if win:
                slider = _bfs_find(win, lambda c: c.ControlTypeName == "SliderControl"
                                   and c.Name == "进度")
                if slider:
                    try:
                        rv = slider.GetRangeValuePattern()
                        if rv is not None:
                            u_pos_ms = int(round(rv.Value * 10))
                            if rv.Maximum and rv.Maximum > 0:
                                u_dur_ms = int(round(rv.Maximum * 10))
                    except Exception:
                        pass
                # 进度条不可用时退回整秒文本
                if u_pos_ms is None:
                    tc = _bfs_find(win, lambda c: c.ControlTypeName == "TextControl"
                                   and TIME_RE.search(c.Name or ""))
                    if tc:
                        m = TIME_RE.search(tc.Name)
                        if m:
                            u_pos_ms = (int(m.group(1)) * 60 + int(m.group(2))) * 1000
                            u_dur_ms = (int(m.group(3)) * 60 + int(m.group(4))) * 1000
                btn = _bfs_find(win, lambda c: c.ControlTypeName == "ButtonControl"
                                and c.Name in ("播放", "暂停"))
                if btn:
                    u_playing = (btn.Name == "暂停")
        except Exception:
            pass

        # 2) GSMTC 仅在窗口标题不可用时兜底；有窗口标题就不等它
        g_title = g_artist = ""
        g_playing = None
        g_session = False
        if not w_title:
            g_title, g_artist, g_playing, g_session = self._read_gsmtc()
        else:
            g_title, g_artist = w_title, w_artist

        connected = win is not None or g_session
        playing = g_playing if g_playing is not None else (
            u_playing if u_playing is not None else self.playing)

        # 进度条偶发返回异常值（单位错乱/控件切换）时过滤，避免位置或时长变成离谱数字
        if u_pos_ms is not None and u_pos_ms < 0:
            u_pos_ms = None
        if u_dur_ms is not None and not (5000 <= u_dur_ms <= 24 * 3600 * 1000):
            u_dur_ms = None
        if u_pos_ms is not None and u_dur_ms and u_pos_ms > u_dur_ms + 5000:
            u_pos_ms = None

        need_fetch = False
        with self.lock:
            self.connected = connected
            if g_title:
                self.title = g_title
                self.artist = g_artist
            if u_dur_ms:
                self.duration_s = u_dur_ms / 1000.0
            if u_pos_ms is not None:
                self._uia_pos_s = u_pos_ms / 1000.0
                self._uia_read_time = time.monotonic()
            self.playing = playing

            # 切歌：丢掉上一首的进度锚点与歌词，避免新歌沿用旧位置/旧歌词
            if g_title and self._last_title and g_title != self._last_title:
                self._uia_pos_s = 0.0
                self._uia_read_time = time.monotonic()
                self.lines = []
                self.lyric_status = "searching"

            # 切歌检测 → 触发搜歌词（必须在 lock 外触发：_trigger_fetch 会再取 lock，
            # 普通 Lock 不可重入，在锁内调用会死锁）
            title_changed = (self.title != self._last_title or self.artist != self._last_artist)
            dur_changed = (self.duration_s and self.duration_s != self._last_duration)
            if (title_changed or (dur_changed and not self.lines)) and self.title:
                self._last_title = self.title
                self._last_artist = self.artist
                self._last_duration = self.duration_s
                need_fetch = True
        if need_fetch:
            self._trigger_fetch()

    def _trigger_fetch(self):
        with self.lock:
            t, a, d = self.title, self.artist, self.duration_s
            self.lyric_status = "searching"
            self.lyric_error = ""
        threading.Thread(target=self._fetch_lyrics, args=(t, a, d), daemon=True).start()

    def set_manual_lines(self, lines):
        with self.lock:
            self.lines = lines
            self.lyric_status = "ok" if lines else "none"
            self.lyric_error = "" if lines else "导入的歌词为空"

    def _fetch_lyrics(self, title, artist, duration_s, force=False):
        try:
            lines = self.provider.get(title, artist, duration_s, force_refresh=force)
            with self.lock:
                if self.title == title and self.artist == artist:
                    self.lines = lines
                    self.lyric_status = "ok" if lines else "none"
                    if not lines:
                        self.lyric_error = "未找到同步歌词，可在控制台手动导入 LRC"
        except Exception as e:
            with self.lock:
                self.lyric_status = "none"
                self.lyric_error = f"搜索失败: {e}"
