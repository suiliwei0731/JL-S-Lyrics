# -*- coding: utf-8 -*-
"""
抖音直播伴侣-个性化歌唱（酷狗版）主程序
- 默认模式（无参数）：启动控制台窗口，歌词浮窗由控制台按「开启歌词窗口」按钮触发
- --overlay <parent_pid>：独立歌词浮窗进程（由控制台 subprocess 拉起），
  这样两个窗口的进程名不同，抖音直播伴侣才能分别捕获

两个窗口读同一份 state.json（酷狗状态）和 config.json（UI 配置），松耦合。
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

VERSION = "1.0.0"

# 皮肤预设：只给颜色组合，字体/字号由用户独立调整
SKINS = [
    {"id": "default", "name": "简约白",  "cur_color": "#ffffff", "other_color": "#9a9a9a"},
    {"id": "gold",    "name": "金色",    "cur_color": "#ffd84d", "other_color": "#8a7a3a"},
    {"id": "cyan",    "name": "青色",    "cur_color": "#5fe0ff", "other_color": "#3a7a8a"},
    {"id": "pink",    "name": "粉色",    "cur_color": "#ff8fc7", "other_color": "#8a5a6a"},
    {"id": "green",   "name": "绿色",    "cur_color": "#7dff9b", "other_color": "#3a8a4a"},
    {"id": "karaoke", "name": "KTV逐字", "cur_color": "#ffffff", "other_color": "#888888"},
]

DEFAULTS = {
    "skin": "default",
    "font_family": "SimHei", "cur_color": "#ffffff", "cur_size": 64,
    "other_color": "#9a9a9a", "other_size": 30,
    "align": "left", "triangle": True, "tri_size": 26, "line_gap": 14,
    "prev_rows": 1, "next_rows": 1, "scroll_speed": 0.1, "offset_ms": 0,
    "bg_color": "#00ff00", "bg_mode": "green", "max_chars": 10,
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
    """用 GDI 枚举系统已安装字体族（含用户自行安装的字体）。"""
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
        lf.lfCharSet = 1  # DEFAULT_CHARSET，枚举所有字符集的字体
        ctypes.windll.gdi32.EnumFontFamiliesExW(
            hdc, ctypes.byref(lf), FONTENUMPROC(_cb), 0, 0)
    finally:
        ctypes.windll.user32.ReleaseDC(0, hdc)
    return sorted(families, key=str.lower)


class Api:
    # 子进程 state.json 超过此秒数未更新 → 判定卡死，杀掉重启
    STALE_TIMEOUT = 4.0

    def __init__(self):
        self.lock = threading.Lock()
        self.cfg = dict(DEFAULTS)
        self._load_config()
        self._console_window = None  # main 里注入
        self._overlay_window = None  # 保留（已由 _overlay_proc 取代，供 set_overlay_size 兜底）
        self._overlay_proc = None    # 独立浮窗子进程
        self._overlay_errf = None    # 浮窗 stderr 日志句柄（stop_overlay 时关闭）
        # 酷狗状态采集放在独立子进程：UIA 的 COM 调用偶发永久阻塞并持 GIL，
        # 同进程会冻住 UI；子进程卡死由看门狗杀进程重启，主 UI 不受影响。
        self.state_path = STATE_PATH
        self.cmd_path = CMD_PATH
        self._last_state = {}      # 最近一次读到的快照（兜底）
        self._worker = None
        self._worker_lock = threading.Lock()
        self._last_worker_check = 0.0
        self._spawn_worker()
        threading.Thread(target=self._watchdog, daemon=True).start()
        atexit.register(self._kill_worker)
        if not os.path.exists(CONFIG_PATH):
            self._save_config()

    # ---------- 配置持久化 ----------
    def _load_config(self):
        path = CONFIG_PATH
        if not os.path.exists(path):
            # 兼容源码运行：沿用项目目录下的旧配置，首次启动后写入用户数据目录
            legacy = os.path.join(BUNDLE_DIR, "config.json")
            path = legacy if os.path.exists(legacy) else None
        if not path:
            return
        try:
            with open(path, "r", encoding="utf-8") as f:
                saved = json.load(f)
            self.cfg.update({k: saved[k] for k in DEFAULTS if k in saved})
            # 旧版分别保存了当前行/上下行字体，统一成一个字体
            if "font_family" not in saved:
                legacy_font = saved.get("cur_font_family") or saved.get("other_font_family")
                if legacy_font:
                    self.cfg["font_family"] = legacy_font
        except Exception:
            pass

    def _save_config(self):
        try:
            with self.lock:
                data = dict(self.cfg)
            with open(CONFIG_PATH, "w", encoding="utf-8") as f:
                json.dump(data, f, ensure_ascii=False, indent=2)
        except Exception:
            pass

    def _set(self, key, value):
        with self.lock:
            self.cfg[key] = value
        self._save_config()
        return "ok"

    # ---------- 状态聚合 ----------
    def get_state(self):
        self._check_worker()
        snap = self._read_state()
        with self.lock:
            cfg = dict(self.cfg)
        out = dict(cfg)
        out.update(snap)
        out["overlay_open"] = (self._overlay_proc is not None and self._overlay_proc.poll() is None)
        out["version"] = VERSION
        return json.dumps(out, ensure_ascii=False)

    def _read_state(self):
        """读子进程写的 state.json；读不到则返回上次快照兜底。"""
        try:
            with open(self.state_path, "r", encoding="utf-8") as f:
                snap = json.load(f)
            self._last_state = snap
            return snap
        except Exception:
            return dict(self._last_state)

    def _check_worker(self):
        """搭在 JS 桥调用上的 worker 健康检查（后台线程会被 webview 消息循环饿 GIL）。"""
        now = time.time()
        if now - self._last_worker_check < 1.0:
            return
        self._last_worker_check = now
        need = False
        with self._worker_lock:
            w = self._worker
        if w is None or w.poll() is not None:
            need = True
        else:
            try:
                if now - os.path.getmtime(self.state_path) > self.STALE_TIMEOUT:
                    need = True
            except OSError:
                pass
        if need:
            print("[check] respawn worker", flush=True)
            self._spawn_worker()

    def get_skins(self):
        return json.dumps(SKINS, ensure_ascii=False)

    def get_fonts(self):
        """返回系统已安装字体族列表（控制台下拉框用）。"""
        try:
            return json.dumps(list_installed_fonts(), ensure_ascii=False)
        except Exception:
            return "[]"

    def set_skin(self, name):
        with self.lock:
            self.cfg["skin"] = name
            sk = next((s for s in SKINS if s["id"] == name), None)
            if sk:
                self.cfg["cur_color"] = sk["cur_color"]
                self.cfg["other_color"] = sk["other_color"]
        self._save_config()
        return "ok"

    # —— 字体（全窗口共用） ——
    def set_font(self, v): return self._set("font_family", v)

    # —— 当前行 ——
    def set_cur_color(self, v): return self._set("cur_color", v)
    def set_cur_size(self, v): return self._set("cur_size", max(16, min(160, int(v))))

    # —— 上下行 ——
    def set_other_color(self, v): return self._set("other_color", v)
    def set_other_size(self, v): return self._set("other_size", max(12, min(96, int(v))))

    # —— 布局 ——
    def set_align(self, a):
        if a in ("left", "center", "right"): return self._set("align", a)
        return "ok"
    def set_triangle(self, on): return self._set("triangle", bool(on))
    def set_tri_size(self, v): return self._set("tri_size", max(8, min(60, int(v))))
    def set_line_gap(self, v): return self._set("line_gap", max(0, min(60, int(v))))
    def set_prev_rows(self, v): return self._set("prev_rows", max(0, min(5, int(v))))
    def set_next_rows(self, v): return self._set("next_rows", max(0, min(5, int(v))))
    def set_scroll_speed(self, v): return self._set("scroll_speed", max(0.1, min(1.5, float(v))))
    def set_sync_offset(self, v): return self._set("offset_ms", max(-3000, min(3000, int(v))))
    def set_bg_color(self, v):
        v = str(v or "")
        if re.match(r'^#[0-9a-fA-F]{6}$', v):
            return self._set("bg_color", v)
        return "ok"

    def set_bg_mode(self, mode):
        """green=绿幕抠像；transparent=窗口本身镂空（免绿幕）。切换逻辑由 overlay.html JS 读 config.json 处理。"""
        mode = "transparent" if mode == "transparent" else "green"
        return self._set("bg_mode", mode)

    def set_max_chars(self, v):
        """单行最大字数：0=不限制；超出自动折行，仅影响显示不影响时间。"""
        return self._set("max_chars", max(0, min(80, int(v))))

    def set_overlay_size(self, w, h):
        """浮窗尺寸由 overlay 进程自己管，主进程不再处理。保留空方法兼容旧 JS 桥。"""
        return "ok"

    # —— 歌词窗口开关（由控制台控制，bat 只启动控制台）——
    def start_overlay(self):
        """用独立子进程跑歌词浮窗，这样 exe 名不同，直播伴侣能分别捕获两个窗口。"""
        if self._overlay_proc is not None and self._overlay_proc.poll() is None:
            return "ok"
        try:
            if IS_FROZEN:
                exe = sys.executable
                # 打包后主 exe 可能被命名为 DouyinLiveSing-Kugou-Overlay.exe（专门用于浮窗）
                # 先尝试同目录下的 Overlay 副本；没有就用当前 exe + --overlay
                # 不管哪个 exe，都必须传 --overlay 参数，否则会走默认 main() 开控制台！
                overlay_exe = exe.replace('.exe', '-Overlay.exe')
                target = overlay_exe if os.path.exists(overlay_exe) else exe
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

    # —— 歌词管理 ——
    def refresh_lyrics(self):
        self._send_cmd({"action": "refresh"})
        return "ok"

    def import_lrc(self):
        """打开文件对话框，手动导入 LRC 歌词（兜底）。"""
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

    # ---------- 子进程管理 ----------
    def _send_cmd(self, cmd):
        """给子进程下发命令（写 cmd.json，原子写）。"""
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
            try:
                errf = open(WORKER_LOG, "ab")
                if IS_FROZEN:
                    # 打包后没有独立解释器，复用当前 exe 以 --worker 模式启动采集子进程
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

    def _kill_worker(self):
        if self._worker is not None:
            try:
                if self._worker.poll() is None:
                    self._worker.kill()
            except Exception:
                pass
            self._worker = None

    def _watchdog(self):
        """监控 state.json 新鲜度与子进程存活；卡死则杀进程重启。"""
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
                    pass  # state.json 尚未生成，给子进程启动时间
            if need_restart:
                print(f"[watchdog] respawn needed (worker={'None' if w is None else w.poll()})", flush=True)
                self._spawn_worker()


def main():
    import webview

    api = Api()
    console_url = Path(os.path.join(PUBLIC_DIR, "console.html")).as_uri()

    # 只创建控制台；歌词浮窗由控制台的“开启歌词窗口”按钮创建
    console = webview.create_window(
        "抖音直播伴侣-个性化歌唱（酷狗版）", console_url,
        width=460, height=780, x=30, y=30,
        resizable=True, js_api=api,
    )
    api._console_window = console

    def _on_console_closing():
        # 放到后台线程销毁浮窗，避免在窗体关闭回调里同线程操作导致销毁失败残留
        threading.Thread(target=api.stop_overlay, daemon=True).start()

    console.events.closing += _on_console_closing
    webview.start()


class OverlayApi:
    """独立浮窗进程的 JS ↔ Python 桥：只读 state.json + config.json，自己负责 resize。"""

    def __init__(self):
        self._window = None  # 由 run_overlay 注入

    def get_state(self):
        """返回 config + state 合并后的 JSON（与主进程 get_state 格式一致）。"""
        out = {}
        try:
            with open(CONFIG_PATH, "r", encoding="utf-8") as f:
                out.update(json.load(f))
        except Exception:
            out.update(DEFAULTS)
        try:
            with open(STATE_PATH, "r", encoding="utf-8") as f:
                out.update(json.load(f))
        except Exception:
            pass
        out["overlay_open"] = True
        out["version"] = VERSION
        return json.dumps(out, ensure_ascii=False)

    def set_overlay_size(self, w, h):
        """浮窗尺寸自适应（JS 从歌词行数推导出后调自身大小）。"""
        try:
            h = max(50, min(1200, int(round(float(h)))))
            if self._window is None:
                return "ok"
            cw = self._window.width
            if w:
                cw = max(120, min(2000, int(round(float(w)))))
            self._window.resize(cw, h)
        except Exception:
            pass
        return "ok"


def run_overlay(parent_pid=None):
    """
    独立浮窗进程入口。
    - 创建无边框透明置顶窗口
    - 父进程 PID 存在时周期性检测，父进程退出则自杀（防止控制台关了浮窗残留）
    """
    import webview
    import faulthandler

    # 把 native crash 也打到 overlay.err.log 里
    _err_path = WORKER_LOG.replace('worker.err.log', 'overlay.err.log')
    try:
        _errf = open(_err_path, 'a', encoding='utf-8')
        faulthandler.enable(_errf, all_threads=True)
        faulthandler.signal_num = 0  # 不注册信号处理器（Windows 不支持）
    except Exception:
        pass

    # 父进程存活检测（每 2 秒查一次，用 Windows API）
    def _parent_guard():
        if not parent_pid:
            return
        ppid = int(parent_pid)
        kernel32 = ctypes.windll.kernel32
        while True:
            time.sleep(2.0)
            h = kernel32.OpenProcess(0x0400, False, ppid)  # PROCESS_QUERY_INFORMATION（查询退出码必需）
            if not h:
                break
            code = ctypes.c_ulong()
            kernel32.GetExitCodeProcess(h, ctypes.byref(code))
            kernel32.CloseHandle(h)
            if code.value != 259:  # STILL_ACTIVE
                break
        os._exit(0)

    threading.Thread(target=_parent_guard, daemon=True).start()

    api = OverlayApi()
    url = Path(os.path.join(PUBLIC_DIR, "overlay.html")).as_uri()

    win = webview.create_window(
        "个性化歌唱 · 歌词浮窗", url,
        width=1024, height=320, x=80, y=380,
        frameless=True, transparent=True, easy_drag=True,
        resizable=True, on_top=True, js_api=api,
    )
    api._window = win
    webview.start()


def run_worker():
    """采集子进程入口（开发模式与打包模式共用）。"""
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
