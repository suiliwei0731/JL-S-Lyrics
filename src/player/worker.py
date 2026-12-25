# -*- coding: utf-8 -*-
"""
状态采集子进程（被 app.py 以子进程方式拉起）。
职责：轮询播放器（GSMTC 歌名 + UIA / timeline 实时进度 + lrclib 歌词），把快照原子写入 state.json。
为什么独立进程：UIA 的 COM 调用（枚举播放器子控件）会偶发永久阻塞并持有 GIL，
同进程内无法中断，会冻住整个 UI。放到子进程后，主进程用看门狗杀进程重启即可，
主 UI 永不冻结。

命令通道：主进程写 cmd.json（refresh），本子进程每 tick 读取并清除。
"""
import logging
import os
import sys
import threading
import time

# 开发态以 `python src/player/worker.py <pid>` 拉起时，脚本目录是 src/player，
# sys.path[0] 只含 src/player，找不到 player 包本身与 players/core 等顶层模块；
# 这里把 src（当前文件的父目录）加入路径，保证两种启动方式都能导入。
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from player.state import PlayerState
from players import read_player_id
from app_paths import STATE_PATH, CMD_PATH, DATA_DIR
from core import ipc
from core.logging_setup import setup_logging

os.makedirs(DATA_DIR, exist_ok=True)
logger = logging.getLogger("worker")


def _parent_pid_from_argv():
    """打包模式：--worker <pid>；开发模式：<pid>。参数缺失或非法时返回 0（不启用父进程保活）。"""
    args = sys.argv[1:]
    raw = ""
    if "--worker" in args:
        i = args.index("--worker")
        if i + 1 < len(args):
            raw = args[i + 1]
    elif args:
        raw = args[0]
    try:
        return int(raw)
    except (TypeError, ValueError):
        return 0


# 父进程 PID，用于父进程退出时自动结束，避免残留孤儿进程
PARENT_PID = _parent_pid_from_argv()
_refresh_thread = None


def _parent_alive():
    if not PARENT_PID:
        return True
    try:
        import ctypes
        PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
        kernel32 = ctypes.windll.kernel32
        # 显式声明 Win32 签名：句柄在 64 位下不能按默认 c_int 传递/返回
        kernel32.OpenProcess.argtypes = [ctypes.c_uint32, ctypes.c_int, ctypes.c_uint32]
        kernel32.OpenProcess.restype = ctypes.c_void_p
        kernel32.CloseHandle.argtypes = [ctypes.c_void_p]
        kernel32.CloseHandle.restype = ctypes.c_int
        h = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, PARENT_PID)
        if not h:
            return False
        kernel32.CloseHandle(h)
        return True
    except Exception:
        return True


def _start_refresh(ks):
    """后台刷新歌词：网络查询可能超过看门狗 4s 阈值，不能阻塞快照写入。"""
    global _refresh_thread
    if _refresh_thread is not None and _refresh_thread.is_alive():
        return

    def _run():
        try:
            ks.refresh_lyrics(force=True)
        except Exception:
            logger.exception("刷新歌词失败")

    _refresh_thread = threading.Thread(target=_run, daemon=True, name="lyric-refresh")
    _refresh_thread.start()


def _handle_cmd(ks, cmd):
    """处理主进程下发的命令（目前只有 refresh）。"""
    if not isinstance(cmd, dict):
        return
    if cmd.get("action") == "refresh":
        _start_refresh(ks)


def main():
    setup_logging("worker")
    ks = PlayerState(read_player_id())
    ks.start()
    while True:
        if not _parent_alive():
            break
        # 处理主进程下发的命令
        cmd = ipc.read_json(CMD_PATH)
        if cmd is not None:
            try:
                os.remove(CMD_PATH)
            except Exception:
                pass
            _handle_cmd(ks, cmd)
        try:
            snap = ks.snapshot()
            snap["ts"] = time.time()
            ipc.atomic_write_json(STATE_PATH, snap)
        except Exception:
            logger.exception("worker 写出状态快照失败")
        time.sleep(0.3)


if __name__ == "__main__":
    main()
