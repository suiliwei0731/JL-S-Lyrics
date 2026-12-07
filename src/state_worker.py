# -*- coding: utf-8 -*-
"""
状态采集子进程（被 app.py 以子进程方式拉起）。
职责：轮询播放器（GSMTC 歌名 + UIA / timeline 实时进度 + lrclib 歌词），把快照原子写入 state.json。
为什么独立进程：UIA 的 COM 调用（枚举播放器子控件）会偶发永久阻塞并持有 GIL，
同进程内无法中断，会冻住整个 UI。放到子进程后，主进程用看门狗杀进程重启即可，
主 UI 永不冻结。

命令通道：主进程写 cmd.json（refresh / set_lines），本子进程每 tick 读取并清除。
"""
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from player_state import PlayerState
from players import read_player_id
from app_paths import STATE_PATH, CMD_PATH, DATA_DIR

os.makedirs(DATA_DIR, exist_ok=True)


def _parent_pid_from_argv():
    """打包模式：--worker <pid>；开发模式：<pid>。"""
    args = sys.argv[1:]
    if "--worker" in args:
        i = args.index("--worker")
        if i + 1 < len(args):
            return int(args[i + 1])
    return int(args[0]) if args else 0


# 父进程 PID，用于父进程退出时自动结束，避免残留孤儿进程
PARENT_PID = _parent_pid_from_argv()


def _atomic_write(path, data):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False)
    os.replace(tmp, path)


def _parent_alive():
    if not PARENT_PID:
        return True
    try:
        import ctypes
        PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
        h = ctypes.windll.kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, PARENT_PID)
        if not h:
            return False
        ctypes.windll.kernel32.CloseHandle(h)
        return True
    except Exception:
        return True


def main():
    ks = PlayerState(read_player_id())
    ks.start()
    while True:
        if not _parent_alive():
            break
        # 处理主进程下发的命令
        if os.path.exists(CMD_PATH):
            try:
                with open(CMD_PATH, "r", encoding="utf-8") as f:
                    cmd = json.load(f)
                try:
                    os.remove(CMD_PATH)
                except Exception:
                    pass
                action = cmd.get("action")
                if action == "refresh":
                    ks.refresh_lyrics(force=True)
                elif action == "set_lines":
                    ks.set_manual_lines(cmd.get("lines", []))
            except Exception:
                pass
        try:
            snap = ks.snapshot()
            snap["ts"] = time.time()
            _atomic_write(STATE_PATH, snap)
        except Exception:
            pass
        time.sleep(0.3)


if __name__ == "__main__":
    main()
