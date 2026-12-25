# -*- coding: utf-8 -*-
"""浮窗 JS Api：状态聚合、行型派生、鼠标模式切换、窗口尺寸。"""
import ctypes
import json
import logging
import os
import threading
from ctypes import wintypes
from pathlib import Path

from app_paths import FRONTEND_DIR, STATE_PATH

from core import config, ipc
from core.config import DEFAULTS
from ui.window import (
    _apply_overlay_mode,
    _find_webview,
    drag_window_loop,
    set_window_topmost,
    window_handle,
)
from _version import VERSION

logger = logging.getLogger("overlay")


class OverlayApi:
    def __init__(self):
        self._window = None
        self._last_w = 900  # 未指定宽度时沿用上次宽度（窗口不可手动缩放）
        self._last_h = 300
        self._ct_applied = None  # 当前已应用的鼠标模式（None=尚未确定）
        self._tm_applied = None  # 当前已应用的置顶状态（None=尚未确定）
        self._page_applied = None  # 当前已加载的页面（None=尚未确定）
        self._dragging = False
        self._cfg = dict(DEFAULTS)  # 缓存最后一次成功读取的配置
        self._state = {}  # 缓存最后一次成功读取的播放状态

    def begin_drag(self):
        """开始拖动浮窗：交给 Python 侧跟随鼠标，避开 pywebview JS 拖拽的坐标问题。"""
        if self._dragging or self._window is None:
            return False
        try:
            hwnd = window_handle(self._window)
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

    def get_state(self):
        out = {}
        saved = config.read_config_snapshot()
        if saved is not None and isinstance(saved, dict):
            # 补齐默认值：残缺的 config.json 不能把未写字段变成空，造成误切模式/丢置顶
            self._cfg = {**DEFAULTS, **saved}  # 读取失败时沿用上次配置，不能回退默认值造成闪烁
        out.update(self._cfg)
        out = config.derive_display_state(out)  # 行型派生与控制台共用同一规则
        state = ipc.read_json(STATE_PATH)
        if state is not None:
            self._state = state  # 读取失败沿用上次播放状态，避免歌词整屏闪一下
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
        # 置顶开关同理：只改 Z 序，不影响位置与尺寸
        try:
            tm = bool(out.get("topmost"))
            if self._tm_applied is None:
                self._tm_applied = tm
            elif tm != self._tm_applied:
                self._tm_applied = tm
                self._switch_topmost(tm)
        except Exception:
            pass
        # 控制台切换布局模式 / 动效后，这里轮询到配置变化就换页面（含固定窗口尺寸）。
        # 不重启浮窗进程，窗口位置保持不动。
        try:
            page, size = config.motion_effect_spec(out)
            page = page or "overlay.html"
            if self._page_applied is None:
                self._page_applied = page
            elif page != self._page_applied:
                self._page_applied = page
                self._switch_page(page, size)
        except Exception:
            pass
        out["overlay_open"] = True
        out["version"] = VERSION
        # 皮肤配置唯一通道：只给配置，运行数据仍在顶层（避免两份真相）。
        # layout_zone=basic 时同样返回当前所选皮肤配置，切页瞬间数据结构保持稳定。
        out["motion"] = config.motion_config(out.get("motion_effect"))
        return json.dumps(out, ensure_ascii=False)

    def _switch_mode(self, click_through):
        try:
            from System import Action

            self._window.native.BeginInvoke(
                Action(lambda: self._do_switch_mode(click_through))
            )
        except Exception:
            pass

    def _switch_topmost(self, on):
        try:
            from System import Action

            self._window.native.BeginInvoke(
                Action(lambda: set_window_topmost(self._window, on))
            )
        except Exception:
            pass

    def _switch_page(self, page, size):
        try:
            from System import Action

            self._window.native.BeginInvoke(
                Action(lambda: self._do_switch_page(page, size))
            )
        except Exception:
            pass

    def _do_switch_page(self, page, size):
        """在 UI 线程切页面：动效页先按特效的固定尺寸改窗口，再导航过去。

        直接用 WebView2 的 Navigate，不走 evaluate_js——后者会在 UI 线程上
        等自己的回调信号量，从 UI 线程调用会死锁。
        """
        try:
            form = self._window.native
            wv = _find_webview(form) if form is not None else None
            if wv is None:
                logger.warning("切换浮窗页面失败：未找到 WebView2 控件")
                return
            if size:
                self._last_w, self._last_h = size
                self._apply_overlay_size()
            url = Path(os.path.join(FRONTEND_DIR, *page.split("/"))).as_uri()
            wv.CoreWebView2.Navigate(url)
        except Exception:
            logger.exception("切换浮窗页面失败：%s", page)

    def _do_switch_mode(self, click_through):
        try:
            _apply_overlay_mode(self._window, click_through)
            # 切换 TransparencyKey 会重建窗口句柄，需要重新 Show 一次
            self._window.native.Show()
            # 重建句柄后尺寸可能回到默认值，恢复成歌词页算好的大小，
            # 否则窗口会变矮、下面几行歌词被裁掉
            self._apply_overlay_size()
            # 句柄重建会丢掉运行时加的 WS_EX_TOPMOST，置顶状态在这里补回来
            if self._tm_applied:
                set_window_topmost(self._window, True)
        except Exception:
            import sys as _sys
            import traceback

            traceback.print_exc(file=_sys.stderr)

    def set_overlay_size(self, w, h, keep_right=False):
        if self._window is None:
            return "ok"
        try:
            # 动效页尺寸由特效固定，页面侧一律不采纳：刚被切走的上一页（基础页）
            # 还有延时尺寸调用在飞，放行会让切回动效后窗口保持上一页的高度。
            if config.motion_effect_spec(self._cfg)[1]:
                return "ok"
            h = max(50, min(1200, int(round(float(h)))))
            if w:
                self._last_w = max(120, min(2000, int(round(float(w)))))
            self._last_h = h
            self._apply_overlay_size(keep_right)
        except Exception:
            pass
        return "ok"

    def _apply_overlay_size(self, keep_right=False):
        """横排右对齐改宽时保留右边，其余缩放保留左上角，不拉回工作区。"""
        win = self._window
        form = win.native
        if form is None:
            return
        scale = form._scale or 1
        width = int(round(self._last_w * scale))
        height = int(round(self._last_h * scale))
        user32 = ctypes.windll.user32
        # 显式声明 Win32 签名：HWND 在 64 位下不能按默认 c_int 传递
        user32.SetWindowPos.argtypes = [
            wintypes.HWND, wintypes.HWND,
            ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
            wintypes.UINT,
        ]
        user32.SetWindowPos.restype = wintypes.BOOL
        if keep_right and width != form.Width:
            user32.SetWindowPos(
                form.Handle.ToInt64(), None, form.Right - width, form.Top, width, height, 0x0014
            )
            return
        # SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE
        user32.SetWindowPos(
            form.Handle.ToInt64(), None, 0, 0, width, height, 0x0016
        )
