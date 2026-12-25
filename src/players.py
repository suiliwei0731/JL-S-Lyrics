# -*- coding: utf-8 -*-
"""播放器注册表。

不同音乐客户端在进程名、GSMTC AUMID、窗口标题格式和进度来源上的差异
集中收敛在这里；状态采集（player/state.py）只按 player id 取配置，
新增播放器只需在 PLAYERS 里补一项。

- title_source=window：优先读客户端窗口标题里的「歌手 - 歌名」（酷狗）
- title_source=gsmtc ：优先读 GSMTC 元数据（QQ 音乐 / 汽水音乐）
- title_sep          ：窗口标题里分隔歌名与歌手的字符串，默认「 - 」（酷我无空格）
- title_only         ：标题去掉品牌后整段就是歌名、无歌手（全民K歌）
- progress=uia        ：用 UIA 进度条，精度最高（酷狗）
- progress=uia_value  ：用 UIA ValuePattern 千分数 + 时间文本，停滞判暂停（全民K歌，
  见 player/uia_value_progress.py）
- progress=gsmtc      ：用 GSMTC timeline，QQ 音乐 / 汽水音乐通用
- progress=audio      ：回环音频与本地缓存频谱匹配（酷我 / 网易云，
  见 player/audio_progress.py）。audio_source 指定参考音频来源：
  files 用 audio_cache 的 glob 找本地文件（酷我 ogg），netease 按歌名/歌手
  在 webdb.dat 反查 songid 后解码缓存（见 player/netease_audio.py）。

歌词线路（lyrics/provider.py 按这里的顺序执行）：

- 自定义歌词目录：用户在控制台指定的目录，全播放器共用，**永远最先尝试**
  （见 lyrics/custom_dir.py），不在本注册表里配置。
- lyric_local / lyric_online：本播放器自己的歌词缓存与在线接口，按序尝试。
  全民K歌没有自己的在线接口，`lyric_online` 登记为酷狗 / QQ / 网易云，这是唯一例外。
- lyric_local_first：本地缓存是否先于在线接口。三家客户端都会把歌词缓存在本机，
  本地命中率极高。
- lyric_local_wait_s：本地首查未命中时轮询等待秒数（只对本播放器自己的缓存有意义）。
- 都取不到时统一用 lrclib 兜底（online_sources._search_api）。
"""

from app_paths import CONFIG_PATH
from core import ipc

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
        "lyric_local": ("kugou",),
        "lyric_online": ("kugou",),
        "lyric_local_first": True,
        "lyric_local_wait_s": 8.0,
    },
    {
        # 网易云没有 GSMTC 会话（枚举为 0），主窗口标题形如「歌名 - 歌手」（不含品牌）。
        # 进度用回环音频与本地缓存频谱匹配：由歌名/歌手在 Library\webdb.dat 反查 songid，
        # 取 Cache\Cache\<songid>-320-*.uc，XOR 0xA3 解密后是 M4A/AAC，交给系统解码器
        # 得到参考音频。歌词没有本地明文缓存，走网易云在线接口（同样用 songid）。
        "id": "netease",
        "name": "网易云音乐",
        "brand": "网易云音乐",
        "proc": ("cloudmusic",),
        "aumid": ("netease", "cloudmusic"),
        "title_source": "window",
        "progress": "audio",
        "audio_source": "netease",
        "artist_first": False,
        "lyric_local": (),
        "lyric_online": ("netease",),
        "lyric_local_first": False,
        "lyric_local_wait_s": 0.0,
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
        "lyric_local": ("qq",),
        "lyric_online": ("qq",),
        "lyric_local_first": True,
        "lyric_local_wait_s": 8.0,
    },
    {
        "id": "soda",
        "name": "汽水音乐",
        "brand": "汽水音乐",
        "proc": ("soda",),
        "aumid": ("sodamusic",),
        "title_source": "gsmtc",
        "progress": "gsmtc",
        "artist_first": False,
        # 汽水没有公开歌词接口，但会把歌词缓存在本机
        # （%APPDATA%\SodaMusic\LunaCacheV2\entries.db，明文 KRC）：
        # 自定义目录 → 汽水缓存 → （无在线接口）→ lrclib 兜底。
        "lyric_local": ("soda",),
        "lyric_online": (),
        "lyric_local_first": True,
        "lyric_local_wait_s": 0.0,
    },
    {
        # 酷我 9.x 没有 GSMTC 会话，主窗口是 CEF 离屏渲染（UIA 无控件树），
        # 进度改由「回环音频 ↔ 本地缓存」频谱匹配得到（progress=audio）。
        # 主窗口标题形如「歌名-歌手-酷我音乐」，歌手在后、分隔符无空格。
        "id": "kuwo",
        "name": "酷我音乐",
        "brand": "酷我音乐",
        "proc": ("kwmusic", "kuwo"),
        "aumid": ("kuwo",),
        "title_source": "window",
        "progress": "audio",
        "audio_source": "files",
        "audio_cache": (
            r"%ProgramFiles(x86)%\kuwo\kuwomusic\*\bin\temp\KMusic",
            r"%ProgramFiles%\kuwo\kuwomusic\*\bin\temp\KMusic",
        ),
        "artist_first": False,
        "title_sep": "-",
        "lyric_local": ("kuwo",),
        "lyric_online": (),
        "lyric_local_first": True,
        "lyric_local_wait_s": 0.0,
    },
    {
        # 全民K歌 PC 2.2 不注册 GSMTC 会话，主窗口标题形如「全民K歌 - 歌名」（无歌手）；
        # UIA 滑块只有 ValuePattern（0-1000 千分数），总时长在时间文本右侧，
        # 播放/暂停由 value 停滞判断，见 player/uia_value_progress.py。
        # 歌手由诊断日志补全（meta_source=wesing_log）。歌词先读本地 QRC
        # （wesing_cache，与伴奏对齐）；没有缓存时才走酷狗 / QQ / 网易云在线词，
        # 那是原唱时间轴，可能和伴奏对不齐，对不齐由用户放自定义歌词。
        "id": "wesing",
        "name": "全民K歌",
        "brand": "全民K歌",
        "proc": ("wesing",),
        "aumid": (),
        "title_source": "window",
        "title_only": True,
        "meta_source": "wesing_log",
        "progress": "uia_value",
        "lyric_local": ("wesing",),
        "lyric_online": ("kugou", "qq", "netease"),
        "lyric_local_first": True,
        "lyric_local_wait_s": 1.5,
    },
]

DEFAULT_PLAYER = "kugou"
_BY_ID = {p["id"]: p for p in PLAYERS}


def get_player(player_id):
    """按 id 取播放器配置，未知 id 回退默认播放器。"""
    return _BY_ID.get(player_id) or _BY_ID[DEFAULT_PLAYER]


def read_player_id():
    """读取 config.json 里保存的播放器 id（worker 启动时调用）。"""
    saved = ipc.read_json(CONFIG_PATH, {})
    pid = (saved or {}).get("player")
    if pid in _BY_ID:
        return pid
    return DEFAULT_PLAYER
