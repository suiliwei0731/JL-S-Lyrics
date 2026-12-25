# -*- coding: utf-8 -*-
"""网易云音乐本机数据：歌曲库（webdb.dat）与音频缓存（Cache\\Cache\\*.uc）。

网易云 PC 客户端把可读信息都放在 ``%LOCALAPPDATA%\\Netease\\CloudMusic``：

- ``Library\\webdb.dat``：SQLite 库。``historyTracks`` 按 ``playtime`` 记录最近播放的
  歌曲，``dbTrack`` 存歌曲详情；每条 ``jsonStr`` 含 ``name`` / ``artists`` / ``duration``。
  由「歌名 + 歌手」在这里反查 songid，既用于定位音频缓存，也用于取在线歌词。
- ``Cache\\Cache\\<songid>-320-<md5>.uc``：音频缓存。整文件逐字节 XOR 0xA3 后
  是标准 M4A/AAC（解码见 player/netease_audio.py）。

客户端运行中该库被其持有，只能只读打开；读不到一律按「不可用」处理，由上层回退。
"""
import glob
import json
import logging
import os
import sqlite3

logger = logging.getLogger("netease")


def _base():
    return os.path.join(os.environ.get("LOCALAPPDATA") or "", "Netease", "CloudMusic")


def db_path():
    return os.path.join(_base(), "Library", "webdb.dat")


def cache_dir():
    return os.path.join(_base(), "Cache", "Cache")


def _norm(s):
    return "".join((s or "").lower().split())


def _rows(sql):
    path = db_path()
    if not os.path.isfile(path):
        return []
    try:
        con = sqlite3.connect("file:%s?mode=ro" % path.replace("\\", "/"),
                              uri=True, timeout=1)
        try:
            return con.execute(sql).fetchall()
        finally:
            con.close()
    except sqlite3.Error:
        logger.debug("webdb.dat 读取失败", exc_info=True)
        return None  # 与「确实没有记录」区分，读取失败的结果不写入缓存


def _info(json_str):
    """从一条歌曲 JSON 取 (歌名, 歌手串)；字段缺失返回 None。"""
    try:
        d = json.loads(json_str)
    except (TypeError, ValueError):
        return None
    name = d.get("name") or ""
    if not name:
        return None
    artists = "/".join(a.get("name", "") for a in (d.get("artists") or []))
    return name, artists


_tracks_cache = {"stamp": None, "items": []}


def _db_stamp(path):
    """webdb.dat 及其 WAL 附属文件的修改指纹；文件都不存在时返回 None。"""
    stamp = []
    for p in (path, path + "-wal", path + "-shm"):
        try:
            st = os.stat(p)
        except OSError:
            continue
        stamp.append((p, st.st_mtime_ns, st.st_size))
    return tuple(stamp) or None


def _tracks():
    """候选歌曲 [(songid, 歌名, 歌手)]，最近播放的排在前面。

    按 webdb.dat（含 WAL 文件）的修改指纹缓存：客户端写入后自动失效，
    进度采样约 2 秒一轮，不需要每轮全表查询并逐条 json.loads。
    """
    stamp = _db_stamp(db_path())
    if stamp is not None and _tracks_cache["stamp"] == stamp:
        return _tracks_cache["items"]
    hist = _rows(
        "SELECT playtime, id, jsonStr FROM historyTracks ORDER BY playtime DESC")
    rest = _rows("SELECT id, jsonStr FROM dbTrack")
    out = []
    for _pt, sid, js in hist or []:
        parsed = _info(js)
        if parsed:
            out.append((str(sid), parsed[0], parsed[1]))
    for sid, js in rest or []:
        parsed = _info(js)
        if parsed:
            out.append((str(sid), parsed[0], parsed[1]))
    if stamp is not None and hist is not None and rest is not None:
        _tracks_cache["stamp"] = stamp
        _tracks_cache["items"] = out
    return out


def find_song_id(title, artist):
    """按歌名 + 歌手在本地歌曲库反查 songid；查不到返回 None。

    歌名必须完全一致；歌手一致加分、包含次之，同分时取最近播放的那条
    （因此正在播放的歌曲会优先命中 historyTracks 里的记录）。
    """
    nt = _norm(title)
    if not nt:
        return None
    na = _norm(artist)
    best, best_score = None, 0
    for sid, name, artists in _tracks():
        if _norm(name) != nt:
            continue
        score = 100
        if na:
            fa = _norm(artists)
            if fa == na:
                score += 60
            elif fa and (na in fa or fa in na):
                score += 30
        if score > best_score:
            best, best_score = sid, score
    return best


def cache_uc_path(song_id):
    """该歌曲的音频缓存 .uc 路径（优先 320kbps）；没有返回 None。"""
    if not song_id:
        return None
    hits = glob.glob(os.path.join(cache_dir(), "%s-*.uc" % song_id))
    if not hits:
        return None
    for hit in hits:
        if "-320-" in os.path.basename(hit):
            return hit
    return hits[0]
