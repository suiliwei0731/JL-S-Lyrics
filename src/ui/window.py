# -*- coding: utf-8 -*-
"""Win32 / WinForms 窗口辅助：任务栏 AppUserModelID、字体枚举、浮窗透明与鼠标模式。"""
import ctypes
import time
from ctypes import wintypes


def _set_app_user_model_id(suffix):
    """让任务栏按独立应用显示图标，而不是归到 python.exe 名下。"""
    try:
        ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID(
            f"Jianliu.PersonalizedLyrics.{suffix}"
        )
    except Exception:
        pass


class _LOGFONTW(ctypes.Structure):
    _fields_ = [
        ("lfHeight", wintypes.LONG),
        ("lfWidth", wintypes.LONG),
        ("lfEscapement", wintypes.LONG),
        ("lfOrientation", wintypes.LONG),
        ("lfWeight", wintypes.LONG),
        ("lfItalic", ctypes.c_byte),
        ("lfUnderline", ctypes.c_byte),
        ("lfStrikeOut", ctypes.c_byte),
        ("lfCharSet", ctypes.c_byte),
        ("lfOutPrecision", ctypes.c_byte),
        ("lfClipPrecision", ctypes.c_byte),
        ("lfQuality", ctypes.c_byte),
        ("lfPitchAndFamily", ctypes.c_byte),
        ("lfFaceName", ctypes.c_wchar * 32),
    ]


def list_installed_fonts():
    families = set()
    FONTENUMPROC = ctypes.WINFUNCTYPE(
        ctypes.c_int,
        ctypes.POINTER(_LOGFONTW),
        ctypes.c_void_p,
        wintypes.DWORD,
        ctypes.c_void_p,
    )

    def _cb(lf, tm, font_type, lparam):
        try:
            name = lf.contents.lfFaceName
            if name and not name.startswith("@"):
                families.add(name)
        except Exception:
            pass
        return 1

    user32 = ctypes.WinDLL("user32", use_last_error=True)
    gdi32 = ctypes.WinDLL("gdi32", use_last_error=True)
    user32.GetDC.argtypes = [wintypes.HWND]
    user32.GetDC.restype = wintypes.HDC
    user32.ReleaseDC.argtypes = [wintypes.HWND, wintypes.HDC]
    user32.ReleaseDC.restype = ctypes.c_int
    gdi32.EnumFontFamiliesExW.argtypes = [
        wintypes.HDC,
        ctypes.POINTER(_LOGFONTW),
        FONTENUMPROC,
        wintypes.LPARAM,
        wintypes.DWORD,
    ]
    gdi32.EnumFontFamiliesExW.restype = ctypes.c_int

    hdc = user32.GetDC(None)
    if not hdc:
        return []
    try:
        lf = _LOGFONTW()
        lf.lfCharSet = 1
        cb = FONTENUMPROC(_cb)
        gdi32.EnumFontFamiliesExW(hdc, ctypes.byref(lf), cb, 0, 0)
    finally:
        user32.ReleaseDC(None, hdc)
    return sorted(families, key=str.lower)


def window_handle(win):
    """取 pywebview 窗口的原生 HWND（winforms 下 Handle 是 .NET IntPtr）。"""
    h = win.native.Handle
    return int(h.ToInt64()) if hasattr(h, "ToInt64") else int(h)


def enable_taskbar_minimize(win):
    """让无边框窗口的任务栏图标支持点击最小化 / 还原。

    pywebview 把 FormBorderStyle 设为 None 后，WinForms 不会带 WS_MINIMIZEBOX，
    Windows 任务栏因此只把该图标当作「激活 / 还原」，不会在再次点击时最小化。
    补上该样式位即可恢复原生任务栏切换行为，不影响透明、拖动或置顶。
    """
    if win is None or getattr(win, "native", None) is None:
        return
    try:
        user32 = ctypes.windll.user32
        user32.GetWindowLongW.argtypes = [wintypes.HWND, ctypes.c_int]
        user32.GetWindowLongW.restype = wintypes.LONG
        user32.SetWindowLongW.argtypes = [wintypes.HWND, ctypes.c_int, wintypes.LONG]
        user32.SetWindowLongW.restype = wintypes.LONG
        user32.SetWindowPos.argtypes = [
            wintypes.HWND, wintypes.HWND,
            ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
            wintypes.UINT,
        ]
        user32.IsWindow.argtypes = [wintypes.HWND]
        user32.IsWindow.restype = wintypes.BOOL
        hwnd = window_handle(win)
        if not user32.IsWindow(hwnd):
            return
        style = user32.GetWindowLongW(hwnd, -16)  # GWL_STYLE
        ws_minimizebox = 0x00020000
        if style & ws_minimizebox:
            return
        user32.SetWindowLongW(hwnd, -16, style | ws_minimizebox)
        # SWP_NOSIZE | SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED
        user32.SetWindowPos(hwnd, 0, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0004 | 0x0010 | 0x0020)
    except Exception:
        pass


def drag_window_loop(hwnd):
    """跟随鼠标拖动窗口，直到松开左键。

    坐标全部走 Win32 物理像素（GetCursorPos / SetWindowPos），
    不受页面缩放与 DPI 影响；pywebview 自带的 JS 拖拽在缩放屏上会传错坐标。
    """
    user32 = ctypes.windll.user32
    # 显式声明签名：HWND 在 64 位下是 64 位值，按默认 c_int 传递会被截断
    user32.GetCursorPos.argtypes = [ctypes.POINTER(wintypes.POINT)]
    user32.GetWindowRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
    user32.SetWindowPos.argtypes = [
        wintypes.HWND, wintypes.HWND,
        ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
        wintypes.UINT,
    ]
    user32.GetAsyncKeyState.argtypes = [ctypes.c_int]
    user32.GetAsyncKeyState.restype = ctypes.c_short

    pt = wintypes.POINT()
    rect = wintypes.RECT()
    if not user32.GetCursorPos(ctypes.byref(pt)):
        return
    if not user32.GetWindowRect(hwnd, ctypes.byref(rect)):
        return
    start_x, start_y = pt.x, pt.y
    win_x, win_y = rect.left, rect.top
    # SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE
    flags = 0x0001 | 0x0004 | 0x0010
    vk_lbutton = 0x01
    try:
        while user32.GetAsyncKeyState(vk_lbutton) & 0x8000:
            user32.GetCursorPos(ctypes.byref(pt))
            user32.SetWindowPos(hwnd, 0, win_x + pt.x - start_x,
                                win_y + pt.y - start_y, 0, 0, flags)
            time.sleep(0.008)
    except Exception:
        pass


def set_window_topmost(win, on):
    """切换浮窗置顶：只改 Z 序，不动位置与尺寸，也不抢焦点。

    用 Win32 而不是 WinForms 的 TopMost 属性：属性 setter 会顺带激活窗口，
    在控制台点一下开关不该把焦点跳到浮窗上。
    """
    if win is None or getattr(win, "native", None) is None:
        return
    try:
        user32 = ctypes.windll.user32
        user32.SetWindowPos.argtypes = [
            wintypes.HWND, wintypes.HWND,
            ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
            wintypes.UINT,
        ]
        user32.SetWindowPos.restype = wintypes.BOOL
        hwnd = window_handle(win)
        insert_after = wintypes.HWND(-1 if on else -2)  # HWND_TOPMOST / HWND_NOTOPMOST
        # SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE
        user32.SetWindowPos(hwnd, insert_after, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010)
    except Exception:
        pass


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
    _fields_ = [
        ("cxLeftWidth", ctypes.c_int),
        ("cxRightWidth", ctypes.c_int),
        ("cyTopHeight", ctypes.c_int),
        ("cyBottomHeight", ctypes.c_int),
    ]


def _find_webview(parent):
    try:
        for c in parent.Controls:
            try:
                tname = c.GetType().FullName
            except Exception:
                tname = ""
            if tname == "Microsoft.Web.WebView2.WinForms.WebView2":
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
        dwmapi = ctypes.windll.dwmapi
        # 显式声明签名：HWND 在 64 位下是 64 位值，按默认 c_int 传递会被截断
        dwmapi.DwmExtendFrameIntoClientArea.argtypes = [
            ctypes.c_void_p, ctypes.POINTER(_MARGINS),
        ]
        dwmapi.DwmExtendFrameIntoClientArea.restype = ctypes.c_long
        h = form.Handle
        hwnd = int(h.ToInt64()) if hasattr(h, "ToInt64") else int(h)
        dwmapi.DwmExtendFrameIntoClientArea(hwnd, ctypes.byref(margins))

    wv = _find_webview(form)
    if wv is not None:
        wv.DefaultBackgroundColor = Color.Transparent
    return True


def _enable_true_transparency(win, click_through=False):
    def _apply():
        try:
            _apply_overlay_mode(win, click_through)
        except Exception:
            import sys as _sys
            import traceback

            traceback.print_exc(file=_sys.stderr)

    # before_show 在窗体第一次 Show 之前触发，此时原生窗口已创建
    win.events.before_show += _apply
