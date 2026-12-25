# -*- coding: utf-8 -*-
"""控制台 JS Api：配置读写、播放器切换、worker 看门狗、浮窗拉起。"""
import atexit
import json
import logging
import os
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
import webbrowser

from app_paths import (
    BUNDLE_DIR,
    CMD_PATH,
    CONFIG_PATH,
    DATA_DIR,
    IS_FROZEN,
    LYRIC_DIR,
    OVERLAY_LOG,
    STATE_PATH,
    WORKER_LOG,
)
from players import PLAYERS

from core import config, ipc
from core.config import DEFAULTS
from lyrics import custom_dir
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


# 版本清单放在腾讯云 COS（公有读），格式：
# {"version": "1.1.2", "url": "<安装包下载地址>", "size": <字节数>, "notes": "<更新说明>"}
UPDATE_SOURCES = (
    "https://jl-s-1432296263.cos.ap-guangzhou.myqcloud.com/version.json",
)

# 新版本安装包下载目录，以及覆盖安装时先关掉的进程名（与 installer.nsi 一致）
UPDATE_DIR = os.path.join(tempfile.gettempdir(), "JL-S-update")
APP_EXE_NAME = "简流个性化歌词控制台.exe"
OVERLAY_EXE_NAME = "简流个性化歌词窗口.exe"


def _version_key(text):
    """把 "1.0.4" 这类版本号转成可比较的元组，非数字段按 0 处理。"""
    parts = []
    for seg in str(text or "").strip().lstrip("vV").split("."):
        digits = ""
        for ch in seg:
            if ch.isdigit():
                digits += ch
            else:
                break
        parts.append(int(digits) if digits else 0)
    return tuple(parts) if parts else (0,)


class Api:
    STALE_TIMEOUT = 4.0
    # 快照持续刷新但 playing=true 且 position_ms 不变超过这个秒数，视为进度冻结
    FROZEN_TIMEOUT = 10.0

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
        # 更新包下载进度：state = idle / downloading / ready / error
        self._update = {"state": "idle", "percent": 0, "error": ""}
        self._update_lock = threading.Lock()
        # 皮肤卡片清单的短 TTL 缓存（get_state 每 300ms 轮询一次）
        self._effects_at = 0.0
        self._effects_cache = []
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

    def _set_many(self, values):
        """多个字段一次写盘，避免组合设置时写出中间态。"""
        with self.lock:
            self.cfg.update(values)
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
        # 控制台卡片清单来自同一份 effect.json 扫描结果，不再由前端硬编码
        out["motion_effects"] = self._motion_effects()
        return json.dumps(out, ensure_ascii=False)

    def _motion_effects(self):
        """皮肤卡片清单按 2s 缓存：避免 get_state 轮询时反复全量扫描皮肤目录。"""
        now = time.monotonic()
        if not self._effects_at or now - self._effects_at > 2.0:
            self._effects_cache = config.motion_effects_list()
            self._effects_at = now
        return self._effects_cache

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
        # 清空旧状态同样走原子写，避免轮询方读到半截 JSON
        ipc.atomic_write_json(self.state_path, {})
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

    def set_letter_offset(self, v):
        return self._set_clamped("letter_offset", v)

    def set_layout_mode(self, v):
        m = LAYOUT_MODES.get(str(v))
        if not m:
            return "ok"
        mode, align, rows = m
        values = {"lyric_mode": mode, "align": align, "letter_rows": rows}
        # 双行 / 信笺固定只看当前句对，已播/预备行置 0
        if rows == 2 or mode == "letter":
            values["prev_rows"] = 0
            values["next_rows"] = 0
        return self._set_many(values)

    def set_layout_zone(self, zone):
        """布局页的模式选择（基础 / 动效），越界值由字段规则拒绝。"""
        return self._set_clamped("layout_zone", zone)

    def set_motion_effect(self, eid):
        """记录动效模式选中的动效 id。"""
        return self._set_clamped("motion_effect", eid)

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
            # 旧浮窗可能已自行退出，重新拉起前先关掉上一次的日志句柄
            if self._overlay_errf:
                try:
                    self._overlay_errf.close()
                except Exception:
                    pass
                self._overlay_errf = None
            errf = open(
                OVERLAY_LOG,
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

    def check_update(self):
        """检测更新：读取远端版本清单，与本地 VERSION 比较。

        全部源都失败时返回 error，由控制台提示「检查失败」——不能当成已是最新，
        否则断网会被误报成「当前为最新版本」。
        """
        for url in UPDATE_SOURCES:
            try:
                req = urllib.request.Request(url, headers={"User-Agent": "JL-S-StreamLyrics"})
                with urllib.request.urlopen(req, timeout=8) as resp:
                    data = json.loads(resp.read().decode("utf-8"))
                latest = str(data.get("version", "")).strip()
            except Exception:
                logger.info("check_update 版本清单不可用：%s", url, exc_info=True)
                continue
            if not latest:
                continue
            return json.dumps(
                {
                    "has_update": _version_key(latest) > _version_key(VERSION),
                    "current": VERSION,
                    "latest": latest,
                    "url": str(data.get("url", "")),
                    "notes": str(data.get("notes", "")),
                },
                ensure_ascii=False,
            )
        return json.dumps(
            {
                "has_update": False,
                "current": VERSION,
                "latest": "",
                "url": "",
                "notes": "",
                "error": "network",
            },
            ensure_ascii=False,
        )

    def open_url(self, url):
        """用系统默认浏览器打开链接（更新下载页），只放行 http/https。"""
        target = str(url or "").strip()
        if not target.lower().startswith(("http://", "https://")):
            return "ok"
        try:
            webbrowser.open(target)
        except Exception:
            logger.exception("open_url 失败")
        return "ok"

    # ---------- 更新：记忆跳过版本 + 下载覆盖安装 ----------
    def skip_version(self, ver):
        """记住用户选择「跳过此版本」的版本号，之后同一版本不再主动提示。"""
        return self._set_clamped("skipped_version", str(ver or "").strip())

    def start_update(self, url):
        """后台下载新版本安装包，完成后由独立脚本覆盖安装并重启。

        主程序无法覆盖正在运行的自身（worker、浮窗同属这些 exe），
        所以只负责下载，真正的结束进程 / 静默安装 / 重启交给 apply_update.cmd。
        """
        if not IS_FROZEN:
            return json.dumps({"error": "dev"}, ensure_ascii=False)
        target = str(url or "").strip()
        if not target.lower().startswith(("http://", "https://")):
            return json.dumps({"error": "url"}, ensure_ascii=False)
        with self._update_lock:
            if self._update.get("state") == "downloading":
                return json.dumps({"ok": True}, ensure_ascii=False)
            self._update = {"state": "downloading", "percent": 0, "error": ""}
        threading.Thread(target=self._download_update, args=(target,), daemon=True).start()
        return json.dumps({"ok": True}, ensure_ascii=False)

    def get_update_progress(self):
        """下载进度：state = idle / downloading / ready / error。"""
        with self._update_lock:
            return json.dumps(self._update, ensure_ascii=False)

    def _download_update(self, url):
        part = None
        try:
            os.makedirs(UPDATE_DIR, exist_ok=True)
            name = os.path.basename(url.split("?")[0]) or "JL-S-PLT-Setup.exe"
            installer = os.path.join(UPDATE_DIR, name)
            part = installer + ".part"
            req = urllib.request.Request(url, headers={"User-Agent": "JL-S-StreamLyrics"})
            with urllib.request.urlopen(req, timeout=30) as resp:
                total = int(resp.headers.get("Content-Length") or 0)
                got = 0
                with open(part, "wb") as f:
                    while True:
                        chunk = resp.read(65536)
                        if not chunk:
                            break
                        f.write(chunk)
                        got += len(chunk)
                        if total:
                            with self._update_lock:
                                # 留 1% 给收尾，避免卡在 100% 却没装
                                self._update["percent"] = min(99, int(got * 100 / total))
                os.replace(part, installer)
        except Exception:
            logger.exception("更新包下载失败")
            if part:
                try:
                    os.remove(part)
                except OSError:
                    pass
            with self._update_lock:
                self._update.update(state="error", error="下载失败，请检查网络后重试。")
            return
        try:
            self._spawn_updater(installer)
        except Exception:
            logger.exception("更新脚本启动失败")
            with self._update_lock:
                self._update.update(state="error", error="无法启动更新，请手动下载安装。")
            return
        with self._update_lock:
            self._update.update(state="ready", percent=100)

    def _spawn_updater(self, installer):
        """写批处理脚本并脱离启动：它等本进程退出后静默安装并重启新版本。

        脚本含中文路径，必须按系统 ANSI 编码写，否则 cmd 读到乱码会启动不了程序。
        """
        exe = sys.executable
        app_path = os.path.join(os.path.dirname(exe), APP_EXE_NAME)
        script = os.path.join(UPDATE_DIR, "apply_update.cmd")
        lines = [
            "@echo off",
            # 等本进程退出（ping 代替 timeout：脱离控制台后 timeout 不可用）
            "ping -n 3 127.0.0.1 >nul",
            f'taskkill /F /IM "{APP_EXE_NAME}" >nul 2>&1',
            f'taskkill /F /IM "{OVERLAY_EXE_NAME}" >nul 2>&1',
            "ping -n 2 127.0.0.1 >nul",
            f'start "" /wait "{installer}" /S',
            f'start "" "{app_path}"',
            # 同一行内删脚本再退出：cmd 不会再回头读已被删掉的文件
            'del "%~f0" & exit',
        ]
        with open(script, "w", encoding="mbcs", newline="\r\n") as f:
            f.write("\n".join(lines))
        subprocess.Popen(
            ["cmd", "/c", script],
            creationflags=subprocess.DETACHED_PROCESS
            | subprocess.CREATE_NEW_PROCESS_GROUP,
            close_fds=True,
        )
        logger.info("更新脚本已启动：%s", script)

    # ---------- 本地歌词目录 ----------
    def _lyrics_dir_state(self):
        """自定义歌词目录当前状态：路径、是否默认位置、歌词文件列表。"""
        cur = custom_dir.dir_path()
        return {
            "dir": cur,
            "default": LYRIC_DIR,
            "is_default": os.path.normcase(cur) == os.path.normcase(LYRIC_DIR),
            "files": custom_dir.list_files(),
        }

    def get_lyrics_dir(self):
        """读取当前自定义歌词目录与其中的歌词文件。"""
        try:
            custom_dir.ensure_dir()
            return json.dumps(self._lyrics_dir_state(), ensure_ascii=False)
        except Exception:
            logger.exception("get_lyrics_dir 失败")
            return json.dumps(
                {"dir": "", "default": LYRIC_DIR, "is_default": True, "files": []},
                ensure_ascii=False,
            )

    def set_lyrics_dir(self, path):
        """设置自定义歌词目录；空串表示恢复默认位置。"""
        path = str(path or "").strip()
        if path and not os.path.isdir(path):
            return json.dumps({"error": "目录不存在"}, ensure_ascii=False)
        self._set("local_lyric_dir", path)
        custom_dir.ensure_dir()
        return self.get_lyrics_dir()

    def pick_lyrics_dir(self):
        """弹出文件夹选择框切换自定义歌词目录；取消则保持原值。"""
        w = self._console_window
        if w is None:
            return self.get_lyrics_dir()
        try:
            import webview

            picked = w.create_file_dialog(
                webview.FileDialog.FOLDER, directory=custom_dir.ensure_dir()
            )
        except Exception:
            logger.exception("pick_lyrics_dir 失败")
            return self.get_lyrics_dir()
        if not picked:
            return self.get_lyrics_dir()
        path = picked[0] if isinstance(picked, (list, tuple)) else str(picked)
        self._set("local_lyric_dir", path)
        return self.get_lyrics_dir()

    def open_lyrics_dir(self):
        """在资源管理器中打开自定义歌词目录。"""
        try:
            os.startfile(custom_dir.ensure_dir())
        except Exception:
            logger.exception("open_lyrics_dir 失败")
        return "ok"

    def import_lyrics(self, paths, overwrite=False):
        """把歌词文件复制进自定义目录，返回 {copied, skipped, conflicts, errors}。"""
        paths = [str(p) for p in (paths or [])]
        try:
            out = custom_dir.import_files(paths, overwrite=bool(overwrite))
        except Exception:
            logger.exception("import_lyrics 失败")
            out = {"copied": [], "skipped": [], "conflicts": [], "errors": paths}
        out["paths"] = paths
        out.update(self._lyrics_dir_state())
        return json.dumps(out, ensure_ascii=False)

    def pick_lyrics_files(self, overwrite=False):
        """弹出文件选择框，把选中的歌词文件导入自定义目录。"""
        w = self._console_window
        if w is None:
            return self.import_lyrics([], overwrite)
        try:
            import webview

            picked = w.create_file_dialog(
                webview.FileDialog.OPEN,
                directory=custom_dir.ensure_dir(),
                allow_multiple=True,
                file_types=("歌词文件 (*.lrc;*.krc;*.qrc)",),
            )
        except Exception:
            logger.exception("pick_lyrics_files 失败")
            return self.import_lyrics([], overwrite)
        return self.import_lyrics(list(picked or []), overwrite)

    def attach_lyric_drop(self):
        """窗口加载完成后，给歌词列表注册原生文件拖入（能拿到完整路径）。"""
        w = self._console_window
        if w is None:
            return
        try:
            from webview.dom import DOMEventHandler

            el = w.dom.get_element("#lyricDropper")
            if el is None:
                return
            el.on(
                "drop",
                DOMEventHandler(self._on_lyric_drop, prevent_default=True),
            )
        except Exception:
            logger.exception("注册歌词拖入失败")

    def _on_lyric_drop(self, event):
        """原生拖入回调：把完整路径转给页面，由页面走导入接口。"""
        files = ((event or {}).get("dataTransfer") or {}).get("files") or []
        paths = [f.get("pywebviewFullPath") for f in files if f.get("pywebviewFullPath")]
        w = self._console_window
        if not paths or w is None:
            return
        payload = json.dumps(paths, ensure_ascii=False)
        try:
            w.evaluate_js(f"window.__lyricDrop && window.__lyricDrop({payload})")
        except Exception:
            logger.exception("转发拖入路径失败")

    def _send_cmd(self, cmd):
        # 原子写统一走 core.ipc：写临时文件 + fsync + 重试替换，worker 不会读到半截 JSON。
        # 序号用墙钟纳秒，跨控制台重启仍递增；worker 只认更大的序号且不删文件，
        # 避免「worker 读命令 → 删文件」之间写入的命令被一起清掉。
        payload = dict(cmd)
        payload["seq"] = time.time_ns()
        ipc.atomic_write_json(self.cmd_path, payload)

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
        last_spawn = time.monotonic()
        # 连续快速重启按 1 → 2 → 4 … 最长 30 秒退避，避免 worker 启动即崩时每秒刷日志
        backoff = 1.0
        # 内容冻结检测：mtime 只证明文件在刷新，不能证明 position_ms 在推进
        last_pos_key = None
        pos_changed_at = last_spawn
        while True:
            time.sleep(1.0)
            stale = False
            frozen = False
            with self._worker_lock:
                w = self._worker
            if w is None or w.poll() is not None:
                stale = True
            else:
                try:
                    stale = (
                        time.time() - os.path.getmtime(self.state_path)
                        > self.STALE_TIMEOUT
                    )
                except OSError:
                    # state.json 还不存在（首次启动或刚被清理）：按 worker 存活时长判断，
                    # 否则「进程活着但一直不产出快照」的情形永远检测不到
                    stale = time.monotonic() - last_spawn > self.STALE_TIMEOUT
                key = None
                snap = ipc.read_json(self.state_path)
                if isinstance(snap, dict) and snap.get("playing"):
                    try:
                        pos = int(snap.get("position_ms") or 0)
                    except (TypeError, ValueError):
                        pos = 0
                    try:
                        dur = int(snap.get("duration_ms") or 0)
                    except (TypeError, ValueError):
                        dur = 0
                    # 歌放到结尾时 worker 用 duration_s 封顶位置，播放器仍可能报
                    # playing=true：这是合法的静止，不是采样卡住，重启也修不好。
                    # 留 1s 容差，覆盖进度条 1 秒粒度与毫秒取整误差。
                    at_end = dur > 0 and pos >= dur - 1000
                    # 切歌与暂停都会重置计时；只有同一首歌播放中位置不动才算冻结
                    if not at_end:
                        key = (snap.get("title"), snap.get("artist"), pos)
                if key != last_pos_key:
                    last_pos_key = key
                    pos_changed_at = time.monotonic()
                frozen = (key is not None and not stale
                          and time.monotonic() - pos_changed_at > self.FROZEN_TIMEOUT)
            need_restart = stale or frozen
            if not need_restart:
                backoff = 1.0
                continue
            if time.monotonic() - last_spawn < backoff:
                continue
            logger.info(
                "watchdog respawn needed (worker=%s, stale=%s, frozen=%s)",
                "None" if w is None else w.poll(), stale, frozen,
            )
            self._spawn_worker()
            last_spawn = time.monotonic()
            pos_changed_at = last_spawn
            last_pos_key = None
            backoff = min(30.0, backoff * 2)
