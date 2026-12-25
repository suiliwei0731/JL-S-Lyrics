# -*- coding: utf-8 -*-
"""跨进程 JSON 通信的统一读写。

控制台 / 浮窗 / worker 三个进程通过 DATA_DIR 下的 JSON 文件松耦合通信：
- config.json：UI 配置（控制台写，浮窗 100ms 轮询读）
- state.json：播放状态快照（worker 写，两个窗口轮询读）
- cmd.json：控制台 → worker 的命令（控制台写带 seq，worker 只认更大序号、不删文件）

直接覆盖写会让轮询方偶发读到半截 JSON 而回退默认值，表现为配置/歌词闪烁；
这里统一用「写临时文件 + fsync + os.replace」的原子写，并在 Windows 上对
读取方持锁导致的 PermissionError 做有限重试。
"""
import json
import os
import threading
import time


def read_json(path, default=None):
    """读取 JSON 文件；文件不存在或解析失败时返回 default（不抛异常）。"""
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return default


def atomic_write_json(path, data, retries=10, retry_delay=0.02, indent=None):
    """原子写 JSON：先写同目录 .tmp 并 fsync，再 os.replace 覆盖目标。

    Windows 上另一进程正在读 path 时 os.replace 会短暂 PermissionError，
    重试到读取结束即可；重试耗尽则删除临时文件，避免留下垃圾。
    成功返回 True，失败（含异常）返回 False，调用方无需再包 try/except。
    """
    # 临时文件名带 pid + 线程号：同版本多实例/多线程同时写同一路径时互不覆盖
    tmp = "%s.%d.%d.tmp" % (path, os.getpid(), threading.get_ident())
    try:
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=indent)
            f.flush()
            os.fsync(f.fileno())
        for _ in range(retries):
            try:
                os.replace(tmp, path)
                return True
            except PermissionError:
                time.sleep(retry_delay)
    except Exception:
        pass
    # 重试耗尽或写入异常：清理临时文件
    try:
        os.remove(tmp)
    except Exception:
        pass
    return False
