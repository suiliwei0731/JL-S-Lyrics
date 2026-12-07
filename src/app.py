# -*- coding: utf-8 -*-
"""
简流歌词工具（标准版）主程序
- 默认模式（无参数）：启动控制台窗口，歌词浮窗由控制台按「开启歌词窗口」按钮触发
- --overlay <parent_pid>：独立歌词浮窗进程（由控制台 subprocess 拉起），
  这样两个窗口的进程名不同，抖音直播伴侣才能分别捕获

两个窗口读同一份 state.json（播放器状态）和 config.json（UI 配置），松耦合。
"""
import os
import re
import sys
import json
import time
import ctypes
import threading
import subprocess
import atexit
from pathlib import Path
from ctypes import wintypes

from lyric_provider import parse_lrc
from app_paths import (
    IS_FROZEN, BUNDLE_DIR, PUBLIC_DIR, DATA_DIR,
    CONFIG_PATH, STATE_PATH, CMD_PATH, WORKER_LOG,
)
from players import PLAYERS

VERSION = "0.9.4"

# 窗口/任务栏图标：放在 public 下，源码运行与打包后都能直接读到
ICON_PATH = os.path.join(PUBLIC_DIR, "app.ico")


def _set_app_user_model_id(suffix):
    """让任务栏按独立应用显示图标，而不是归到 python.exe 名下。"""
    try:
        ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID(
            f"Jianliu.PersonalizedLyrics.{suffix}")
    except Exception:
        pass

# 控制台「歌词布局」下拉菜单：一个选项同时决定模式、对齐和行数
LAYOUT_MODES = {
    "parallel-left-1": ("parallel", "left", 1),
    "parallel-center-1": ("parallel", "center", 1),
    "parallel-right-1": ("parallel", "right", 1),
    "parallel-left-2": ("parallel", "left", 2),
    "fan-left-1": ("fan", "left", 1),
    "fan-right-1": ("fan", "right", 1),
    "letter-left-2": ("letter", "left", 2),
}

DEFAULTS = {
    "player": "kugou",
    "font_family": "SimHei", "cur_color": "#ffffff", "cur_size": 64,
    "other_color": "#9a9a9a", "other_size": 30,
    "align": "left", "triangle": True, "tri_size": 26, "line_gap": 14,
    "lyric_mode": "parallel",
    "prev_rows": 1, "next_rows": 1, "scroll_speed": 0.1, "offset_ms": 0,
    "bg_color": "#00ff00", "bg_mode": "green", "max_chars": 10,
    "click_through": False,
    "karaoke": False, "karaoke_color": "#ff4d4d",
    "karaoke_reveal": False, "vertical": False, "scroll_anim": True,
    "letter_rows": 2, "letter_offset": 200,
}


class _LOGFONTW(ctypes.Structure):
    _fields_ = [
        ("lfHeight", wintypes.LONG), ("lfWidth", wintypes.LONG),
        ("lfEscapement", wintypes.LONG), ("lfOrientation", wintypes.LONG),
        ("lfWeight", wintypes.LONG), ("lfItalic", ctypes.c_byte),
        ("lfUnderline", ctypes.c_byte), ("lfStrikeOut", ctypes.c_byte),
        ("lfCharSet", ctypes.c_byte), ("lfOutPrecision", ctypes.c_byte),
        ("lfClipPrecision", ctypes.c_byte), ("lfQuality", ctypes.c_byte),
        ("lfPitchAndFamily", ctypes.c_byte), ("lfFaceName", ctypes.c_wchar * 32),
    ]


def list_installed_fonts():
    families = set()
    FONTENUMPROC = ctypes.WINFUNCTYPE(
        ctypes.c_int, ctypes.POINTER(_LOGFONTW), ctypes.c_void_p,
        wintypes.DWORD, ctypes.c_void_p)

    def _cb(lf, tm, font_type, lparam):
        try:
            name = lf.contents.lfFaceName
            if name and not name.startswith('@'):
                families.add(name)
        except Exception:
            pass
        return 1

    hdc = ctypes.windll.user32.GetDC(0)
    try:
        lf = _LOGFONTW()
        lf.lfCharSet = 1
        ctypes.windll.gdi32.EnumFontFamiliesExW(
            hdc, ctypes.byref(lf), FONTENUMPROC(_cb), 0, 0)
    finally:
        ctypes.windll.user32.ReleaseDC(0, hdc)
    return sorted(families, key=str.lower)


class Api:
    STALE_TIMEOUT = 4.0

    def __init__(self):
        self.lock = threading.Lock()
        self.cfg = dict(DEFAULTS)
        self._migrated = False
        self._load_config()
        self._console_window = None
        self._overlay_window = None
        self._overlay_proc = None
        self._overlay_errf = None
        self.state_path = STATE_PATH
        self.cmd_path = CMD_PATH
        self._last_state = {}
        self._worker = None
        self._worker_lock = threading.Lock()
        self._spawn_worker()
        threading.Thread(target=self._watchdog, daemon=True).start()
        atexit.register(self._kill_worker)
        if self._migrated or not os.path.exists(CONFIG_PATH):
            self._save_config()

    def _load_config(self):
        path = CONFIG_PATH
        if not os.path.exists(path):
            legacy = os.path.join(BUNDLE_DIR, "config.json")
            path = legacy if os.path.exists(legacy) else None
        if not path:
            return
        try:
            with open(path, "r", encoding="utf-8") as f:
                saved = json.load(f)
            self.cfg.update({k: saved[k] for k in DEFAULTS if k in saved})
            # 旧版把「KTV逐字」当作一种皮肤；现在拆成独立开关
            if saved.get("skin") == "karaoke":
                if "karaoke" not in saved:
                    self.cfg["karaoke"] = True
                self._migrated = True
            # 无效的播放器 id（如已移除的网易云）回退默认播放器（酷狗）并回写配置
            if self.cfg.get("player") not in {p["id"] for p in PLAYERS}:
                self.cfg["player"] = "kugou"
                self._migrated = True
            if "font_family" not in saved:
                legacy_font = saved.get("cur_font_family") or saved.get("other_font_family")
                if legacy_font:
                    self.cfg["font_family"] = legacy_font
            # 单行字数不再允许“无限”，统一收敛到 6–24
            try:
                self.cfg["max_chars"] = max(6, min(24, int(self.cfg.get("max_chars", 10))))
            except Exception:
                self.cfg["max_chars"] = 10
        except Exception:
            pass

    def _save_config(self):
        try:
            with self.lock:
                data = dict(self.cfg)
            # 原子写：浮窗进程会 100ms 轮询这份配置，直接覆盖会让它偶发读到
            # 半截 JSON 而回退默认值，表现为歌词颜色/字号/折行闪烁。
            tmp = str(CONFIG_PATH) + ".tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(data, f, ensure_ascii=False, indent=2)
                f.flush()
                os.fsync(f.fileno())
            # Windows 上浮窗正在读 CONFIG_PATH 时 os.replace 会短暂 PermissionError，
            # 重试到读取结束即可，避免配置写不进去或留下临时文件。
            for _ in range(10):
                try:
                    os.replace(tmp, CONFIG_PATH)
                    break
                except PermissionError:
                    time.sleep(0.02)
            else:
                try:
                    os.remove(tmp)
                except Exception:
                    pass
        except Exception:
            pass

    def _set(self, key, value):
        with self.lock:
            self.cfg[key] = value
        self._save_config()
        return "ok"

    def get_state(self):
        snap = self._read_state()
        with self.lock:
            cfg = dict(self.cfg)
        out = dict(cfg)
        out.update(snap)
        # 播放器以配置为准：切换 worker 前的旧快照可能还带着上一个播放器
        out["player"] = cfg.get("player", "kugou")
        # 信笺或双行时上下句固定为 0
        if out.get("lyric_mode") == "letter" or int(out.get("letter_rows", 2)) == 2:
            out["prev_rows"] = 0
            out["next_rows"] = 0
        out["overlay_open"] = (self._overlay_proc is not None and self._overlay_proc.poll() is None)
        out["version"] = VERSION
        return json.dumps(out, ensure_ascii=False)

    def _read_state(self):
        try:
            with open(self.state_path, "r", encoding="utf-8") as f:
                snap = json.load(f)
            self._last_state = snap
            return snap
        except Exception:
            return dict(self._last_state)

    def get_fonts(self):
        try:
            return json.dumps(list_installed_fonts(), ensure_ascii=False)
        except Exception:
            return "[]"

    def set_player(self, pid):
        """切换播放器：写配置并重启采集进程，清空旧状态避免串台。"""
        if pid not in {p["id"] for p in PLAYERS}:
            return "ok"
        with self.lock:
            if self.cfg.get("player") == pid:
                return "ok"
            self.cfg["player"] = pid
        self._save_config()
        # 先停掉旧播放器的采集进程，再清状态，避免它在清空后又写回旧歌名
        self._kill_worker()
        self._last_state = {}
        try:
            with open(self.state_path, "w", encoding="utf-8") as f:
                json.dump({}, f)
        except Exception:
            pass
        self._spawn_worker()
        return "ok"

    def set_font(self, v): return self._set("font_family", v)
    def set_cur_color(self, v): return self._set("cur_color", v)
    def set_cur_size(self, v): return self._set("cur_size", max(16, min(160, int(v))))
    def set_other_color(self, v): return self._set("other_color", v)
    def set_other_size(self, v): return self._set("other_size", max(12, min(96, int(v))))
    def set_align(self, a):
        if a in ("left", "center", "right"): return self._set("align", a)
        return "ok"
    def set_lyric_mode(self, m):
        if m in ("parallel", "fan", "letter"):
            self._set("lyric_mode", m)
            # 信笺模式只显示当前句：已播/预备行固定为 0
            if m == "letter":
                self._set("prev_rows", 0)
                self._set("next_rows", 0)
        return "ok"
    def set_triangle(self, on): return self._set("triangle", bool(on))
    def set_tri_size(self, v): return self._set("tri_size", max(8, min(60, int(v))))
    def set_line_gap(self, v): return self._set("line_gap", max(0, min(100, int(v))))
    def set_prev_rows(self, v):
        if self.cfg.get("lyric_mode") == "letter" or int(self.cfg.get("letter_rows", 2)) == 2:
            return "ok"
        return self._set("prev_rows", max(0, min(5, int(v))))
    def set_next_rows(self, v):
        if self.cfg.get("lyric_mode") == "letter" or int(self.cfg.get("letter_rows", 2)) == 2:
            return "ok"
        return self._set("next_rows", max(0, min(5, int(v))))
    def set_scroll_speed(self, v): return self._set("scroll_speed", max(0.1, min(1.5, float(v))))
    def set_sync_offset(self, v): return self._set("offset_ms", max(-3000, min(3000, int(v))))
    def set_bg_color(self, v):
        v = str(v or "")
        if re.match(r'^#[0-9a-fA-F]{6}$', v):
            return self._set("bg_color", v)
        return "ok"
    def set_bg_mode(self, mode):
        mode = "transparent" if mode == "transparent" else "green"
        return self._set("bg_mode", mode)
    def set_max_chars(self, v):
        return self._set("max_chars", max(6, min(24, int(v))))
    def set_click_through(self, on):
        return self._set("click_through", bool(on))
    def set_karaoke(self, on):
        self._set("karaoke", bool(on))
        if on: self._set("karaoke_reveal", False)   # 扫光与跳动互斥
        return "ok"
    def set_karaoke_reveal(self, on):
        self._set("karaoke_reveal", bool(on))
        if on: self._set("karaoke", False)
        return "ok"
    def set_vertical(self, on): return self._set("vertical", bool(on))
    def set_scroll_anim(self, on): return self._set("scroll_anim", bool(on))
    def set_letter_rows(self, v):
        rows = 2 if int(v) == 2 else 1
        # 双行时上下句必须为 0（各模式通用）
        if rows == 2:
            self._set("prev_rows", 0)
            self._set("next_rows", 0)
        return self._set("letter_rows", rows)
    def set_letter_offset(self, v): return self._set("letter_offset", max(0, min(600, int(v))))
    def set_layout_mode(self, v):
        m = LAYOUT_MODES.get(str(v))
        if not m:
            return "ok"
        mode, align, rows = m
        self._set("lyric_mode", mode)
        self._set("align", align)
        self._set("letter_rows", rows)
        # 双行 / 信笺固定只看当前句对，已播/预备行置 0
        if rows == 2 or mode == "letter":
            self._set("prev_rows", 0)
            self._set("next_rows", 0)
        return "ok"
    def set_karaoke_color(self, v):
        v = str(v or "")
        if re.match(r'^#[0-9a-fA-F]{6}$', v):
            return self._set("karaoke_color", v)
        return "ok"

    def minimize_console(self):
        w = self._console_window
        if w is not None:
            try:
                w.minimize()
            except Exception:
                pass
        return "ok"

    def close_console(self):
        w = self._console_window
        if w is not None:
            try:
                w.destroy()
            except Exception:
                pass
        return "ok"

    def start_overlay(self):
        if self._overlay_proc is not None and self._overlay_proc.poll() is None:
            return "ok"
        try:
            if IS_FROZEN:
                overlay_exe = os.path.join(os.path.dirname(sys.executable), '简流个性化歌词窗口.exe')
                target = overlay_exe if os.path.exists(overlay_exe) else sys.executable
                args = [target, '--overlay', str(os.getpid())]
            else:
                args = [sys.executable, os.path.join(BUNDLE_DIR, 'app.py'),
                        '--overlay', str(os.getpid())]
            errf = open(WORKER_LOG.replace('worker.err.log', 'overlay.err.log'), 'a', encoding='utf-8')
            self._overlay_errf = errf
            self._overlay_proc = subprocess.Popen(
                args, cwd=DATA_DIR,
                stdout=subprocess.DEVNULL, stderr=errf,
            )
            print(f"[overlay] spawned pid={self._overlay_proc.pid}", flush=True)
        except Exception as e:
            print(f"[overlay] SPAWN FAILED: {e!r}", flush=True)
            self._overlay_proc = None
            if self._overlay_errf:
                try: self._overlay_errf.close()
                except Exception: pass
                self._overlay_errf = None
            return f"err:{e}"
        return "ok"

    def stop_overlay(self):
        p = self._overlay_proc
        if p is not None:
            try:
                if p.poll() is None:
                    p.kill()
            except Exception:
                pass
        self._overlay_proc = None
        if self._overlay_errf:
            try: self._overlay_errf.close()
            except Exception: pass
            self._overlay_errf = None
        return "ok"

    def refresh_lyrics(self):
        self._send_cmd({"action": "refresh"})
        return "ok"

    def import_lrc(self):
        if not self._console_window:
            return "no window"
        import webview
        try:
            result = self._console_window.create_file_dialog(
                webview.OPEN_DIALOG,
                file_types=("LRC 歌词文件 (*.lrc)", "文本文件 (*.txt)", "所有文件 (*.*)"),
            )
            if not result:
                return "cancelled"
            path = result[0]
            with open(path, "r", encoding="utf-8", errors="ignore") as f:
                text = f.read()
            lines = parse_lrc(text)
            self._send_cmd({"action": "set_lines", "lines": lines})
            return f"ok:{len(lines)}"
        except Exception as e:
            return f"error:{e}"

    def _send_cmd(self, cmd):
        try:
            tmp = self.cmd_path + ".tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(cmd, f, ensure_ascii=False)
            os.replace(tmp, self.cmd_path)
        except Exception:
            pass

    def _spawn_worker(self):
        with self._worker_lock:
            self._kill_worker()
            errf = None
            try:
                errf = open(WORKER_LOG, "ab")
                if IS_FROZEN:
                    args = [sys.executable, "--worker", str(os.getpid())]
                else:
                    args = [sys.executable, os.path.join(BUNDLE_DIR, "state_worker.py"),
                            str(os.getpid())]
                self._worker = subprocess.Popen(
                    args, cwd=DATA_DIR,
                    stdout=subprocess.DEVNULL, stderr=errf,
                )
                print(f"[watchdog] spawned worker pid={self._worker.pid}", flush=True)
            except Exception as e:
                print(f"[watchdog] SPAWN FAILED: {e!r}", flush=True)
                self._worker = None
            finally:
                # 子进程已复制句柄，父进程这份可以关掉，避免反复重启时句柄泄漏
                if errf is not None:
                    try:
                        errf.close()
                    except Exception:
                        pass

    def _kill_worker(self):
        if self._worker is not None:
            try:
                if self._worker.poll() is None:
                    self._worker.kill()
                    self._worker.wait(timeout=2)
            except Exception:
                pass
            self._worker = None

    def _watchdog(self):
        while True:
            time.sleep(1.0)
            need_restart = False
            with self._worker_lock:
                w = self._worker
            if w is None or w.poll() is not None:
                need_restart = True
            else:
                try:
                    if time.time() - os.path.getmtime(self.state_path) > self.STALE_TIMEOUT:
                        need_restart = True
                except OSError:
                    pass
            if need_restart:
                print(f"[watchdog] respawn needed (worker={'None' if w is None else w.poll()})", flush=True)
                self._spawn_worker()


def main():
    _set_app_user_model_id("Console")
    import webview

    api = Api()
    console_url = Path(os.path.join(PUBLIC_DIR, "console.html")).as_uri()

    console = webview.create_window(
        "简流个性化歌词控制台", console_url,
        width=1120, height=900,
        frameless=True, easy_drag=False, resizable=False,
        js_api=api,
    )
    api._console_window = console

    def _on_console_closing():
        threading.Thread(target=api.stop_overlay, daemon=True).start()

    console.events.closing += _on_console_closing
    webview.start(icon=ICON_PATH if os.path.isfile(ICON_PATH) else None)


class OverlayApi:
    def __init__(self):
        self._window = None
        self._last_w = 900  # 未指定宽度时沿用上次宽度（窗口不可手动缩放）
        self._last_h = 300
        self._ct_applied = None  # 当前已应用的鼠标模式（None=尚未确定）
        self._cfg = dict(DEFAULTS)  # 缓存最后一次成功读取的配置
        self._state = {}  # 缓存最后一次成功读取的播放状态

    def get_state(self):
        out = {}
        try:
            with open(CONFIG_PATH, "r", encoding="utf-8") as f:
                self._cfg = json.load(f)
        except Exception:
            pass  # 读取失败时沿用上次配置，不能回退默认值造成闪烁
        out.update(self._cfg)
        if out.get("lyric_mode") == "letter" or int(out.get("letter_rows", 2)) == 2:
            out["prev_rows"] = 0
            out["next_rows"] = 0
        try:
            with open(STATE_PATH, "r", encoding="utf-8") as f:
                self._state = json.load(f)
        except Exception:
            pass  # 读取失败沿用上次播放状态，避免歌词整屏闪一下
        out.update(self._state)
        # 控制台切换鼠标模式后，这里轮询到配置变化就在 UI 线程重新应用
        try:
            ct = bool(out.get("click_through"))
            if self._ct_applied is None:
                self._ct_applied = ct
            elif ct != self._ct_applied:
                self._ct_applied = ct
                self._switch_mode(ct)
        except Exception:
            pass
        out["overlay_open"] = True
        out["version"] = VERSION
        return json.dumps(out, ensure_ascii=False)

    def _switch_mode(self, click_through):
        try:
            from System import Action
            self._window.native.BeginInvoke(
                Action(lambda: self._do_switch_mode(click_through)))
        except Exception:
            pass

    def _do_switch_mode(self, click_through):
        try:
            _apply_overlay_mode(self._window, click_through)
            # 切换 TransparencyKey 会重建窗口句柄，需要重新 Show 一次
            self._window.native.Show()
            # 重建句柄后尺寸可能回到默认值，恢复成歌词页算好的大小，
            # 否则窗口会变矮、下面几行歌词被裁掉
            self._window.resize(self._last_w, self._last_h)
        except Exception:
            import sys as _sys, traceback
            traceback.print_exc(file=_sys.stderr)

    def set_overlay_size(self, w, h):
        try:
            h = max(50, min(1200, int(round(float(h)))))
            if w:
                self._last_w = max(120, min(2000, int(round(float(w)))))
            self._last_h = h
            if self._window is None:
                return "ok"
            self._apply_overlay_size(h)
        except Exception:
            pass
        return "ok"

    def _apply_overlay_size(self, h):
        """改高度时保持窗口垂直中心不动。

        只用 resize 会以左上角为锚点，歌词行数变多时窗口只向下长，
        当前行在屏幕上不断往下漂；这里把高度差的一半补到上方，
        让窗口向上下同时扩展，当前行始终停在原位置附近。
        """
        win = self._window
        form = win.native
        if form is None:
            return
        import clr  # noqa: F401  (确保 .NET 运行时已加载)
        import System.Windows.Forms as WinForms

        scale = form._scale or 1
        width = int(round(self._last_w * scale))
        height = int(round(h * scale))
        left = form.Left
        top = form.Top - (height - form.Height) // 2
        area = WinForms.Screen.FromHandle(form.Handle).WorkingArea
        top = max(area.Top, min(top, area.Bottom - height))
        # SWP_NOZORDER 保持层级、SWP_NOACTIVATE 不抢焦点：更新尺寸时不打扰其他窗口
        ctypes.windll.user32.SetWindowPos(
            form.Handle.ToInt32(), None, left, top, width, height, 0x0014)


# ========= 无边框浮窗：透明 + 鼠标模式 =========
# pywebview 的 transparent=True 只把 WebView2 背景设为透明，
# WinForms 窗体自身的 BackColor 仍是默认的「控件灰」，透明区域就透出灰色。
#
# 两种鼠标模式对应两种透明实现：
#   · 移动模式（click_through=False）：DWM 玻璃透明
#       窗体 BackColor=Black + DwmExtendFrameIntoClientArea(-1)。
#       窗口不是分层窗口，透明区域仍能接收鼠标，浮窗任意位置都能拖动。
#   · 穿透模式（click_through=True）：WinForms TransparencyKey 抠色
#       透明区域鼠标穿透，点击会落到下方窗口，浮窗不遮挡操作（此模式不能拖动）。
#
# 模式可运行时切换：OverlayApi 轮询配置发现变化后，在 UI 线程重新应用。

class _MARGINS(ctypes.Structure):
    _fields_ = [("cxLeftWidth", ctypes.c_int), ("cxRightWidth", ctypes.c_int),
                ("cyTopHeight", ctypes.c_int), ("cyBottomHeight", ctypes.c_int)]


def _find_webview(parent):
    try:
        for c in parent.Controls:
            try: tname = c.GetType().FullName
            except Exception: tname = ''
            if tname == 'Microsoft.Web.WebView2.WinForms.WebView2':
                return c
            found = _find_webview(c)
            if found:
                return found
    except Exception:
        pass
    return None


def _apply_overlay_mode(win, click_through):
    """在 UI 线程设置浮窗的透明/鼠标模式（不负责 Show）。"""
    import clr  # noqa: F401  (确保 .NET 运行时已加载)
    import System.Windows.Forms as WinForms
    from System.Drawing import Color

    form = win.native
    if form is None:
        return False
    form.SetStyle(WinForms.ControlStyles.SupportsTransparentBackColor, True)
    if click_through:
        # 抠色透明：透明区域鼠标穿透
        form.TransparencyKey = Color.Black
        form.BackColor = Color.Black
    else:
        # DWM 玻璃透明：窗口可正常接收鼠标拖动
        form.TransparencyKey = Color.Empty
        form.BackColor = Color.Black
        margins = _MARGINS(-1, -1, -1, -1)
        ctypes.windll.dwmapi.DwmExtendFrameIntoClientArea(
            form.Handle.ToInt32(), ctypes.byref(margins))

    wv = _find_webview(form)
    if wv is not None:
        wv.DefaultBackgroundColor = Color.Transparent
    return True


def _enable_true_transparency(win, click_through=False):
    def _apply():
        try:
            _apply_overlay_mode(win, click_through)
        except Exception:
            import sys as _sys, traceback
            traceback.print_exc(file=_sys.stderr)

    # before_show 在窗体第一次 Show 之前触发，此时原生窗口已创建
    win.events.before_show += _apply


def run_overlay(parent_pid=None):
    _set_app_user_model_id("Overlay")
    import webview
    import faulthandler

    _err_path = WORKER_LOG.replace('worker.err.log', 'overlay.err.log')
    try:
        _errf = open(_err_path, 'a', encoding='utf-8')
        faulthandler.enable(_errf, all_threads=True)
        faulthandler.signal_num = 0
    except Exception:
        pass

    def _parent_guard():
        if not parent_pid:
            return
        ppid = int(parent_pid)
        kernel32 = ctypes.windll.kernel32
        while True:
            time.sleep(2.0)
            h = kernel32.OpenProcess(0x0400, False, ppid)
            if not h:
                break
            code = ctypes.c_ulong()
            kernel32.GetExitCodeProcess(h, ctypes.byref(code))
            kernel32.CloseHandle(h)
            if code.value != 259:
                break
        os._exit(0)

    threading.Thread(target=_parent_guard, daemon=True).start()

    click_through = False
    try:
        with open(CONFIG_PATH, "r", encoding="utf-8") as f:
            click_through = bool(json.load(f).get("click_through"))
    except Exception:
        click_through = bool(DEFAULTS.get("click_through"))

    api = OverlayApi()
    api._ct_applied = click_through
    url = Path(os.path.join(PUBLIC_DIR, "overlay.html")).as_uri()

    win = webview.create_window(
        "简流个性化歌词窗口", url,
        width=900, height=300, x=80, y=380,
        frameless=True, transparent=True, easy_drag=True,
        # 不置顶：允许被其他窗口遮挡，避免挡住主播的其他软件操作
        resizable=False, on_top=False, js_api=api,
    )
    api._window = win

    _enable_true_transparency(win, click_through)

    webview.start(icon=ICON_PATH if os.path.isfile(ICON_PATH) else None)


def run_worker():
    from state_worker import main as worker_main
    worker_main()


if __name__ == "__main__":
    if "--worker" in sys.argv:
        run_worker()
    elif "--overlay" in sys.argv:
        parent_pid = None
        try:
            idx = sys.argv.index("--overlay")
            if idx + 1 < len(sys.argv):
                parent_pid = sys.argv[idx + 1]
        except ValueError:
            pass
        run_overlay(parent_pid)
    else:
        main()
