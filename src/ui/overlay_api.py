# -*- coding: utf-8 -*-
"""浮窗 JS Api：状态聚合、行型派生、鼠标模式切换、窗口尺寸。"""
import ctypes
import json
import threading

from app_paths import STATE_PATH

from core import config, ipc
from core.config import DEFAULTS
from ui.window import _apply_overlay_mode, drag_window_loop, window_handle
from _version import VERSION


class OverlayApi:
    def __init__(self):
        self._window = None
        self._last_w = 900  # 未指定宽度时沿用上次宽度（窗口不可手动缩放）
        self._last_h = 300
        self._ct_applied = None  # 当前已应用的鼠标模式（None=尚未确定）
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
            self._cfg = saved  # 读取失败时沿用上次配置，不能回退默认值造成闪烁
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
        out["overlay_open"] = True
        out["version"] = VERSION
        return json.dumps(out, ensure_ascii=False)

    def _switch_mode(self, click_through):
        try:
            from System import Action

            self._window.native.BeginInvoke(
                Action(lambda: self._do_switch_mode(click_through))
            )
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
            import sys as _sys
            import traceback

            traceback.print_exc(file=_sys.stderr)

    def set_overlay_size(self, w, h, vertical_anchor="center", horizontal_anchor="left"):
        try:
            h = max(50, min(1200, int(round(float(h)))))
            if w:
                self._last_w = max(120, min(2000, int(round(float(w)))))
            self._last_h = h
            if self._window is None:
                return "ok"
            self._apply_overlay_size(h, vertical_anchor, horizontal_anchor)
        except Exception:
            pass
        return "ok"

    def _apply_overlay_size(self, h, vertical_anchor, horizontal_anchor):
        """调整尺寸时保留当前布局的对齐边，横排默认保持垂直中心。"""
        win = self._window
        form = win.native
        if form is None:
            return
        import clr  # noqa: F401  (确保 .NET 运行时已加载)
        import System.Windows.Forms as WinForms

        scale = form._scale or 1
        width = int(round(self._last_w * scale))
        height = int(round(h * scale))
        dx, dy = width - form.Width, height - form.Height
        left = form.Left - {"right": dx, "center": dx // 2}.get(horizontal_anchor, 0)
        top = form.Top - {"bottom": dy, "center": dy // 2}.get(vertical_anchor, 0)
        area = WinForms.Screen.FromHandle(form.Handle).WorkingArea
        left = max(area.Left, min(left, area.Right - width))
        top = max(area.Top, min(top, area.Bottom - height))
        # SWP_NOZORDER 保持层级、SWP_NOACTIVATE 不抢焦点：更新尺寸时不打扰其他窗口
        ctypes.windll.user32.SetWindowPos(
            form.Handle.ToInt32(), None, left, top, width, height, 0x0014
        )
