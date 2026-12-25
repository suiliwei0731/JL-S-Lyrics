# -*- coding: utf-8 -*-
"""运行时路径约定。

- 只读资源（frontend 页面）随程序打包，位于 PyInstaller 的 _MEIPASS 或源码目录；
- 可写数据（配置/状态/歌词缓存/日志）统一放
  %LOCALAPPDATA%\\TiktokLiveBroadcast-PersonalizedLyricsTool\\<版本名>，
  安装到只读目录时也能正常保存。
- 首次启动会检查并把本机已有数据目录迁移过来，
  兼容早期的 %LOCALAPPDATA%\\DouyinLiveSing\\Kugou 与 %LOCALAPPDATA%\\GCLyrics。
"""
import os
import shutil
import sys

IS_FROZEN = bool(getattr(sys, "frozen", False))

# 打包后资源解压目录；源码运行时为当前文件所在目录
BUNDLE_DIR = getattr(sys, "_MEIPASS", os.path.dirname(os.path.abspath(__file__)))
FRONTEND_DIR = os.path.join(BUNDLE_DIR, "frontend")

APP_NAME = "TiktokLiveBroadcast-PersonalizedLyricsTool"
EDITION = "Standard"

_LOCALAPPDATA = os.environ.get("LOCALAPPDATA") or os.path.expanduser("~")
DATA_DIR = os.path.join(_LOCALAPPDATA, APP_NAME, EDITION)
LEGACY_DATA_DIRS = [
    os.path.join(_LOCALAPPDATA, APP_NAME, "Kugou"),
    os.path.join(_LOCALAPPDATA, "DouyinLiveSing", "Kugou"),
    os.path.join(_LOCALAPPDATA, "GCLyrics"),
]

CONFIG_PATH = os.path.join(DATA_DIR, "config.json")
STATE_PATH = os.path.join(DATA_DIR, "state.json")
CMD_PATH = os.path.join(DATA_DIR, "cmd.json")
WORKER_LOG = os.path.join(DATA_DIR, "worker.err.log")
OVERLAY_LOG = os.path.join(DATA_DIR, "overlay.err.log")
CACHE_DIR = os.path.join(DATA_DIR, "cache")
# 自定义歌词目录默认位置（config.local_lyric_dir 为空时用它）
LYRIC_DIR = os.path.join(DATA_DIR, "lyrics")


def _migrate_legacy_data():
    """已有数据目录 → 当前目录；只在新目录尚不存在时迁移一次。

    先拷到临时目录再整体改名就位：失败或中途被终止都不会留下半拷贝的
    DATA_DIR，下次启动仍能重试迁移。
    """
    if os.path.exists(DATA_DIR):
        return
    for src in LEGACY_DATA_DIRS:
        if not os.path.isdir(src):
            continue
        tmp = DATA_DIR + ".migrating"
        try:
            if os.path.exists(tmp):
                shutil.rmtree(tmp, ignore_errors=True)
            shutil.copytree(src, tmp)
            os.replace(tmp, DATA_DIR)
        except Exception:
            shutil.rmtree(tmp, ignore_errors=True)
        return


_migrate_legacy_data()
try:
    os.makedirs(DATA_DIR, exist_ok=True)
except OSError:
    pass
