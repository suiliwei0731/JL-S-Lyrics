# -*- coding: utf-8 -*-
"""
状态采集子进程（被 app.py 以子进程方式拉起）。
职责：轮询播放器（GSMTC 歌名 + UIA / timeline 实时进度 + lrclib 歌词），把快照原子写入 state.json。
为什么独立进程：UIA 的 COM 调用（枚举播放器子控件）会偶发永久阻塞并持有 GIL，
同进程内无法中断，会冻住整个 UI。放到子进程后，主进程用看门狗杀进程重启即可，
主 UI 永不冻结。

命令通道：主进程写带 seq 的 cmd.json（refresh），本子进程每 tick 读取、只处理更大的 seq。
文件不删除，避免「读取 → 删除」之间主进程写入的命令被这次删除一起清掉。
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
_last_cmd_seq = 0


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


def _cmd_seq(cmd):
    """取命令序号；非法输入返回 -1，旧格式（无 seq）按 0 处理。

    _last_cmd_seq 初值就是 0，所以无 seq 的旧文件同样不会被当作新命令。
    """
    if not isinstance(cmd, dict):
        return -1
    try:
        return int(cmd.get("seq") or 0)
    except (TypeError, ValueError):
        return -1


def _accept_cmd(cmd):
    """只接受比已处理序号更新的命令；cmd.json 不删除。"""
    global _last_cmd_seq
    seq = _cmd_seq(cmd)
    if seq <= _last_cmd_seq:
        return False
    _last_cmd_seq = seq
    return True


def _init_cmd_seq():
    """以现有 cmd.json 的序号初始化：worker 重启时不重放上一次会话的命令。"""
    global _last_cmd_seq
    _last_cmd_seq = max(_last_cmd_seq, _cmd_seq(ipc.read_json(CMD_PATH)))


def main():
    setup_logging("worker")
    ks = PlayerState(read_player_id())
    ks.start()
    _init_cmd_seq()
    while True:
        if not _parent_alive():
            break
        # 处理主进程下发的命令（不删文件，只认新序号）
        cmd = ipc.read_json(CMD_PATH)
        if _accept_cmd(cmd):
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
