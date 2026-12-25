# -*- coding: utf-8 -*-
"""统一日志配置。

三个进程（控制台 / 浮窗 / worker）各自写入带轮转的日志文件到用户数据目录
（DATA_DIR），不写安装目录，不记录敏感信息。异常堆栈通过 logger.exception 保留。

设计要点：
- 只挂 RotatingFileHandler，不加 StreamHandler：worker 的 stderr 已由父进程
  重定向到 worker.err.log 捕获原生崩溃栈；这里的文件日志承载结构化应用日志，
  两者不重复。
- setup_logging 幂等：worker 在 frozen 路径（run_worker）与 dev 路径
  （player/worker.py 的 main）都会调用一次，避免重复挂 handler。
"""
import logging
import os
from logging.handlers import RotatingFileHandler

from app_paths import DATA_DIR

_FORMAT = "%(asctime)s [%(levelname)s] %(name)s: %(message)s"
_MAX_BYTES = 2 * 1024 * 1024  # 单文件 2 MB，超过则轮转
_BACKUP_COUNT = 3

_configured = False


def setup_logging(process_name: str) -> None:
    """配置根日志器：写入 DATA_DIR/<process_name>.log，带轮转。幂等。"""
    global _configured
    if _configured:
        return
    os.makedirs(DATA_DIR, exist_ok=True)
    path = os.path.join(DATA_DIR, f"{process_name}.log")
    handler = RotatingFileHandler(
        path, maxBytes=_MAX_BYTES, backupCount=_BACKUP_COUNT, encoding="utf-8"
    )
    handler.setFormatter(logging.Formatter(_FORMAT))
    root = logging.getLogger()
    root.setLevel(logging.INFO)
    root.addHandler(handler)
    _configured = True
