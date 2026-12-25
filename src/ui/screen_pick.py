# -*- coding: utf-8 -*-
"""系统级取色（吸管）。

WebView2 不提供 EyeDropper API，这里自己做一个取色层：
- 全屏、置顶的透明窗口接收鼠标事件，光标换成自绘吸管
- 光标旁跟一个色卡，实时显示当前像素颜色与色值
- 左/右键点击取色，点击不会落到下层窗口；Esc 或超时取消
"""
import ctypes
import ctypes.wintypes as wt
import time

_user32 = ctypes.windll.user32
_gdi32 = ctypes.windll.gdi32
_kernel32 = ctypes.windll.kernel32

_CLR_INVALID = 0xFFFFFFFF
_SM_XVIRTUALSCREEN = 76
_SM_YVIRTUALSCREEN = 77
_SM_CXVIRTUALSCREEN = 78
_SM_CYVIRTUALSCREEN = 79
_WS_EX_LAYERED = 0x00080000
_WS_EX_TOPMOST = 0x00000008
_WS_EX_TOOLWINDOW = 0x00000080
_WS_POPUP = 0x80000000
_LWA_ALPHA = 0x00000002
_SW_SHOWNOACTIVATE = 4
_VK_ESCAPE = 0x1B
_IDC_CROSS = 32515
_WM_DESTROY = 0x0002
_WM_PAINT = 0x000F
_WM_SETCURSOR = 0x0020
_WM_MOUSEMOVE = 0x0200
_WM_LBUTTONDOWN = 0x0201
_WM_RBUTTONDOWN = 0x0204
_WM_TIMER = 0x0113
_WM_ERASEBKGND = 0x0014
_TIMER_ID = 1
_TIMER_MS = 60
_DIB_RGB_COLORS = 0
_ULW_ALPHA = 2
_AC_SRC_OVER = 0
_AC_SRC_ALPHA = 1
_SWP_NOSIZE = 0x0001
_SWP_NOACTIVATE = 0x0010
_HWND_TOPMOST = -1
_DPI_AWARE_PER_MONITOR_V2 = -4
_NULL_BRUSH = 5

# 光标旁的色块窗口，以及光标点在窗口内的位置
_MARK_W = 80
_MARK_H = 80
_TIP_X = 10
_TIP_Y = 10


def _rgb(r, g, b):
    return r | (g << 8) | (b << 16)


class _WNDCLASSW(ctypes.Structure):
    _fields_ = [
        ("style", wt.UINT),
        ("lpfnWndProc", ctypes.c_void_p),
        ("cbClsExtra", ctypes.c_int),
        ("cbWndExtra", ctypes.c_int),
        ("hInstance", ctypes.c_void_p),
        ("hIcon", ctypes.c_void_p),
        ("hCursor", ctypes.c_void_p),
        ("hbrBackground", ctypes.c_void_p),
        ("lpszMenuName", ctypes.c_wchar_p),
        ("lpszClassName", ctypes.c_wchar_p),
    ]


class _MSGW(ctypes.Structure):
    _fields_ = [
        ("hwnd", ctypes.c_void_p),
        ("message", wt.UINT),
        ("wParam", wt.WPARAM),
        ("lParam", wt.LPARAM),
        ("time", wt.DWORD),
        ("pt", wt.POINT),
    ]


class _BITMAPINFOHEADER(ctypes.Structure):
    _fields_ = [
        ("biSize", wt.DWORD),
        ("biWidth", ctypes.c_long),
        ("biHeight", ctypes.c_long),
        ("biPlanes", wt.WORD),
        ("biBitCount", wt.WORD),
        ("biCompression", wt.DWORD),
        ("biSizeImage", wt.DWORD),
        ("biXPelsPerMeter", ctypes.c_long),
        ("biYPelsPerMeter", ctypes.c_long),
        ("biClrUsed", wt.DWORD),
        ("biClrImportant", wt.DWORD),
    ]


class _BLENDFUNCTION(ctypes.Structure):
    _fields_ = [
        ("BlendOp", ctypes.c_ubyte),
        ("BlendFlags", ctypes.c_ubyte),
        ("SourceConstantAlpha", ctypes.c_ubyte),
        ("AlphaFormat", ctypes.c_ubyte),
    ]


_WNDPROC = ctypes.WINFUNCTYPE(ctypes.c_ssize_t, ctypes.c_void_p, wt.UINT, wt.WPARAM, wt.LPARAM)

_user32.DefWindowProcW.argtypes = [ctypes.c_void_p, wt.UINT, wt.WPARAM, wt.LPARAM]
_user32.DefWindowProcW.restype = ctypes.c_ssize_t
_kernel32.GetModuleHandleW.argtypes = [ctypes.c_wchar_p]
_kernel32.GetModuleHandleW.restype = ctypes.c_void_p
_user32.CreateWindowExW.argtypes = [
    wt.DWORD, ctypes.c_wchar_p, ctypes.c_wchar_p, wt.DWORD,
    ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
    ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p,
]
_user32.CreateWindowExW.restype = ctypes.c_void_p
_user32.ShowWindow.argtypes = [ctypes.c_void_p, ctypes.c_int]
_user32.IsWindow.argtypes = [ctypes.c_void_p]
_user32.DestroyWindow.argtypes = [ctypes.c_void_p]
_user32.KillTimer.argtypes = [ctypes.c_void_p, ctypes.c_size_t]
_user32.SetTimer.argtypes = [ctypes.c_void_p, ctypes.c_size_t, wt.UINT, ctypes.c_void_p]
_user32.SetLayeredWindowAttributes.argtypes = [ctypes.c_void_p, wt.DWORD, ctypes.c_ubyte, wt.DWORD]
_user32.SetWindowPos.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_int, ctypes.c_int,
                                 ctypes.c_int, ctypes.c_int, wt.UINT]
_user32.SetCursor.argtypes = [ctypes.c_void_p]
_user32.SetCursor.restype = ctypes.c_void_p
_user32.GetDC.argtypes = [ctypes.c_void_p]
_user32.GetDC.restype = ctypes.c_void_p
_user32.ReleaseDC.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
_user32.GetCursorPos.argtypes = [ctypes.POINTER(wt.POINT)]
_user32.GetMessageW.argtypes = [ctypes.POINTER(_MSGW), ctypes.c_void_p, wt.UINT, wt.UINT]
_user32.TranslateMessage.argtypes = [ctypes.POINTER(_MSGW)]
_user32.DispatchMessageW.argtypes = [ctypes.POINTER(_MSGW)]
_user32.UpdateLayeredWindow.argtypes = [
    ctypes.c_void_p, ctypes.c_void_p, ctypes.POINTER(wt.POINT), ctypes.POINTER(wt.SIZE),
    ctypes.c_void_p, ctypes.POINTER(wt.POINT), wt.DWORD, ctypes.POINTER(_BLENDFUNCTION), wt.DWORD,
]
_gdi32.GetPixel.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_int]
_gdi32.GetPixel.restype = wt.DWORD
_gdi32.CreateCompatibleDC.argtypes = [ctypes.c_void_p]
_gdi32.CreateCompatibleDC.restype = ctypes.c_void_p
_gdi32.CreateDIBSection.argtypes = [ctypes.c_void_p, ctypes.POINTER(_BITMAPINFOHEADER), wt.UINT,
                                    ctypes.POINTER(ctypes.c_void_p), ctypes.c_void_p, wt.DWORD]
_gdi32.CreateDIBSection.restype = ctypes.c_void_p
_gdi32.SelectObject.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
_gdi32.SelectObject.restype = ctypes.c_void_p
_gdi32.DeleteObject.argtypes = [ctypes.c_void_p]
_gdi32.DeleteDC.argtypes = [ctypes.c_void_p]
_gdi32.CreateSolidBrush.argtypes = [wt.DWORD]
_gdi32.CreateSolidBrush.restype = ctypes.c_void_p
_gdi32.CreatePen.argtypes = [ctypes.c_int, ctypes.c_int, wt.DWORD]
_gdi32.CreatePen.restype = ctypes.c_void_p
_gdi32.GetStockObject.argtypes = [ctypes.c_int]
_gdi32.GetStockObject.restype = ctypes.c_void_p
_gdi32.Rectangle.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int]
_user32.LoadCursorW.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
_user32.LoadCursorW.restype = ctypes.c_void_p
_user32.RegisterClassW.argtypes = [ctypes.POINTER(_WNDCLASSW)]
_user32.RegisterClassW.restype = wt.WORD
_user32.GetSystemMetrics.argtypes = [ctypes.c_int]
_user32.GetSystemMetrics.restype = ctypes.c_int
_user32.GetAsyncKeyState.argtypes = [ctypes.c_int]
_user32.GetAsyncKeyState.restype = ctypes.c_short
_user32.PostQuitMessage.argtypes = [ctypes.c_int]
_user32.SetProcessDPIAware.restype = wt.BOOL
try:
    _user32.SetThreadDpiAwarenessContext.argtypes = [ctypes.c_void_p]
    _user32.SetThreadDpiAwarenessContext.restype = ctypes.c_void_p
except AttributeError:
    pass

_wndproc_ref = None
_class_hit = "JLScreenPickHit"
_class_mark = "JLScreenPickMark"
_state = {}


def pixel_hex(x, y):
    """读取屏幕坐标实际像素颜色，返回 #rrggbb；失败返回 None。"""
    hdc = _user32.GetDC(0)
    if not hdc:
        return None
    try:
        color = _gdi32.GetPixel(hdc, int(x), int(y))
    finally:
        _user32.ReleaseDC(0, hdc)
    if color == _CLR_INVALID:
        return None
    return "#%02x%02x%02x" % (color & 0xFF, (color >> 8) & 0xFF, (color >> 16) & 0xFF)


def _hex_to_rgb(hex_color):
    n = int(hex_color[1:], 16)
    return (n >> 16) & 0xFF, (n >> 8) & 0xFF, n & 0xFF


def _create_mark_dib():
    hdc = _gdi32.CreateCompatibleDC(0)
    if not hdc:
        return None
    bmi = _BITMAPINFOHEADER()
    bmi.biSize = ctypes.sizeof(_BITMAPINFOHEADER)
    bmi.biWidth = _MARK_W
    bmi.biHeight = -_MARK_H  # 负值表示自上而下
    bmi.biPlanes = 1
    bmi.biBitCount = 32
    bmi.biCompression = 0
    bits = ctypes.c_void_p()
    dib = _gdi32.CreateDIBSection(hdc, ctypes.byref(bmi), _DIB_RGB_COLORS,
                                  ctypes.byref(bits), None, 0)
    if not dib:
        _gdi32.DeleteDC(hdc)
        return None
    old = _gdi32.SelectObject(hdc, dib)
    return hdc, dib, bits.value, old


def _release_mark_dib(dib):
    """释放 _create_mark_dib 创建的位图与内存 DC，避免每次取色泄漏 GDI 对象。"""
    try:
        hdc, hbmp, _bits, old = dib
    except (TypeError, ValueError):
        return
    try:
        if old:
            _gdi32.SelectObject(hdc, old)
        _gdi32.DeleteObject(hbmp)
        _gdi32.DeleteDC(hdc)
    except Exception:
        pass


def _brush(color):
    return _gdi32.CreateSolidBrush(color)


def _pen(width, color):
    return _gdi32.CreatePen(0, width, color)


def _draw_mark(hdc, cursor_local, hex_color):
    """在 DIB 上画光标右下角的色块。"""
    hx, hy = cursor_local
    size = 30
    cx = hx + 16 if hx + 16 + size <= _MARK_W else hx - 16 - size
    cy = hy + 14 if hy + 14 + size <= _MARK_H else hy - 14 - size
    cx = max(2, min(cx, _MARK_W - size - 2))
    cy = max(2, min(cy, _MARK_H - size - 2))

    r, g, bl = _hex_to_rgb(hex_color)
    b = _brush(_rgb(r, g, bl))
    old = _gdi32.SelectObject(hdc, b)
    _gdi32.Rectangle(hdc, cx, cy, cx + size, cy + size)
    # 仍被选入 DC 的对象删除会静默失败并泄漏：先还原旧对象再删
    _gdi32.SelectObject(hdc, old)
    _gdi32.DeleteObject(b)

    # 描边不能带填充刷子，否则会把色块盖成白色
    null_brush = _gdi32.GetStockObject(_NULL_BRUSH)
    pen = _pen(2, _rgb(245, 248, 252))
    old_pen = _gdi32.SelectObject(hdc, pen)
    old_brush = _gdi32.SelectObject(hdc, null_brush)
    _gdi32.Rectangle(hdc, cx, cy, cx + size, cy + size)
    _gdi32.SelectObject(hdc, old_brush)
    _gdi32.SelectObject(hdc, old_pen)
    _gdi32.DeleteObject(pen)


def _alpha_from_pixels(bits):
    """GDI 不写 alpha 通道：把有颜色的像素标成不透明。"""
    buf = (ctypes.c_ubyte * (_MARK_W * _MARK_H * 4)).from_address(bits)
    for i in range(0, len(buf), 4):
        if buf[i] or buf[i + 1] or buf[i + 2]:
            buf[i + 3] = 255


def _register_classes():
    global _wndproc_ref
    if _wndproc_ref is not None:
        return

    def _wndproc(hwnd, msg, wparam, lparam):
        state = _state
        if msg == _WM_SETCURSOR:
            # 用 Windows 自带的十字光标，稳定且不依赖自绘
            _user32.SetCursor(_user32.LoadCursorW(None, ctypes.c_void_p(_IDC_CROSS)))
            return 1
        if msg == _WM_ERASEBKGND:
            return 1
        if msg == _WM_MOUSEMOVE:
            x = ctypes.c_short(lparam & 0xFFFF).value
            y = ctypes.c_short((lparam >> 16) & 0xFFFF).value
            _update_preview(state["vx"] + x, state["vy"] + y)
            return 0
        if msg in (_WM_LBUTTONDOWN, _WM_RBUTTONDOWN):
            x = ctypes.c_short(lparam & 0xFFFF).value
            y = ctypes.c_short((lparam >> 16) & 0xFFFF).value
            state["hex"] = pixel_hex(state["vx"] + x, state["vy"] + y)
            state["done"] = True
            _user32.DestroyWindow(state.get("hit") or hwnd)
            return 0
        if msg == _WM_TIMER:
            if _user32.GetAsyncKeyState(_VK_ESCAPE) & 0x8000 or time.time() > state["deadline"]:
                state["done"] = True
                _user32.DestroyWindow(state.get("hit") or hwnd)
            return 0
        if msg == _WM_DESTROY:
            _user32.PostQuitMessage(0)
            return 0
        return _user32.DefWindowProcW(hwnd, msg, wparam, lparam)

    _wndproc_ref = _WNDPROC(_wndproc)
    hinst = _kernel32.GetModuleHandleW(None)
    for name in (_class_hit, _class_mark):
        wc = _WNDCLASSW()
        wc.lpfnWndProc = ctypes.cast(_wndproc_ref, ctypes.c_void_p)
        wc.hInstance = hinst
        wc.lpszClassName = name
        _user32.RegisterClassW(ctypes.byref(wc))


def _update_preview(cursor_x, cursor_y):
    """刷新吸管与色卡：跟随光标、实时取色。"""
    state = _state
    if state.get("done") or not state.get("mark") or not state.get("dib"):
        return
    now = time.time()
    if now - state.get("painted", 0) < 0.03:
        return
    state["painted"] = now

    hex_color = pixel_hex(cursor_x, cursor_y) or "#000000"
    vx, vy = state["vx"], state["vy"]
    vw = _user32.GetSystemMetrics(_SM_CXVIRTUALSCREEN)
    vh = _user32.GetSystemMetrics(_SM_CYVIRTUALSCREEN)
    ox = max(vx, min(cursor_x - _TIP_X, vx + vw - _MARK_W))
    oy = max(vy, min(cursor_y - _TIP_Y, vy + vh - _MARK_H))

    hdc, _dib, bits, _old = state["dib"]
    ctypes.memset(bits, 0, _MARK_W * _MARK_H * 4)
    _draw_mark(hdc, (cursor_x - ox, cursor_y - oy), hex_color)
    _alpha_from_pixels(bits)

    hdc_screen = _user32.GetDC(0)
    try:
        blend = _BLENDFUNCTION(_AC_SRC_OVER, 0, 255, _AC_SRC_ALPHA)
        dst = wt.POINT(ox, oy)
        src = wt.POINT(0, 0)
        size = wt.SIZE(_MARK_W, _MARK_H)
        _user32.UpdateLayeredWindow(state["mark"], hdc_screen, ctypes.byref(dst), ctypes.byref(size),
                                   hdc, ctypes.byref(src), 0, ctypes.byref(blend), _ULW_ALPHA)
    finally:
        _user32.ReleaseDC(0, hdc_screen)


def pick_screen_color(timeout=30.0):
    """等一次点击并返回该点颜色；Esc、超时或创建窗口失败返回 None。"""
    global _state
    _register_classes()
    # 取色层必须按物理像素工作，否则高缩放下窗口位置与 GetPixel 会错位
    try:
        _user32.SetThreadDpiAwarenessContext(ctypes.c_void_p(_DPI_AWARE_PER_MONITOR_V2))
    except AttributeError:
        _user32.SetProcessDPIAware()

    vx = _user32.GetSystemMetrics(_SM_XVIRTUALSCREEN)
    vy = _user32.GetSystemMetrics(_SM_YVIRTUALSCREEN)
    vw = _user32.GetSystemMetrics(_SM_CXVIRTUALSCREEN)
    vh = _user32.GetSystemMetrics(_SM_CYVIRTUALSCREEN)
    _state = {
        "hex": None, "done": False, "vx": vx, "vy": vy,
        "deadline": time.time() + timeout, "painted": 0,
    }
    hinst = _kernel32.GetModuleHandleW(None)

    hit = _user32.CreateWindowExW(
        _WS_EX_TOPMOST | _WS_EX_LAYERED | _WS_EX_TOOLWINDOW, _class_hit, "JL-S 取色",
        _WS_POPUP, vx, vy, vw, vh, None, None, hinst, None,
    )
    if not hit:
        return None
    # alpha 必须是 1 而不是 0：alpha=0 的分层窗口会被系统当成穿透，收不到点击
    _user32.SetLayeredWindowAttributes(hit, 0, 1, _LWA_ALPHA)
    mark = _user32.CreateWindowExW(
        _WS_EX_TOPMOST | _WS_EX_LAYERED | _WS_EX_TOOLWINDOW, _class_mark, "JL-S 取色跟随",
        _WS_POPUP, 0, 0, _MARK_W, _MARK_H, None, None, hinst, None,
    )
    _state["hit"] = hit
    _state["mark"] = mark
    if mark:
        dib = _create_mark_dib()
        if dib:
            _state["dib"] = dib
        _user32.SetWindowPos(mark, _HWND_TOPMOST, 0, 0, 0, 0, _SWP_NOSIZE | _SWP_NOACTIVATE)
        _user32.ShowWindow(mark, _SW_SHOWNOACTIVATE)

    _user32.ShowWindow(hit, _SW_SHOWNOACTIVATE)
    _user32.SetTimer(hit, _TIMER_ID, _TIMER_MS, None)

    pos = wt.POINT()
    _user32.GetCursorPos(ctypes.byref(pos))
    _update_preview(pos.x, pos.y)

    try:
        msg = _MSGW()
        while _user32.GetMessageW(ctypes.byref(msg), None, 0, 0) > 0:
            _user32.TranslateMessage(ctypes.byref(msg))
            _user32.DispatchMessageW(ctypes.byref(msg))
    finally:
        if _user32.IsWindow(hit):
            _user32.KillTimer(hit, _TIMER_ID)
            _user32.DestroyWindow(hit)
        if mark and _user32.IsWindow(mark):
            _user32.DestroyWindow(mark)
        dib = _state.pop("dib", None)
        if dib:
            _release_mark_dib(dib)
    return _state.get("hex")
