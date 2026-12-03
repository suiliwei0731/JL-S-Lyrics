import subprocess, sys, time, os

distDir = r'kugou\dist\DouyinLiveSing-Kugou'
overlay = os.path.join(distDir, 'DouyinLiveSing-Kugou-Overlay.exe')
parentPid = 99999  # 不存在 → guard 应该立刻自杀
cwd = os.path.join(os.environ['LOCALAPPDATA'], 'DouyinLiveSing', 'Kugou')

print(f'overlay exe: {overlay}  exists={os.path.exists(overlay)}', flush=True)
print(f'cwd: {cwd}', flush=True)

proc = subprocess.Popen(
    [overlay, '--overlay', str(parentPid)],
    cwd=cwd,
    stdout=subprocess.PIPE, stderr=subprocess.PIPE,
)

time.sleep(3)
print(f'After 3s: PID={proc.pid}  poll()={proc.poll()}', flush=True)

if proc.poll() is not None:
    print(f'Process exited with code {proc.returncode}', flush=True)
    out, err = proc.communicate(timeout=1)
    print(f'--- stdout ---')
    print(out.decode(errors='replace'))
    print(f'--- stderr ---')
    print(err.decode(errors='replace'))
else:
    print('Process still alive, killing...', flush=True)
    proc.kill()
    out, err = proc.communicate(timeout=1)
    print(f'stdout: {out[:500]!r}')
    print(f'stderr: {err[:500]!r}')
