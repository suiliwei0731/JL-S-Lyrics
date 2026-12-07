# -*- coding: utf-8 -*-
"""播放器注册表。

不同音乐客户端在进程名、GSMTC AUMID、窗口标题格式和进度来源上的差异
集中收敛在这里；状态采集（player_state.py）只按 player id 取配置，
新增播放器只需在 PLAYERS 里补一项。

- title_source=window：优先读客户端窗口标题里的「歌手 - 歌名」（酷狗）
- title_source=gsmtc ：优先读 GSMTC 元数据（QQ 音乐）
- progress=uia        ：用 UIA 进度条，精度最高（酷狗）
- progress=gsmtc      ：用 GSMTC timeline，QQ 音乐通用
"""
import json

from app_paths import CONFIG_PATH

PLAYERS = [
    {
        "id": "kugou",
        "name": "酷狗音乐",
        "brand": "酷狗音乐",
        "proc": ("kugou",),
        "aumid": ("kugou", "酷狗"),
        "title_source": "window",
        "progress": "uia",
        "artist_first": True,
    },
    {
        "id": "qq",
        "name": "QQ音乐",
        "brand": "QQ音乐",
        "proc": ("qqmusic",),
        "aumid": ("qqmusic",),
        "title_source": "gsmtc",
        "progress": "gsmtc",
        "artist_first": False,
    },
]

DEFAULT_PLAYER = "kugou"
_BY_ID = {p["id"]: p for p in PLAYERS}


def get_player(player_id):
    """按 id 取播放器配置，未知 id 回退默认播放器。"""
    return _BY_ID.get(player_id) or _BY_ID[DEFAULT_PLAYER]


def read_player_id():
    """读取 config.json 里保存的播放器 id（worker 启动时调用）。"""
    try:
        with open(CONFIG_PATH, "r", encoding="utf-8") as f:
            pid = (json.load(f) or {}).get("player")
        if pid in _BY_ID:
            return pid
    except Exception:
        pass
    return DEFAULT_PLAYER
