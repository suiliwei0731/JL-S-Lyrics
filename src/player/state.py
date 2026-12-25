# -*- coding: utf-8 -*-
"""
播放状态：合并 GSMTC（歌名/歌手/状态）与 UIA（实时进度/时长）。
后台线程轮询（0.5s），两次采样间用本地时钟插值，使歌词滚动更平滑。
切歌时自动触发歌词搜索（在独立线程，不阻塞轮询）。

注意：WinRT 异步操作不能在子线程的 asyncio 里 await（会死锁），
这里用 completed 回调 + Event 做同步等待。
"""
import ctypes
import logging
import re
import threading
import time

import uiautomation as auto
from winsdk.windows.media.control import (
    GlobalSystemMediaTransportControlsSessionManager as SessionManager,
)

from app_paths import STATE_PATH
from core import ipc
from lyrics.provider import LyricProvider
from players import get_player

logger = logging.getLogger("player")

# 显式声明 Win32 签名：句柄在 64 位下不能按默认 c_int 传递/返回
PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
_kernel32 = ctypes.windll.kernel32
_kernel32.OpenProcess.argtypes = [ctypes.c_uint32, ctypes.c_int, ctypes.c_uint32]
_kernel32.OpenProcess.restype = ctypes.c_void_p
_kernel32.QueryFullProcessImageNameW.argtypes = [
    ctypes.c_void_p, ctypes.c_uint32, ctypes.c_wchar_p,
    ctypes.POINTER(ctypes.c_uint32),
]
_kernel32.QueryFullProcessImageNameW.restype = ctypes.c_int
_kernel32.CloseHandle.argtypes = [ctypes.c_void_p]
_kernel32.CloseHandle.restype = ctypes.c_int
_user32 = ctypes.windll.user32
_user32.GetWindowTextW.argtypes = [ctypes.c_void_p, ctypes.c_wchar_p, ctypes.c_int]
_user32.GetWindowTextW.restype = ctypes.c_int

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
    h = _kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
    if not h:
        return ""
    name = ctypes.create_unicode_buffer(260)
    size = ctypes.c_uint32(260)
    _kernel32.QueryFullProcessImageNameW(h, 0, name, ctypes.byref(size))
    _kernel32.CloseHandle(h)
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
            _user32.GetWindowTextW(hwnd, buf, 512)
            text = (buf.value or "").strip()
            if text:
                return text
    except Exception:
        pass
    try:
        return (win.Name or "").strip()
    except Exception:
        return ""


def _parse_window_track(window_text, player):
    """按播放器配置从主窗口标题解析 (title, artist)。

    酷狗：“花粥 - 早起歌 - 酷狗音乐” → (“早起歌”, “花粥”)；
    酷我：“歌名-歌手-酷我音乐”（分隔符无空格，歌手在后）；
    QQ：标题通常是“歌名 - 歌手”，作为 GSMTC 缺失时的兜底。
    解析失败返回空字符串，调用方回退到 GSMTC。
    """
    text = (window_text or "").strip()
    if not text:
        return "", ""
    # 标题可能带播放器品牌后缀（如“歌名 - 歌手 - QQ音乐”），先去掉
    brand = player["brand"]
    if brand and brand in text:
        text = text.replace(brand, "").strip(" -–—")
    # 全民K歌标题形如「全民K歌 - 歌名」，去掉品牌后整段即歌名、没有歌手
    if player.get("title_only"):
        return (text, "") if text else ("", "")
    sep = player.get("title_sep", " - ")
    if sep not in text:
        return "", ""
    # 歌手在标题的前半（酷狗）时从首个分隔符切分，否则从末尾切分，
    # 这样歌名里含分隔符也不会切错。
    if player.get("artist_first"):
        first, second = text.split(sep, 1)
    else:
        first, second = text.rsplit(sep, 1)
    first, second = first.strip(), second.strip()
    if not first or not second:
        return "", ""
    # artist_first：标题为「歌手 - 歌名」；否则为「歌名 - 歌手」
    return (second, first) if player.get("artist_first") else (first, second)


def _track_key(title, artist, album="", track_no=None):
    """歌曲身份标识（用于切歌判断）。

    歌名 + 歌手不足以区分同名歌曲（专辑版 / Live 版 / 不同专辑收录），
    GSMTC 能给出专辑名与曲目号时一并纳入；酷狗只有窗口标题时退化为
    「歌名 + 歌手」，再由时长差做二次判断。
    """
    def norm(value):
        return (value or "").strip().lower()

    return (norm(title), norm(artist), norm(album), track_no or 0)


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


class PlayerState:
    POLL_INTERVAL = 0.5  # 秒
    GSMTC_TIMEOUT = 1.5  # GSMTC 兜底读取最长等待，避免拖住切歌更新
    EXTRAPOLATE_MAX = 2.0  # 采样中断时最多外推的秒数
    BACKSTEP_MAX = 0.6  # 播放中允许吞掉的位置回退上限（超过视为拖动 / 切歌）
    # 顶层窗口打分档位：进程名命中的窗口为 PROC_HIT_SCORE 分，
    # title_source=window 的播放器若还能从标题解析出歌名则再加 MAIN_WINDOW_BONUS 分。
    # _find_window 的缓存校验用同一档位，避免辅助窗口被缓存后永久锁死。
    PROC_HIT_SCORE = 3
    MAIN_WINDOW_BONUS = 1

    def __init__(self, player_id="kugou"):
        self.player_id = player_id
        self.player = get_player(player_id)
        self.provider = LyricProvider()
        self.lock = threading.Lock()
        # 酷我 / 网易云没有 GSMTC 与 UIA 进度，进度来自回环音频与本地缓存的频谱匹配
        self._audio = None
        if self.player.get("progress") == "audio":
            from player.audio_progress import AudioProgress
            self._audio = AudioProgress(self.player, lambda: (self.title, self.artist))
        # 全民K歌：UIA ValuePattern 千分数 + 时间文本 + 停滞判暂停
        self._uia_value = None
        if self.player.get("progress") == "uia_value":
            from player.uia_value_progress import UiaValueProgress
            self._uia_value = UiaValueProgress()
        # 全民K歌：窗口标题只有歌名，歌手从客户端自己的诊断日志只读补全
        self._log_meta = None
        if self.player.get("meta_source") == "wesing_log":
            from player.wesing_log_meta import WeSingLogMeta
            self._log_meta = WeSingLogMeta()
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
        self._last_pos_s = 0.0  # 上次写出的位置，用于播放中「只进不退」
        self._last_key = ""
        self._restored_base = None  # 从快照恢复时的「歌名 + 歌手」身份，首拍用来核对是否同一首
        self._last_duration = 0
        self._stop = False
        self._thread = None
        self._win = None  # 命中后的播放器窗口缓存，避免每次 tick 全量枚举
        # 进度滑块 / 播放按钮句柄缓存：跨进程枚举整棵 UIA 树单次约 3s，
        # 而控件本身跨歌曲稳定复用，只需在失效时重查，否则每拍都会被拖住。
        self._slider = None
        self._btn = None
        self._restore_last_state()

    def _restore_last_state(self):
        """worker 被看门狗重启后，从上次快照接管进度/时长/歌词。

        否则新进程从 0 开始，而 UIA 进度一时读不到时会显示 0:00、歌词停在第一句。
        只在最近 30 秒内的快照上补时间差，避免几天后启动时把旧进度当成本次进度。
        """
        snap = ipc.read_json(STATE_PATH)
        if not snap:
            return
        try:
            # 换了播放器（配置里的 player 变了）就不能沿用另一家的进度
            if snap.get("player") and snap.get("player") != self.player_id:
                return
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
                self._last_pos_s = pos
                self.lines = snap.get("lines") or []
                if self.lines:
                    self.lyric_status = "ok"
                # 记下恢复曲目的身份：下次采样仍是这首歌时不重复搜歌词。
                # 快照不含专辑/曲目号，另存基础身份供首拍核对（见 _tick）
                self._last_key = _track_key(self.title, self.artist)
                self._restored_base = self._last_key
                self._last_duration = dur
        except Exception:
            pass

    # ---------- 公共接口 ----------
    def start(self):
        if self._audio is not None:
            self._audio.start()
        self._thread = threading.Thread(target=self._run_loop, daemon=True)
        self._thread.start()

    def stop(self):
        self._stop = True
        if self._audio is not None:
            self._audio.stop()

    def refresh_lyrics(self, force=False):
        with self.lock:
            t, a, d = self.title, self.artist, self.duration_s
        if not t:
            return
        self._fetch_lyrics(t, a, d, force=force)

    def snapshot(self):
        # 音频进度来源的不可用原因（如缺少音频依赖），供控制台提示
        audio_error = self._audio.error() if self._audio is not None else ""
        with self.lock:
            if self.playing and self._uia_read_time:
                # 有上次采样（或重启时从快照继承的位置）才按本地时钟外推。
                # 没有锚点时不能外推，否则会把系统运行时长当成播放进度。
                # 外推封顶：采样链路中断时宁可停在旧位置，也不要一路漂到歌曲结尾。
                gap = min(max(0.0, time.monotonic() - self._uia_read_time),
                          self.EXTRAPOLATE_MAX)
                interp = self._uia_pos_s + gap
            else:
                interp = float(self._uia_pos_s)
            # 位置不超过歌曲时长
            if self.duration_s > 0:
                interp = min(interp, self.duration_s)
            # 播放中位置只进不退：酷狗进度条约 1 秒才更新一格，而插值锚点每次采样
            # 都会刷新读取时刻，锚点未动就只加时间差；两拍之间锚点没跳而读取时刻前进，
            # 算出的位置会比上一拍更低，控制台与浮窗都跟着闪。
            # 小幅回退直接吞掉；回退超过 BACKSTEP_MAX 视为拖动 / 切歌，照常跟随。
            if self.playing:
                if 0 < self._last_pos_s - interp <= self.BACKSTEP_MAX:
                    interp = self._last_pos_s
                self._last_pos_s = interp
            else:
                self._last_pos_s = interp
            return {
                "player": self.player_id,
                "title": self.title,
                "artist": self.artist,
                "playing": self.playing,
                "connected": self.connected,
                "position_ms": int(max(0, interp) * 1000),
                "duration_ms": int(self.duration_s * 1000),
                "lines": self.lines,
                "lyric_status": self.lyric_status,
                "lyric_error": self.lyric_error,
                "audio_error": audio_error,
            }

    # ---------- 后台循环 ----------
    def _run_loop(self):
        # UIA 在子线程必须先初始化 COM（CoInitialize），否则报“尚未调用 CoInitialize”
        with auto.UIAutomationInitializerInThread():
            while not self._stop:
                try:
                    self._tick()
                except Exception:
                    logger.exception("player tick error")
                # 首次连接成功前用更短间隔密集采样，让「先开播放器后开工具」时
                # 能尽快建立连接；连上后恢复正常轮询间隔。
                if not self.connected:
                    time.sleep(min(0.15, self.POLL_INTERVAL))
                else:
                    time.sleep(self.POLL_INTERVAL)

    def _find_window(self):
        """全局查找当前播放器的主窗口。

        进程名 / 标题品牌来自 players 注册表；命中后缓存 _win，句柄失效才重新扫描。
        QQ 以 GSMTC 为主，窗口只用于连接判断和标题兜底。
        """
        win = self._win
        if win is not None:
            try:
                # 只接受主窗口档位的缓存：启动时主窗口标题可能还没带上歌名，
                # 此时辅助窗口与主窗口同分，先被枚举到的辅助窗口会被缓存；
                # 若只要求「>= 0」，之后主窗口标题就绪也不会重新选择，
                # 进度控件就一直读不到，必须重启 worker 才恢复。
                main_score = (self.PROC_HIT_SCORE + self.MAIN_WINDOW_BONUS
                              if self.player["title_source"] == "window"
                              else self.PROC_HIT_SCORE)
                if win.Exists(0, 0):
                    if self._window_score(_get_proc_name(win.ProcessId),
                                          _get_window_text(win),
                                          win.Name) >= main_score:
                        return win
            except Exception:
                pass
            self._win = None
        # 同进程可能有多个顶层窗口（主窗口、桌面歌词、输入法状态窗等），
        # 必须完整枚举后取最高分：置顶的辅助窗口往往排在主窗口前面，
        # 命中就提前 break 会把辅助窗口当成主窗口缓存下来，进度控件就永远读不到。
        best = None
        best_score = -1
        try:
            for w in auto.GetRootControl().GetChildren():
                try:
                    score = self._window_score(_get_proc_name(w.ProcessId),
                                               _get_window_text(w), w.Name)
                    if score > best_score:
                        best, best_score = w, score
                except Exception:
                    continue
        except Exception:
            pass
        # 换了窗口（播放器重启 / 主界面重建）就得丢掉旧子控件句柄
        if best is not self._win:
            self._slider = None
            self._btn = None
        self._win = best
        return best

    def _window_score(self, proc, text, uia_name):
        """给顶层窗口打分；-1 表示不是当前播放器的窗口。"""
        proc = (proc or "").lower()
        text = (text or "").strip()
        uia_name = (uia_name or "").strip()
        brand = self.player["brand"]
        proc_hit = any(k in proc for k in self.player["proc"])
        text_hit = brand in text or uia_name.startswith(brand)
        if not proc_hit and not text_hit:
            return -1
        # 标题只给歌名时（全民K歌），品牌字样太容易出现在别的窗口标题里
        # （如浏览器标签「全民K歌支持评估 - Google Chrome」），必须按进程名确认。
        if self.player.get("title_only") and not proc_hit:
            return -1
        # 进程命中优先于仅靠标题命中，避免其他应用的窗口抢过播放器主窗口
        base = self.PROC_HIT_SCORE if proc_hit else 1
        if self.player["title_source"] == "window":
            # 主窗口的判据是「能按本播放器的规则解析出歌名」，而不是标题里有没有「 - 」：
            # 酷狗桌面歌词窗口叫「桌面歌词 - 酷狗音乐」，同样含「 - 」，用旧判据会拿到
            # 和主窗口一样的最高分并抢先被选中，随后 UIA 进度滑块就永远读不到。
            # 用注册表里的 title_sep / title_only 解析，也顺带让酷我（分隔符无空格）
            # 的主窗口不再被低估。
            title, _ = _parse_window_track(text, self.player)
            title_hit = bool(title) and (
                not self.player.get("title_only")
                or text.startswith(brand) or uia_name.startswith(brand)
            )
            if title_hit:
                return base + self.MAIN_WINDOW_BONUS
            if text_hit:
                return base
            return max(0, base - 1)
        # QQ / 汽水：GSMTC 为主，窗口只要属于该进程即可
        return base

    def _read_gsmtc(self):
        """读取当前播放器的 GSMTC 会话。

        返回 (title, artist, playing, session_found, pos_ms, dur_ms, album, track_no)。
        QQ 的进度也来自这里的 timeline；酷狗仅作兜底。

        同一播放器可能残留多个会话（多设备 / 多窗口），优先取正在播放的那个，
        否则会读到后台暂停的旧会话，表现为「歌名对、进度不动」。

        request_async 在某些机器上首次调用较慢（SMTC 服务尚未完成会话同步），
        会在 GSMTC_TIMEOUT 内超时返回空。这里做一次内部重试，避免 worker 启动后
        连续多拍取不到会话，表现为「先开播放器后开工具就取不到进度」。
        """
        g_title = g_artist = g_album = ""
        g_track_no = None
        g_playing = None
        g_session = False
        g_pos_ms = g_dur_ms = None
        if not self.player["aumid"]:
            return (g_title, g_artist, g_playing, g_session,
                    g_pos_ms, g_dur_ms, g_album, g_track_no)
        try:
            mgr = None
            for _ in range(2):
                try:
                    mgr = _await_op(SessionManager.request_async(),
                                    timeout=self.GSMTC_TIMEOUT)
                    break
                except Exception:
                    mgr = None
            if mgr is None:
                return (g_title, g_artist, g_playing, g_session,
                        g_pos_ms, g_dur_ms, g_album, g_track_no)
            sessions = []
            for s in mgr.get_sessions():
                aumid = (s.source_app_user_model_id or "").lower()
                if any(k in aumid for k in self.player["aumid"]):
                    sessions.append(s)
            if not sessions:
                return (g_title, g_artist, g_playing, g_session,
                        g_pos_ms, g_dur_ms, g_album, g_track_no)
            g_session = True
            session = sessions[0]
            for s in sessions:
                try:
                    if s.get_playback_info().playback_status == STATUS_PLAYING:
                        session = s
                        break
                except Exception:
                    pass
            props = _await_op(session.try_get_media_properties_async(),
                              timeout=self.GSMTC_TIMEOUT)
            info = session.get_playback_info()
            g_title = props.title or ""
            g_artist = props.artist or ""
            g_album = getattr(props, "album_title", "") or ""
            try:
                g_track_no = int(getattr(props, "track_number", 0)) or None
            except Exception:
                g_track_no = None
            g_playing = (info.playback_status == STATUS_PLAYING)
            try:
                g_pos_ms, g_dur_ms = self._read_timeline(session, g_playing)
            except Exception:
                pass
        except Exception:
            pass
        return (g_title, g_artist, g_playing, g_session,
                g_pos_ms, g_dur_ms, g_album, g_track_no)

    def _read_timeline(self, session, playing):
        """从 GSMTC timeline 读取进度/时长（毫秒），并补偿采样延迟。"""
        tl = session.get_timeline_properties()
        if tl is None:
            return None, None
        pos = tl.position.total_seconds() if tl.position is not None else 0.0
        end = tl.end_time.total_seconds() if tl.end_time is not None else 0.0
        # position 记录的是 last_updated_time 时刻的位置；播放中要补上这段时间
        try:
            from datetime import datetime, timezone
            lu = tl.last_updated_time
            if lu is not None:
                if lu.tzinfo is None:
                    lu = lu.replace(tzinfo=timezone.utc)
                age = (datetime.now(timezone.utc) - lu).total_seconds()
                if playing and age >= 0:
                    if end > 0:
                        # 汽水音乐等只在 seek/暂停/恢复时写锚点，正常播放中
                        # last_updated_time 一直不刷新；若按固定 60s 截断，播满一分钟后
                        # 位置会冻结。改用总时长封顶，位置最多推到歌曲结尾。
                        pos = min(pos + age, end)
                    elif age < 60:
                        # 总时长未知时保留 60s 保守上限，避免陈旧锚点无限外推
                        pos += age
        except Exception:
            pass
        pos_ms = int(max(0.0, pos) * 1000)
        dur_ms = int(max(0.0, end) * 1000) if end > 0 else None
        return pos_ms, dur_ms

    def _tick(self):
        # 1) 找播放器窗口（连接判断 + 标题兜底），酷狗再用 UIA 读实时进度
        u_pos_ms = u_dur_ms = None
        u_playing = None
        w_title = w_artist = ""
        win = self._find_window()
        if win:
            w_title, w_artist = _parse_window_track(_get_window_text(win), self.player)
        if win and self.player["progress"] == "uia":
            try:
                # 滑块与按钮跨歌曲复用，缓存句柄后就只做一次属性读取（约毫秒），
                # 不再每拍重新枚举整棵树（酷狗窗口约 3000 个节点，单次约 3s）。
                slider = self._slider
                if slider is None:
                    slider = _bfs_find(win, lambda c: c.ControlTypeName == "SliderControl"
                                       and c.Name == "进度")
                    self._slider = slider
                if slider:
                    try:
                        rv = slider.GetRangeValuePattern()
                        if rv is not None:
                            u_pos_ms = int(round(rv.Value * 10))
                            if rv.Maximum and rv.Maximum > 0:
                                u_dur_ms = int(round(rv.Maximum * 10))
                    except Exception:
                        self._slider = None  # 句柄失效，下一拍重查
                # 进度条不可用时退回整秒文本
                if u_pos_ms is None:
                    tc = _bfs_find(win, lambda c: c.ControlTypeName == "TextControl"
                                   and TIME_RE.search(c.Name or ""))
                    if tc:
                        m = TIME_RE.search(tc.Name)
                        if m:
                            u_pos_ms = (int(m.group(1)) * 60 + int(m.group(2))) * 1000
                            u_dur_ms = (int(m.group(3)) * 60 + int(m.group(4))) * 1000
                btn = self._btn
                if btn is None:
                    btn = _bfs_find(win, lambda c: c.ControlTypeName == "ButtonControl"
                                    and c.Name in ("播放", "暂停"))
                    self._btn = btn
                if btn:
                    try:
                        u_playing = (btn.Name == "暂停")
                    except Exception:
                        self._btn = None  # 句柄失效，下一拍重查
            except Exception:
                pass

        # 1a) 全民K歌：滑块 ValuePattern 千分数 + 时间文本总时长，停滞判暂停
        if self._uia_value is not None and win:
            try:
                v = self._uia_value.read(win)
                if v is not None:
                    u_pos_ms = v["pos_ms"]
                    u_dur_ms = v["dur_ms"]
                    if v["playing"] is not None:
                        u_playing = v["playing"]
            except Exception:
                self._uia_value.reset()

        # 1b) 酷我：进度/时长/播放状态都来自回环音频匹配（独立线程，此处只取最新值）
        if self._audio is not None:
            a = self._audio.read()
            if a is not None:
                u_pos_ms = a["pos_ms"]
                u_dur_ms = a["dur_ms"]
                u_playing = a["playing"]

        # 2) GSMTC：QQ 必读；酷狗有窗口标题时跳过，避免拖慢切歌。
        #    但 UIA 进度读不到时（slider/text 都没命中）也兜底读一次 GSMTC：
        #    部分酷狗版本也会注册 SMTC 会话，能在 UIA 控件树未就绪时提供进度。
        g_title = g_artist = g_album = ""
        g_track_no = None
        g_playing = None
        g_session = False
        g_pos_ms = g_dur_ms = None
        need_gsmtc = (self.player["title_source"] == "gsmtc"
                      or not w_title
                      or (self.player["progress"] == "uia" and u_pos_ms is None))
        if need_gsmtc:
            (g_title, g_artist, g_playing, g_session,
             g_pos_ms, g_dur_ms, g_album, g_track_no) = self._read_gsmtc()
        if w_title and not g_title:
            g_title, g_artist = w_title, w_artist
        # 无歌手的播放器（全民K歌）用客户端日志补全真实歌手，再交给精确搜词；
        # 日志里歌名与当前标题不一致时不采纳，避免切歌瞬间串到上一首。
        if self._log_meta is not None and g_title and not g_artist:
            try:
                meta = self._log_meta.read(g_title)
                if meta:
                    g_artist = meta[1]
            except Exception:
                self._log_meta.reset()

        connected = win is not None or g_session
        playing = g_playing if g_playing is not None else (
            u_playing if u_playing is not None else self.playing)

        # 位置/时长：UIA 优先，其次 GSMTC timeline
        pos_ms = u_pos_ms if u_pos_ms is not None else g_pos_ms
        dur_ms = u_dur_ms if u_dur_ms is not None else g_dur_ms

        # 偶发异常值（单位错乱/控件切换）过滤，避免位置或时长变成离谱数字
        if pos_ms is not None and pos_ms < 0:
            pos_ms = None
        if dur_ms is not None and not (5000 <= dur_ms <= 24 * 3600 * 1000):
            dur_ms = None
        if pos_ms is not None and dur_ms and pos_ms > dur_ms + 5000:
            pos_ms = None

        need_fetch = False
        with self.lock:
            self.connected = connected
            if g_title:
                self.title = g_title
                self.artist = g_artist
            if dur_ms:
                self.duration_s = dur_ms / 1000.0
            if pos_ms is not None:
                new_pos = pos_ms / 1000.0
                # 位置真正变化时才刷新外推原点：酷狗进度条约 1 秒才跳一格，若每拍都
                # 刷新原点，两拍之间就会「锚点不动、只加时间差」，写出的位置忽高忽低
                # （控制台与浮窗都闪）。暂停时位置不变，但恢复播放要从当前时刻重新起算，
                # 故非播放态每拍都刷新。
                if (not playing or not self._uia_read_time
                        or abs(new_pos - self._uia_pos_s) > 0.001):
                    self._uia_read_time = time.monotonic()
                self._uia_pos_s = new_pos
            self.playing = playing

            # 歌曲身份：歌名 + 歌手 + 专辑 + 曲目号；同名歌曲（专辑版 / Live 版）
            # 靠专辑与曲目号区分，GSMTC 给不出时再用时长差兜底。
            # 只有歌名本身来自 GSMTC 时才带专辑/曲目号，避免窗口标题与
            # GSMTC 元数据来回切换导致身份抖动、误判切歌。
            key = _track_key(self.title, self.artist,
                             g_album if g_title else "",
                             g_track_no if g_title else None)
            same_track = bool(self._last_key) and key == self._last_key
            if not same_track and self._restored_base:
                # worker 重启恢复的快照不含专辑/曲目号：QQ / 汽水这类 GSMTC 播放器
                # 首拍会带上完整身份，先按「歌名 + 歌手」核对，确认同一首再升级身份，
                # 否则刚恢复的进度与歌词会被误判切歌而清空
                if _track_key(self.title, self.artist) == self._restored_base:
                    same_track = True
                    self._last_key = key
            if (same_track and self._last_duration and self.duration_s
                    and abs(self.duration_s - self._last_duration) > 3):
                same_track = False
            if self._restored_base and (g_title or not same_track):
                self._restored_base = None

            # 切歌：丢掉上一首的进度锚点与歌词，避免新歌沿用旧位置/旧歌词
            if self.title and self._last_key and not same_track:
                self._uia_pos_s = 0.0
                self._uia_read_time = time.monotonic()
                self._last_pos_s = 0.0
                self.lines = []
                self.lyric_status = "searching"

            # 首次识别 / 切歌 / 时长补齐但还没有歌词 → 触发搜歌词
            # （必须在 lock 外触发：_trigger_fetch 会再取 lock，普通 Lock 不可重入）
            dur_changed = bool(self.duration_s and self.duration_s != self._last_duration)
            if self.title and (not same_track or (dur_changed and not self.lines)):
                self._last_key = key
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

    def _fetch_lyrics(self, title, artist, duration_s, force=False):
        try:
            lines = self.provider.get(title, artist, duration_s,
                                      force_refresh=force, prefer=self.player_id)
            with self.lock:
                if self.title == title and self.artist == artist:
                    self.lines = lines
                    self.lyric_status = "ok" if lines else "none"
                    if not lines:
                        self.lyric_error = "未找到同步歌词"
        except Exception as e:
            with self.lock:
                # 与成功分支同样校验曲目身份：旧歌线程的异常不能覆盖新歌的搜索状态
                if self.title == title and self.artist == artist:
                    self.lyric_status = "none"
                    self.lyric_error = f"搜索失败: {e}"
