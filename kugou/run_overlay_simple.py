# -*- coding: utf-8 -*-
"""最小 overlay 测试：PyInstaller 打包后调 app.run_overlay 但精简到最小"""
import sys, os, json, threading, time, ctypes
from pathlib import Path

# 让它能像 PyInstaller bootloader 一样跑
import sys as _sys
if getattr(_sys, 'frozen', False):
    _bundle_dir = os.path.dirname(_sys.executable)
    _data_dir = os.path.join(os.environ.get('LOCALAPPDATA', _bundle_dir), 'DouyinLiveSing', 'Kugou')
else:
    _bundle_dir = os.path.dirname(os.path.abspath(__file__))
    _data_dir = os.path.join(os.environ.get('LOCALAPPDATA', os.path.dirname(_bundle_dir)), 'DouyinLiveSing', 'Kugou')

os.makedirs(_data_dir, exist_ok=True)
public_dir = os.path.join(_bundle_dir, 'public')
CONFIG_PATH = os.path.join(_data_dir, 'config.json')
STATE_PATH = os.path.join(_data_dir, 'state.json')
WORKER_LOG = os.path.join(_data_dir, 'worker.err.log')

errf = open(WORKER_LOG.replace('worker.err.log', 'overlay.err.log'), 'a', encoding='utf-8')

print(f"[overlay] frozen={getattr(sys, 'frozen', False)}", file=errf, flush=True)
print(f"[overlay] bundle_dir={_bundle_dir}", file=errf, flush=True)
print(f"[overlay] public_dir={public_dir}", file=errf, flush=True)
print(f"[overlay] data_dir={_data_dir}", file=errf, flush=True)
print(f"[overlay] sys.argv={sys.argv}", file=errf, flush=True)

# 传 parent_pid
parent_pid = None
if "--overlay" in sys.argv:
    idx = sys.argv.index("--overlay")
    if idx + 1 < len(sys.argv):
        parent_pid = sys.argv[idx + 1]

print(f"[overlay] parent_pid={parent_pid}", file=errf, flush=True)

print("[overlay] import webview...", file=errf, flush=True)
import webview

# guard
def _guard():
    if not parent_pid:
        print("[overlay] guard: no parent_pid, skip", file=errf, flush=True)
        return
    print(f"[overlay] guard start, watching pid={parent_pid}", file=errf, flush=True)
    kernel32 = ctypes.windll.kernel32
    while True:
        time.sleep(2.0)
        h = kernel32.OpenProcess(0x100000, False, int(parent_pid))
        if not h:
            print("[overlay] guard: parent gone (OpenProcess failed)", file=errf, flush=True)
            break
        code = ctypes.c_ulong()
        kernel32.GetExitCodeProcess(h, ctypes.byref(code))
        kernel32.CloseHandle(h)
        if code.value != 259:
            print(f"[overlay] guard: parent exited code={code.value}", file=errf, flush=True)
            break
    print("[overlay] guard: self-exit", file=errf, flush=True)
    os._exit(0)

threading.Thread(target=_guard, daemon=True).start()

class SimpleApi:
    def __init__(self):
        self._window = None
    def get_state(self):
        out = {}
        try:
            with open(CONFIG_PATH, "r", encoding="utf-8") as f:
                out.update(json.load(f))
        except Exception:
            pass
        try:
            with open(STATE_PATH, "r", encoding="utf-8") as f:
                out.update(json.load(f))
        except Exception:
            pass
        out["overlay_open"] = True
        out["version"] = "1.0.0"
        return json.dumps(out, ensure_ascii=False)
    def set_overlay_size(self, w, h):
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

api = SimpleApi()
url = Path(os.path.join(public_dir, "overlay.html")).as_uri()
print(f"[overlay] url={url}", file=errf, flush=True)

print("[overlay] create_window...", file=errf, flush=True)
win = webview.create_window(
    "个性化歌唱 · 歌词浮窗", url,
    width=1024, height=320, x=80, y=380,
    frameless=True, transparent=True, easy_drag=True,
    resizable=True, on_top=True, js_api=api,
)
api._window = win
print("[overlay] create_window OK, webview.start()...", file=errf, flush=True)
webview.start()
print("[overlay] webview.start() returned", file=errf, flush=True)
