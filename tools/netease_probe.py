# -*- coding: utf-8 -*-
"""网易云音乐 Windows 版「只读诊断探针」。

目的：在不动客户端文件、不注入、不读进程内存的前提下，取证判断
「是否存在可外部只读获取实时播放进度」的合规通道。

覆盖六层：
1. 进程：PID、启动参数、父进程、已加载模块（cloudmusic.dll / libcef.dll）
2. 网络：本进程的本地监听端口、127.0.0.1 连接、命名管道
3. 系统接口：GSMTC 会话字段（歌名/歌手/状态/timeline）
4. UI 自动化：控件树中的滑块、时间文本、进度条几何（仅诊断，不当采集方案）
5. 本地数据：数据目录写入行为，重点看 webdb.dat / playingList / WAL
6. 调试通道：9222 / 9223 / 20017 等端口是否为 CDP，能否枚举页面
7. 静态字符串：安装目录里的 audioplayer / onPlayProgress / remote-debugging 等线索

用法：
    python tools/netease_probe.py
    python tools/netease_probe.py --watch 30 --static --out tools/netease_probe_report.json

约束：本探针只做读取与枚举；不调用 CDP 的 Runtime.evaluate，不读写进程内存，
不改任何客户端文件。
"""
import argparse
import ctypes
import json
import os
import re
import socket
import subprocess
import sys
import threading
import time
from ctypes import wintypes

PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
PROCESS_VM_READ = 0x0010
PROCESS_QUERY_INFORMATION = 0x0400
LIST_MODULES_ALL = 0x03
MAX_PATH = 260

CDP_PORTS = (9222, 9223, 20017)
FILE_BUDGET = 20000
UIA_NODE_BUDGET = 4000
TIME_RE = re.compile(r"^\d{1,2}:\d{2}$")
# CIM 的 MSFT_NetTCPConnection.State 序列化成数字，需要映射回名称
TCP_STATE = {
    1: "Closed", 2: "Listen", 3: "SynSent", 4: "SynReceived", 5: "Established",
    6: "FinWait1", 7: "FinWait2", 8: "CloseWait", 9: "Closing", 10: "LastAck",
    11: "TimeWait", 12: "DeleteTCB", 100: "Bound",
}

# WinDLL 实例必须缓存：argtypes 设置在实例上，每次重新创建会丢失签名
_K32 = ctypes.WinDLL("kernel32", use_last_error=True)
_PSAPI = ctypes.WinDLL("psapi")


# ---------------------------------------------------------------- 基础工具
def _k32():
    return _K32


def _psapi():
    return _PSAPI


def _configure():
    """显式声明 Win32 签名：64 位下 HANDLE / 模块句柄按默认 c_int 传会被截断。"""
    k32 = _k32()
    psapi = _psapi()
    k32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    k32.OpenProcess.restype = wintypes.HANDLE
    k32.CloseHandle.argtypes = [wintypes.HANDLE]
    k32.CloseHandle.restype = wintypes.BOOL
    k32.QueryFullProcessImageNameW.argtypes = [
        wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR,
        ctypes.POINTER(wintypes.DWORD)]
    k32.QueryFullProcessImageNameW.restype = wintypes.BOOL
    psapi.EnumProcesses.argtypes = [ctypes.POINTER(wintypes.DWORD),
                                   wintypes.DWORD, ctypes.POINTER(wintypes.DWORD)]
    psapi.EnumProcesses.restype = wintypes.BOOL
    psapi.EnumProcessModulesEx.argtypes = [
        wintypes.HANDLE, ctypes.POINTER(ctypes.c_void_p), wintypes.DWORD,
        ctypes.POINTER(wintypes.DWORD), wintypes.DWORD]
    psapi.EnumProcessModulesEx.restype = wintypes.BOOL
    psapi.GetModuleBaseNameW.argtypes = [
        wintypes.HANDLE, ctypes.c_void_p, wintypes.LPWSTR, wintypes.DWORD]
    psapi.GetModuleBaseNameW.restype = wintypes.DWORD


def _open_process(pid, access):
    h = _k32().OpenProcess(access, False, pid)
    return h or None


def _image_path(pid):
    h = _open_process(pid, PROCESS_QUERY_LIMITED_INFORMATION)
    if not h:
        return ""
    try:
        buf = ctypes.create_unicode_buffer(MAX_PATH * 2)
        size = wintypes.DWORD(len(buf))
        if _k32().QueryFullProcessImageNameW(h, 0, buf, ctypes.byref(size)):
            return buf.value
        return ""
    finally:
        _k32().CloseHandle(h)


def list_processes():
    """枚举进程 pid（psapi.EnumProcesses）。"""
    psapi = _psapi()
    count = 4096
    while True:
        arr = (wintypes.DWORD * count)()
        needed = wintypes.DWORD()
        if not psapi.EnumProcesses(arr, ctypes.sizeof(arr), ctypes.byref(needed)):
            return []
        n = needed.value // ctypes.sizeof(wintypes.DWORD)
        if n < count:
            return [int(arr[i]) for i in range(n)]
        count *= 2


def _run_ps(script, timeout=20):
    """执行 PowerShell 并尽量按 UTF-8 解码。"""
    prefix = "[Console]::OutputEncoding=[Text.Encoding]::UTF8;"
    cmd = ["powershell", "-NoProfile", "-NonInteractive", "-Command", prefix + script]
    try:
        out = subprocess.run(cmd, capture_output=True, timeout=timeout,
                             creationflags=0x08000000)
    except Exception as e:
        return None, f"powershell failed: {e!r}"
    text = out.stdout.decode("utf-8", "replace").strip()
    if out.returncode != 0 and not text:
        return None, out.stderr.decode("utf-8", "replace").strip()[:300]
    return text, ""


def _ps_json(script, timeout=20):
    text, err = _run_ps(script + " | ConvertTo-Json -Compress -Depth 5", timeout)
    if not text:
        return None, err or "empty output"
    try:
        return json.loads(text), ""
    except Exception as e:
        return None, f"json decode failed: {e!r}: {text[:200]}"


# ---------------------------------------------------------------- 1. 进程
def probe_process():
    info = {"pids": [], "all_pids": [], "instances": [], "modules": {}, "exe_path": ""}
    for pid in list_processes():
        path = _image_path(pid)
        base = os.path.basename(path).lower() if path else ""
        if base.startswith("cloudmusic"):
            info["all_pids"].append(pid)
            if base == "cloudmusic.exe":
                info["pids"].append(pid)
                info["exe_path"] = path
    if not info["pids"]:
        return info

    data, err = _ps_json(
        "Get-CimInstance Win32_Process -Filter \"Name='cloudmusic.exe'\" | "
        "Select-Object ProcessId,ParentProcessId,CreationDate,CommandLine")
    if data is None:
        info["cmdline_error"] = err
    else:
        info["instances"] = data if isinstance(data, list) else [data]

    # 已加载模块：只取基名，用于确认 cloudmusic.dll / libcef.dll 是否在位
    target = info["pids"][0]
    h = _open_process(target, PROCESS_QUERY_INFORMATION | PROCESS_VM_READ)
    if h:
        try:
            psapi = _psapi()
            mods = (ctypes.c_void_p * 1024)()
            needed = wintypes.DWORD()
            if psapi.EnumProcessModulesEx(h, mods, ctypes.sizeof(mods),
                                          ctypes.byref(needed), LIST_MODULES_ALL):
                total = needed.value // ctypes.sizeof(ctypes.c_void_p)
                names = []
                for i in range(min(total, 1024)):
                    buf = ctypes.create_unicode_buffer(MAX_PATH)
                    if psapi.GetModuleBaseNameW(h, mods[i], buf, MAX_PATH):
                        names.append(buf.value)
                info["modules"] = {
                    "count": total,
                    "has_cloudmusic_dll": any(n.lower() == "cloudmusic.dll" for n in names),
                    "has_libcef": any(n.lower() == "libcef.dll" for n in names),
                    "sample": names[:25],
                }
        finally:
            _k32().CloseHandle(h)
    return info


# ---------------------------------------------------------------- 2. 网络 / IPC
def probe_sockets(pids):
    result = {"listening": [], "loopback": [], "remote_count": 0, "raw_error": ""}
    if not pids:
        return result
    script = ("Get-NetTCPConnection -ErrorAction SilentlyContinue | "
              "Where-Object { " + " -or ".join(f"$_.OwningProcess -eq {p}" for p in pids) +
              " } | Select-Object LocalAddress,LocalPort,RemoteAddress,RemotePort,State")
    data, err = _ps_json(script)
    if data is None:
        result["raw_error"] = err
        return result
    rows = data if isinstance(data, list) else [data]
    for row in rows:
        state = row.get("State")
        if isinstance(state, int):
            state = TCP_STATE.get(state, str(state))
        state = str(state)
        local = str(row.get("LocalAddress", ""))
        remote = str(row.get("RemoteAddress", ""))
        item = {"local": f"{local}:{row.get('LocalPort')}",
                "remote": f"{remote}:{row.get('RemotePort')}",
                "state": state}
        if state.lower() == "listen":
            result["listening"].append(item)
        elif remote.startswith("127.") or remote in ("::1", "0.0.0.0"):
            result["loopback"].append(item)
        else:
            result["remote_count"] += 1
    return result


def probe_pipes():
    found = {"total": 0, "candidates": [], "error": ""}
    try:
        names = os.listdir("\\\\.\\pipe\\")
    except Exception as e:
        found["error"] = repr(e)
        return found
    found["total"] = len(names)
    lowered = ("cloudmusic", "orpheus", "netease", "163", "music", "cloud")
    found["candidates"] = sorted(n for n in names if any(k in n.lower() for k in lowered))
    return found


# ---------------------------------------------------------------- 3. GSMTC
def _await_winrt(op, timeout=3.0):
    ev = threading.Event()
    box = {}

    def on_done(operation, status):
        try:
            box["r"] = operation.get_results()
        except Exception as e:
            box["e"] = e
        ev.set()

    op.completed = on_done
    if not ev.wait(timeout):
        raise TimeoutError("winrt op timeout")
    if "e" in box:
        raise box["e"]
    return box["r"]


def probe_gsmtc():
    out = {"sessions": [], "error": ""}
    try:
        from winsdk.windows.media.control import (
            GlobalSystemMediaTransportControlsSessionManager as SessionManager,
        )
    except Exception as e:
        out["error"] = f"winsdk unavailable: {e!r}"
        return out
    try:
        mgr = _await_winrt(SessionManager.request_async(), timeout=5)
        for s in mgr.get_sessions():
            item = {"aumid": s.source_app_user_model_id}
            try:
                info = s.get_playback_info()
                item["status"] = str(info.playback_status)
            except Exception as e:
                item["status_error"] = repr(e)
            try:
                props = _await_winrt(s.try_get_media_properties_async(), timeout=3)
                item.update({
                    "title": props.title,
                    "artist": props.artist,
                    "album": getattr(props, "album_title", None),
                    "track_number": getattr(props, "track_number", None),
                })
            except Exception as e:
                item["props_error"] = repr(e)
            try:
                tl = s.get_timeline_properties()
                item["timeline"] = {
                    "position_ms": int(tl.position.total_seconds() * 1000) if tl.position else None,
                    "end_ms": int(tl.end_time.total_seconds() * 1000) if tl.end_time else None,
                    "last_updated": str(tl.last_updated_time),
                }
            except Exception as e:
                item["timeline_error"] = repr(e)
            out["sessions"].append(item)
    except Exception as e:
        out["error"] = repr(e)
    return out


# ---------------------------------------------------------------- 4. UIA
def probe_uia(pids, geometry_seconds=2.5):
    out = {"window": "", "class": "", "nodes": 0, "sliders": [], "time_texts": [],
           "progress_groups": [], "geometry": [], "error": ""}
    if not pids:
        return out
    try:
        import uiautomation as auto
    except Exception as e:
        out["error"] = f"uiautomation unavailable: {e!r}"
        return out
    try:
        with auto.UIAutomationInitializerInThread():
            target = None
            for w in auto.GetRootControl().GetChildren():
                try:
                    if w.ProcessId in pids and w.Name:
                        target = w
                        break
                except Exception:
                    continue
            if target is None:
                out["error"] = "window not found"
                return out
            out["window"] = target.Name
            out["class"] = target.ClassName
            queue = [target]
            n = 0
            bar = None
            while queue and n < UIA_NODE_BUDGET:
                c = queue.pop(0)
                n += 1
                try:
                    ctype = c.ControlTypeName
                    name = c.Name or ""
                    if ctype == "SliderControl":
                        item = {"name": name, "class": c.ClassName}
                        try:
                            rv = c.GetRangeValuePattern()
                            item["value"] = rv.Value if rv else None
                            item["max"] = rv.Maximum if rv else None
                        except Exception as e:
                            item["range_error"] = repr(e)
                        out["sliders"].append(item)
                    elif ctype == "TextControl" and name and TIME_RE.match(name):
                        out["time_texts"].append(name)
                    if name == "播放进度调节":
                        bar = c
                        r = c.BoundingRectangle
                        out["progress_groups"].append(
                            {"name": name, "left": r.left, "right": r.right})
                except Exception:
                    pass
                try:
                    queue.extend(c.GetChildren())
                except Exception:
                    pass
            out["nodes"] = n
            if bar is not None:
                deadline = time.time() + geometry_seconds
                while time.time() < deadline:
                    try:
                        kids = []
                        for c in bar.GetChildren():
                            r = c.BoundingRectangle
                            kids.append({"type": c.ControlTypeName,
                                         "left": r.left, "right": r.right})
                        out["geometry"].append({"t": round(time.time() % 1000, 1), "kids": kids})
                    except Exception:
                        pass
                    time.sleep(0.8)
    except Exception as e:
        out["error"] = repr(e)
    return out


# ---------------------------------------------------------------- 5. 本地文件
WATCH_ROOT = os.path.expandvars(r"%LOCALAPPDATA%\NetEase\CloudMusic")
WATCH_SKIP = {"cache", "temp"}


def _snapshot_tree(root, budget=FILE_BUDGET):
    snap = {}
    if not os.path.isdir(root):
        return snap
    for base, dirs, files in os.walk(root):
        dirs[:] = [d for d in dirs if d.lower() not in WATCH_SKIP]
        for name in files:
            if len(snap) >= budget:
                return snap
            path = os.path.join(base, name)
            try:
                st = os.stat(path)
                snap[path] = (st.st_mtime_ns, st.st_size)
            except Exception:
                continue
    return snap


def probe_files(seconds=12):
    out = {"root": WATCH_ROOT, "seconds": seconds, "changed": [], "error": ""}
    first = _snapshot_tree(WATCH_ROOT)
    if not first:
        out["error"] = "data dir not found or empty"
        return out
    counts = {}
    deadline = time.time() + seconds
    prev = first
    while time.time() < deadline:
        time.sleep(1.0)
        cur = _snapshot_tree(WATCH_ROOT)
        for path, sig in cur.items():
            if prev.get(path) != sig:
                counts[path] = counts.get(path, 0) + 1
        prev = cur
    out["changed"] = sorted(
        ({"path": p, "changes": c} for p, c in counts.items()),
        key=lambda x: -x["changes"])
    return out


# ---------------------------------------------------------------- 6. CDP
def _http_get(port, path, timeout=1.0):
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=timeout) as s:
            s.settimeout(timeout)
            req = (f"GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n"
                   "Connection: close\r\nAccept: */*\r\n\r\n")
            s.sendall(req.encode())
            chunks = []
            while True:
                chunk = s.recv(65536)
                if not chunk:
                    break
                chunks.append(chunk)
        raw = b"".join(chunks)
        head, _, body = raw.partition(b"\r\n\r\n")
        status = head.split(b"\r\n", 1)[0].decode("latin-1", "replace")
        return {"status": status, "body": body[:600].decode("utf-8", "replace")}
    except Exception as e:
        return {"status": "error", "body": repr(e)}


def probe_cdp(extra_ports):
    ports = sorted(set(CDP_PORTS) | set(extra_ports))
    out = {"ports": {}, "cdp_found": False, "targets": []}
    for port in ports:
        entry = {"version": _http_get(port, "/json/version"),
                 "targets": _http_get(port, "/json/list")}
        if "Chrome" in entry["version"].get("body", "") or \
                entry["version"].get("status", "").startswith("HTTP/1.1 200"):
            out["cdp_found"] = True
        out["ports"][str(port)] = entry
    return out


# ---------------------------------------------------------------- 7. 静态字符串
STATIC_KEYWORDS = (
    b"audioplayer",
    b"onPlayProgress",
    b"playProgress",
    b"registerCall",
    b"remote-debugging-port",
    b"20017",
    b"orpheus",
)
STATIC_MAX_MB = 40


def _search_bytes(data, needle):
    pos = data.find(needle)
    return pos


def probe_static(install_dir, include_utf16=True):
    out = {"dir": install_dir, "files": [], "error": ""}
    if not os.path.isdir(install_dir):
        out["error"] = "install dir not found"
        return out
    needles = []
    for kw in STATIC_KEYWORDS:
        needles.append((kw.decode(), kw))
        if include_utf16:
            needles.append((kw.decode() + " (utf16)", kw.decode().encode("utf-16-le")))
    limit = STATIC_MAX_MB * 1024 * 1024
    for name in sorted(os.listdir(install_dir)):
        path = os.path.join(install_dir, name)
        try:
            if not os.path.isfile(path) or os.path.getsize(path) > limit:
                continue
        except Exception:
            continue
        hits = {}
        try:
            with open(path, "rb") as f:
                data = f.read()
        except Exception:
            continue
        for label, needle in needles:
            pos = _search_bytes(data, needle)
            if pos >= 0:
                hits[label] = data.count(needle)
        if hits:
            out["files"].append({"name": name, "hits": hits})
    return out


# ---------------------------------------------------------------- 汇总
def summarize(report):
    lines = []
    proc = report["process"]
    gsmtc = report["gsmtc"]
    uia = report["uia"]
    socks = report["sockets"]
    cdp = report["cdp"]
    files = report["files"]

    lines.append(f"[进程] cloudmusic.exe PID: {proc['pids'] or '未运行'}")
    lines.append(f"[模块] cloudmusic.dll={proc.get('modules', {}).get('has_cloudmusic_dll')} "
                 f"libcef.dll={proc.get('modules', {}).get('has_libcef')}")

    session = next((s for s in gsmtc["sessions"] if "cloudmusic" in str(s.get("aumid", "")).lower()), None)
    if session:
        tl = session.get("timeline") or {}
        lines.append(f"[GSMTC] {session.get('title')} / {session.get('artist')} "
                     f"status={session.get('status')} pos={tl.get('position_ms')} end={tl.get('end_ms')} "
                     f"updated={tl.get('last_updated')}")
    else:
        lines.append("[GSMTC] 未找到 cloudmusic 会话")

    lines.append(f"[UIA] 节点={uia['nodes']} 滑块={len(uia['sliders'])} "
                 f"时间文本={len(uia['time_texts'])} 进度条分组={len(uia['progress_groups'])}")
    if uia["progress_groups"]:
        lines.append("[UIA] 进度条只有几何宽度可比（无 RangeValue / 无时间文本），"
                     "仅作诊断记录，不作为采集方案")
    lines.append(f"[端口] 监听={[x['local'] for x in socks['listening']]} "
                 f"环回连接={len(socks['loopback'])} 远端={socks['remote_count']}")
    lines.append(f"[CDP] 可用={cdp['cdp_found']}")
    hot = [c for c in files.get("changed", []) if "webdb" in c["path"].lower()
           or "playing" in c["path"].lower() or "recent" in c["path"].lower()]
    lines.append(f"[文件] 观察到 {len(files.get('changed', []))} 个文件变化；关键路径: "
                 f"{[(os.path.basename(c['path']), c['changes']) for c in hot] or '无'}")
    if report.get("static", {}).get("files"):
        hits = {f["name"]: f["hits"] for f in report["static"]["files"]}
        lines.append(f"[静态] 命中文件: {hits}")
    return "\n".join(lines)


def main():
    parser = argparse.ArgumentParser(description="网易云音乐只读诊断探针")
    parser.add_argument("--watch", type=int, default=12, help="文件观察秒数（0 表示跳过）")
    parser.add_argument("--static", action="store_true", help="扫描安装目录字符串")
    parser.add_argument("--install-dir", default=r"C:\Program Files\NetEase\CloudMusic")
    parser.add_argument("--out", default="", help="把完整报告写入 JSON 文件")
    args = parser.parse_args()

    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")

    _configure()
    report = {"ts": time.strftime("%Y-%m-%d %H:%M:%S")}
    print("[1/7] 进程与模块 ...")
    report["process"] = probe_process()
    pids = report["process"]["pids"]
    sock_pids = report["process"]["all_pids"] or pids
    print("[2/7] 端口与命名管道 ...")
    report["sockets"] = probe_sockets(sock_pids)
    report["pipes"] = probe_pipes()
    print("[3/7] GSMTC ...")
    report["gsmtc"] = probe_gsmtc()
    print("[4/7] UIA 控件树 ...")
    report["uia"] = probe_uia(pids)
    print("[5/7] 本地数据写入行为 ...")
    report["files"] = probe_files(args.watch) if args.watch > 0 else {"skipped": True}
    print("[6/7] 本地调试端口 ...")
    report["cdp"] = probe_cdp([int(x["local"].rsplit(":", 1)[1])
                               for x in report["sockets"]["listening"]
                               if x["local"].startswith("127.")])
    if args.static:
        print("[7/7] 安装目录字符串扫描 ...")
        report["static"] = probe_static(args.install_dir)

    print("\n===== 诊断结论 =====")
    print(summarize(report))
    print("\n注：探针未执行 CDP Runtime.evaluate、未读取进程内存、未修改客户端文件。")

    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            json.dump(report, f, ensure_ascii=False, indent=2)
        print(f"\n完整报告已写入 {args.out}")


if __name__ == "__main__":
    main()
