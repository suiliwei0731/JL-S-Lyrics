# -*- coding: utf-8 -*-
"""
简流歌词工具（正式版）主程序
- 默认模式（无参数）：启动控制台窗口，歌词浮窗由控制台按「开启歌词窗口」按钮触发
- --overlay <parent_pid>：独立歌词浮窗进程（由控制台 subprocess 拉起），
  这样两个窗口的 exe 名不同，抖音直播伴侣可用「添加素材 → 游戏进程」选择浮窗对应的
  `简流个性化歌词窗口.exe` 捕获

两个窗口读同一份 state.json（播放器状态）和 config.json（UI 配置），松耦合。
控制台 / 浮窗的 JS Api 与窗口辅助拆分到 ui/ 包；本文件只负责进程入口与模式分派。
"""
import os
import sys
import time
import ctypes
import threading
from pathlib import Path

from app_paths import FRONTEND_DIR, CONFIG_PATH, OVERLAY_LOG

from core import config, ipc
from core.config import DEFAULTS
from core.logging_setup import setup_logging
from ui.console_api import Api
from ui.overlay_api import OverlayApi
from ui.window import _enable_true_transparency, _set_app_user_model_id, enable_taskbar_minimize

# 窗口/任务栏图标：放在 frontend 下，源码运行与打包后都能直接读到
ICON_PATH = os.path.join(FRONTEND_DIR, "app.ico")


def main():
    setup_logging("console")
    _set_app_user_model_id("Console")
    import webview

    api = Api()
    console_url = Path(os.path.join(FRONTEND_DIR, "console.html")).as_uri()

    console = webview.create_window(
        "简流个性化歌词控制台",
        console_url,
        width=825,
        height=720,
        frameless=True,
        transparent=True,
        easy_drag=False,
        resizable=False,
        js_api=api,
    )
    api._console_window = console
    # 页面加载完成后注册歌词列表的原生拖入（需要 DOM 就绪才能拿到完整文件路径）
    console.events.loaded += api.attach_lyric_drop
    # 无边框窗口先补 WS_MINIMIZEBOX，让任务栏图标可以点击最小化 / 还原；
    # 必须在 DWM 玻璃之前应用，避免样式变更影响透明渲染
    console.events.before_show += lambda: enable_taskbar_minimize(console)
    # 透明窗体 + DWM 玻璃：页面只画中间那张圆角卡片，四角露出桌面
    _enable_true_transparency(console, False)

    def _on_console_closing():
        threading.Thread(target=api.stop_overlay, daemon=True).start()

    console.events.closing += _on_console_closing
    webview.start(icon=ICON_PATH if os.path.isfile(ICON_PATH) else None)


def run_overlay(parent_pid=None):
    setup_logging("overlay")
    _set_app_user_model_id("Overlay")
    import webview
    import faulthandler

    try:
        _errf = open(OVERLAY_LOG, "a", encoding="utf-8")
        faulthandler.enable(_errf, all_threads=True)
    except Exception:
        pass

    def _parent_guard():
        if not parent_pid:
            return
        ppid = int(parent_pid)
        kernel32 = ctypes.windll.kernel32
        # 显式声明 Win32 签名：句柄在 64 位下不能按默认 c_int 传递/返回
        kernel32.OpenProcess.argtypes = [ctypes.c_uint32, ctypes.c_int, ctypes.c_uint32]
        kernel32.OpenProcess.restype = ctypes.c_void_p
        kernel32.GetExitCodeProcess.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_uint32)]
        kernel32.GetExitCodeProcess.restype = ctypes.c_int
        kernel32.CloseHandle.argtypes = [ctypes.c_void_p]
        kernel32.CloseHandle.restype = ctypes.c_int
        while True:
            time.sleep(2.0)
            # PROCESS_QUERY_LIMITED_INFORMATION：与 worker 的父进程探活一致
            h = kernel32.OpenProcess(0x1000, False, ppid)
            if not h:
                break
            code = ctypes.c_uint32()
            kernel32.GetExitCodeProcess(h, ctypes.byref(code))
            kernel32.CloseHandle(h)
            if code.value != 259:
                break
        os._exit(0)

    threading.Thread(target=_parent_guard, daemon=True).start()

    saved = ipc.read_json(CONFIG_PATH)
    cfg = dict(DEFAULTS)
    if isinstance(saved, dict):
        cfg.update(saved)
    click_through = bool(cfg.get("click_through"))
    topmost = bool(cfg.get("topmost"))

    # 布局模式决定浮窗页面：基础模式是常规歌词页，动效模式是某套特效的独立页面，
    # 且窗口尺寸由该特效固定（动效模式下不随内容变化）。
    page, size = config.motion_effect_spec(cfg)
    is_motion = page is not None
    if page is None:
        page, size = "overlay.html", (900, 300)

    api = OverlayApi()
    api._ct_applied = click_through
    api._tm_applied = topmost
    api._page_applied = page
    api._last_w, api._last_h = size
    url = Path(os.path.join(FRONTEND_DIR, *page.split("/"))).as_uri()

    win = webview.create_window(
        "简流个性化歌词窗口",
        url,
        width=size[0],
        height=size[1],
        x=80,
        y=380,
        frameless=True,
        transparent=True,
        # 拖动交给 begin_drag（Python 侧跟随鼠标）：pywebview 自带 JS 拖拽
        # 在缩放屏上会传入空坐标，导致 SetWindowPos 报错且窗口不动
        easy_drag=False,
        # 默认不置顶：允许被其他窗口遮挡，避免挡住主播的其他软件操作
        resizable=False,
        on_top=topmost,
        js_api=api,
    )
    api._window = win

    # pywebview 在非 100% DPI 下创建出的窗口尺寸与请求值对不上（本机 150%：
    # 请求 672×378 实际得到 658×341 CSS），而运行时切换尺寸走的是显式 SetWindowPos。
    # 动效页尺寸由特效固定，这里在窗口显示后按同一路径拉齐，保证首帧就是设计尺寸。
    if is_motion:
        win.events.before_show += lambda: api._apply_overlay_size()

    _enable_true_transparency(win, click_through)

    webview.start(icon=ICON_PATH if os.path.isfile(ICON_PATH) else None)


def run_worker():
    setup_logging("worker")
    from player.worker import main as worker_main

    worker_main()


def dispatch(argv=None):
    """命令行模式分派：--worker / --overlay <parent_pid> / 默认控制台。"""
    args = list(sys.argv[1:] if argv is None else argv)
    if "--worker" in args:
        run_worker()
    elif "--overlay" in args:
        parent_pid = None
        idx = args.index("--overlay")
        if idx + 1 < len(args):
            parent_pid = args[idx + 1]
        run_overlay(parent_pid)
    else:
        main()


if __name__ == "__main__":
    dispatch()
