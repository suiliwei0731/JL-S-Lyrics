import sys, os, time
sys.path.insert(0, 'kugou')
os.chdir('kugou')

# 1. 启动控制台（用 runw.exe 模拟，但我们其实可以直接用 run_overlay）
#    或者更简单：直接测试 start_overlay 的行为

# 直接从打包路径 import app 调 start_overlay
# 但我们在源码目录，所以调源码的 Api
from app import Api
api = Api()

print(f'before: _overlay_proc={api._overlay_proc}', flush=True)
r = api.start_overlay()
print(f'start_overlay returned: {r!r}', flush=True)
print(f'after: _overlay_proc={api._overlay_proc}', flush=True)

if api._overlay_proc:
    print(f'  PID={api._overlay_proc.pid}  poll()={api._overlay_proc.poll()}', flush=True)

time.sleep(4)
print(f'after 4s: poll()={api._overlay_proc.poll()}', flush=True)

# 看当前所有进程
import subprocess
out = subprocess.check_output(['tasklist', '/fi', 'imagename eq DouyinLiveSing-Kugou.exe', '/fo', 'csv'], text=True)
print(out)
out2 = subprocess.check_output(['tasklist', '/fi', 'imagename eq DouyinLiveSing-Kugou-Overlay.exe', '/fo', 'csv'], text=True)
print(out2)

if api._overlay_proc:
    api.stop_overlay()
