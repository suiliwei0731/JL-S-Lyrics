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
                    return win
            except Exception:
                pass
            self._win = None
        try:
            for w in auto.GetRootControl().GetChildren():
                try:
                    proc = _get_proc_name(w.ProcessId).lower()
                    title = (w.Name or "").strip()
                    # 进程名含 kugou 即可；标题兜底只认“酷狗音乐”开头，
                    # 避免把标题里恰好带“酷狗”的其他窗口（编辑器/网页）误判。
                    if ("kugou" in proc
                            or title == "酷狗音乐"
                            or title.startswith("酷狗音乐")):
                        self._win = w
                        return w
                except Exception:
                    continue
        except Exception:
            pass
        return None

    def _tick(self):
        # 1) GSMTC 歌名/歌手/状态（系统级媒体会话，与安装路径无关）
        g_title = g_artist = ""
        g_playing = None
        g_session = False
        try:
            mgr = _await_op(SessionManager.request_async())
            for s in mgr.get_sessions():
                aumid = (s.source_app_user_model_id or "").lower()
                if "kugou" not in aumid and "酷狗" not in aumid:
                    continue
                g_session = True
                props = _await_op(s.try_get_media_properties_async())
                info = s.get_playback_info()
                g_title = props.title or ""
                g_artist = props.artist or ""
                g_playing = (info.playback_status == STATUS_PLAYING)
                break
        except Exception:
            pass

        # 2) UIA 进度/时长
        # 优先读进度条 SliderControl（RangeValuePattern 单位 10ms，精度远高于 mm:ss 文本）
        u_pos_ms = u_dur_ms = None
        u_playing = None
        win = self._find_window()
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

        connected = win is not None or g_session
        playing = g_playing if g_playing is not None else (u_playing if u_playing is not None else False)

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

            # 切歌：丢掉上一首的进度锚点，避免新歌沿用旧位置（读不到进度时会很明显）
            if g_title and self._last_title and g_title != self._last_title:
                self._uia_pos_s = 0.0
                self._uia_read_time = time.monotonic()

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
