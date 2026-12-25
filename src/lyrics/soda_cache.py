# -*- coding: utf-8 -*-
"""汽水音乐本地歌词缓存：只读解析 `%APPDATA%\\SodaMusic\\LunaCacheV2\\entries.db`。

汽水用 Luna 框架私有容器存缓存，并非 SQLite；歌词以明文 KRC 存在 `content`
字段里，与曲目元数据（歌名/歌手）同记录平铺，没有结构化索引，只能按位置邻接
把「歌名/歌手」与「content 歌词块」关联起来。

过程：找出所有 `content` 歌词块 → 在每块前后固定窗口内用原始字节查找歌名与
歌手 → 取命中歌名、且距离最近的块；同时含歌手的块优先。

只读本地文件，不注入、不读进程内存。缓存格式跨版本可能变化，任何异常都按
「没有歌词」处理，不影响其它歌词来源。
"""
import logging
import os
import re
import time

from lyrics.parsing import _decode_krc

logger = logging.getLogger("lyric")

CONTENT_TAG = b"\xa7content"   # 字段名 \xa7content，其后是长度前缀的字符串值
WINDOW = 12000                 # 歌名/歌手与歌词块允许的字节距离

_cache = {"stamp": None, "at": 0.0, "entries": []}


def db_path():
    appdata = os.environ.get("APPDATA")
    if not appdata:
        return ""
    return os.path.join(appdata, "SodaMusic", "LunaCacheV2", "entries.db")


def available():
    p = db_path()
    return bool(p) and os.path.isfile(p)


def _read_str(data, pos):
    """按 Luna IDL 的长度前缀读一段字符串值；返回 (bytes, next_pos) 或 None。"""
    if pos >= len(data):
        return None
    t = data[pos]
    if 0xA0 <= t <= 0xBF:            # 短字符串：长度在低 5 位
        n, hdr = t & 0x1F, 1
    elif t == 0xD9:                  # 中等：1 字节长度
        if pos + 1 >= len(data):
            return None
        n, hdr = data[pos + 1], 2
    elif t == 0xDA:                  # 长：2 字节大端长度
        if pos + 2 >= len(data):
            return None
        n, hdr = (data[pos + 1] << 8) | data[pos + 2], 3
    elif t == 0xDB:                  # 更长：3 字节大端长度
        if pos + 3 >= len(data):
            return None
        n, hdr = (data[pos + 1] << 16) | (data[pos + 2] << 8) | data[pos + 3], 4
    else:
        return None
    v = data[pos + hdr:pos + hdr + n]
    if len(v) != n:
        return None
    return v, pos + hdr + n


def _find_blocks(data):
    """定位所有 content 歌词块，返回 [(field_start, end, value_bytes)]。"""
    blocks = []
    for m in re.finditer(re.escape(CONTENT_TAG), data):
        p = m.end()
        for _ in range(8):  # content 后可能还夹着若干字段名，找第一个字符串值
            r = _read_str(data, p)
            if r is None:
                break
            val, nxt = r
            if val[:1] == b"[":
                blocks.append((m.start(), nxt, val))
                break
            if len(val) < 40 and b" " not in val and b"<" not in val:
                p = nxt  # 仍是字段名，继续往后找
            else:
                break
    return blocks


def _load_entries():
    """读取 entries.db，按 mtime 缓存每个歌词块及其前后窗口（不保留整份文件字节）。

    返回 [(field_start, lo, seg, value_bytes)]，seg = data[lo:hi] 仅供匹配歌名/歌手与
    计算距离，窗口之外的元数据不留在内存里。
    """
    p = db_path()
    try:
        stamp = (p, os.path.getmtime(p))
    except OSError:
        return []
    c = _cache
    if c["stamp"] == stamp and time.time() - c["at"] < 30:
        return c["entries"]
    try:
        with open(p, "rb") as f:
            data = f.read()
    except OSError:
        return []
    entries = []
    for start, end, val in _find_blocks(data):
        lo, hi = max(0, start - WINDOW), end + WINDOW
        entries.append((start, lo, data[lo:hi], val))
    c["stamp"], c["at"], c["entries"] = stamp, time.time(), entries
    return entries


def lines_for(title, artist, duration_s=None):
    """按歌名/歌手从汽水缓存取歌词；没有匹配返回 None。"""
    if not title:
        return None
    entries = _load_entries()
    if not entries:
        return None

    tb = title.encode("utf-8")
    ab = artist.encode("utf-8") if artist else b""
    best = None  # (score, -distance, value)
    for start, lo, seg, val in entries:
        tpos = seg.find(tb)
        if tpos < 0:
            continue
        score = 100 if ab and ab in seg else 60
        dist = abs(lo + tpos - start)
        cand = (score, -dist, val)
        if best is None or cand[:2] > best[:2]:
            best = cand

    if best is None:
        return None
    try:
        lines = _decode_krc(best[2])
    except Exception:
        logger.exception("汽水缓存歌词解析失败 %s", title)
        return None
    return lines or None
