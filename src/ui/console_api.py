# -*- coding: utf-8 -*-
"""控制台 JS Api：配置读写、播放器切换、worker 看门狗、浮窗拉起。"""
import atexit
import json
import logging
import os
import subprocess
import sys
import threading
import time

from app_paths import (
    BUNDLE_DIR,
    CMD_PATH,
    CONFIG_PATH,
    DATA_DIR,
    IS_FROZEN,
    STATE_PATH,
    WORKER_LOG,
)
from players import PLAYERS

from core import config, ipc
from core.config import DEFAULTS
from ui import screen_pick
from ui.window import drag_window_loop, list_installed_fonts, window_handle
from _version import VERSION

logger = logging.getLogger("app")

# 控制台「歌词布局」下拉菜单：一个选项同时决定模式、对齐和行数
LAYOUT_MODES = {
    "parallel-left-1": ("parallel", "left", 1),
    "parallel-center-1": ("parallel", "center", 1),
    "parallel-right-1": ("parallel", "right", 1),
    "fan-left-1": ("fan", "left", 1),
    "fan-right-1": ("fan", "right", 1),
    "letter-left-2": ("letter", "left", 2),
}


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
        self._dragging = False
        self._spawn_worker()
        threading.Thread(target=self._watchdog, daemon=True).start()
        atexit.register(self._kill_worker)
        if self._migrated or not os.path.exists(CONFIG_PATH):
            self._save_config()

    def _load_config(self):
        # 配置读取与历史迁移统一收敛到 core.config，控制台与浮窗共用同一套规则
        self.cfg, self._migrated = config.load_config(
            player_ids={p["id"] for p in PLAYERS}
        )

    def _save_config(self):
        with self.lock:
            data = dict(self.cfg)
        # 原子写收敛到 core.ipc：浮窗 100ms 轮询，直接覆盖会让它偶发读到半截 JSON
        config.save_config(data)

    def _set(self, key, value):
        with self.lock:
            self.cfg[key] = value
        self._save_config()
        return "ok"

    def _set_clamped(self, key, value):
        """经 config.clamp 规范化后再写入；被字段规则拒绝的值静默忽略。"""
        val = config.clamp(key, value)
        if val is None:
            return "ok"
        return self._set(key, val)

    def get_state(self):
        snap = self._read_state()
        with self.lock:
            cfg = dict(self.cfg)
        out = dict(cfg)
        out.update(snap)
        # 播放器以配置为准：切换 worker 前的旧快照可能还带着上一个播放器
        out["player"] = cfg.get("player", "kugou")
        # 行型派生规则（信笺/双行 → 上下句固定 0）统一由 core.config 计算
        out = config.derive_display_state(out)
        out["overlay_open"] = (
            self._overlay_proc is not None and self._overlay_proc.poll() is None
        )
        out["version"] = VERSION
        return json.dumps(out, ensure_ascii=False)

    def begin_drag(self):
        """开始拖动控制台窗口：由 Python 侧跟随鼠标，避免 pywebview JS 拖拽传错坐标。"""
        if self._dragging or self._console_window is None:
            return False
        try:
            hwnd = window_handle(self._console_window)
        except Exception:
            return False
        self._dragging = True
        threading.Thread(target=self._drag_loop, args=(hwnd,), daemon=True).start()
        return True

    def _drag_loop(self, hwnd):
        try:
            drag_window_loop(hwnd)
        finally:
            self._dragging = False

    def _read_state(self):
        snap = ipc.read_json(self.state_path)
        if snap is not None:
            self._last_state = snap
            return snap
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

    def set_font(self, v):
        return self._set_clamped("font_family", v)

    def set_cur_color(self, v):
        return self._set_clamped("cur_color", v)

    def set_cur_size(self, v):
        return self._set_clamped("cur_size", v)

    def set_other_color(self, v):
        return self._set_clamped("other_color", v)

    def set_other_size(self, v):
        return self._set_clamped("other_size", v)

    def set_align(self, a):
        return self._set_clamped("align", a)

    def set_lyric_mode(self, m):
        if config.clamp("lyric_mode", m) is not None:
            self._set("lyric_mode", m)
            # 信笺模式只显示当前句：已播/预备行固定为 0
            if m == "letter":
                self._set("prev_rows", 0)
                self._set("next_rows", 0)
        return "ok"

    def set_triangle(self, on):
        return self._set_clamped("triangle", on)

    def set_tri_size(self, v):
        return self._set_clamped("tri_size", v)

    def set_line_gap(self, v):
        return self._set_clamped("line_gap", v)

    def set_prev_rows(self, v):
        if config.rows_locked(self.cfg):
            return "ok"
        return self._set_clamped("prev_rows", v)

    def set_next_rows(self, v):
        if config.rows_locked(self.cfg):
            return "ok"
        return self._set_clamped("next_rows", v)

    def set_scroll_speed(self, v):
        return self._set_clamped("scroll_speed", v)

    def set_sync_offset(self, v):
        return self._set_clamped("offset_ms", v)

    def set_bg_color(self, v):
        return self._set_clamped("bg_color", v)

    def set_bg_mode(self, mode):
        return self._set_clamped("bg_mode", mode)

    def set_max_chars(self, v):
        return self._set_clamped("max_chars", v)

    def set_click_through(self, on):
        return self._set_clamped("click_through", on)

    def set_topmost(self, on):
        return self._set_clamped("topmost", on)

    def set_karaoke(self, on):
        self._set_clamped("karaoke", on)
        if on:
            self._set("karaoke_reveal", False)  # 扫光与跳动互斥
        return "ok"

    def set_karaoke_reveal(self, on):
        self._set_clamped("karaoke_reveal", on)
        if on:
            self._set("karaoke", False)
        return "ok"

    def set_vertical(self, on):
        return self._set_clamped("vertical", on)

    def set_scroll_anim(self, on):
        return self._set_clamped("scroll_anim", on)

    def set_letter_rows(self, v):
        rows = config.clamp("letter_rows", v)
        if rows is None:
            return "ok"
        # 双行时上下句必须为 0（各模式通用）
        if rows == 2:
            self._set("prev_rows", 0)
            self._set("next_rows", 0)
        return self._set("letter_rows", rows)

    def set_letter_offset(self, v):
        return self._set_clamped("letter_offset", v)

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
        return self._set_clamped("karaoke_color", v)

    def pick_screen_color(self):
        """吸管：等一次屏幕点击，返回该点颜色 #rrggbb；取消返回空串。"""
        try:
            return screen_pick.pick_screen_color() or ""
        except Exception:
            logger.exception("pick_screen_color 失败")
            return ""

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
                overlay_exe = os.path.join(
                    os.path.dirname(sys.executable), "简流个性化歌词窗口.exe"
                )
                target = overlay_exe if os.path.exists(overlay_exe) else sys.executable
                args = [target, "--overlay", str(os.getpid())]
            else:
                args = [
                    sys.executable,
                    os.path.join(BUNDLE_DIR, "app.py"),
                    "--overlay",
                    str(os.getpid()),
                ]
            errf = open(
                WORKER_LOG.replace("worker.err.log", "overlay.err.log"),
                "a",
                encoding="utf-8",
            )
            self._overlay_errf = errf
            self._overlay_proc = subprocess.Popen(
                args,
                cwd=DATA_DIR,
                stdout=subprocess.DEVNULL,
                stderr=errf,
            )
            logger.info("overlay spawned pid=%s", self._overlay_proc.pid)
        except Exception as e:
            logger.exception("overlay spawn failed")
            self._overlay_proc = None
            if self._overlay_errf:
                try:
                    self._overlay_errf.close()
                except Exception:
                    pass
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
            try:
                self._overlay_errf.close()
            except Exception:
                pass
            self._overlay_errf = None
        return "ok"

    def refresh_lyrics(self):
        self._send_cmd({"action": "refresh"})
        return "ok"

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
                    args = [
                        sys.executable,
                        os.path.join(BUNDLE_DIR, "player", "worker.py"),
                        str(os.getpid()),
                    ]
                self._worker = subprocess.Popen(
                    args,
                    cwd=DATA_DIR,
                    stdout=subprocess.DEVNULL,
                    stderr=errf,
                )
                logger.info("watchdog spawned worker pid=%s", self._worker.pid)
            except Exception:
                logger.exception("watchdog worker spawn failed")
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
                    if (
                        time.time() - os.path.getmtime(self.state_path)
                        > self.STALE_TIMEOUT
                    ):
                        need_restart = True
                except OSError:
                    pass
            if need_restart:
                logger.info(
                    "watchdog respawn needed (worker=%s)",
                    "None" if w is None else w.poll(),
                )
                self._spawn_worker()
