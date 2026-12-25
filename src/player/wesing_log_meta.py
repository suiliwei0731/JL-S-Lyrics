# -*- coding: utf-8 -*-
"""从全民K歌自身诊断日志只读解析当前歌曲的 (歌名, 歌手)。

全民K歌不注册 GSMTC，窗口标题只有「全民K歌 - 歌名」，没有歌手；但客户端
每次开始播放都会把 StartKSong 的 JSON 写进自己的诊断日志（UTF-16LE），
其中包含 songname / singername / mid。这是客户端主动落盘的文本日志，
只读即可，不读进程内存、不注入、不依赖内存偏移。

用窗口标题的歌名做交叉验证：只采纳 songname 与当前标题一致的记录，
避免切歌瞬间或日志残留匹配到上一首歌。
"""
import glob
import os
import re

LOG_GLOB = os.path.join(
    os.environ.get("APPDATA", ""),
    "Tencent", "WeSing", "WeSingCache", "Log", "WeSing", "*.log",
)
_TAIL_BYTES = 512 * 1024
_SONGNAME_RE = re.compile(r'"songname"\s*:\s*"([^"]+)"')
_SINGERNAME_RE = re.compile(r'"singername"\s*:\s*"([^"]+)"')


def _norm(text):
    return re.sub(r"\s+", "", (text or "").strip()).casefold()


def _log_files():
    """按修改时间从新到旧列出非空日志文件；单个文件 stat 失败（正被清理）时跳过。"""
    found = []
    for p in glob.glob(LOG_GLOB):
        try:
            if os.path.getsize(p) <= 0:
                continue
            found.append((os.path.getmtime(p), p))
        except OSError:
            continue
    found.sort(reverse=True)
    return [p for _, p in found[:3]]


def _log_sig(files):
    """日志集合签名（路径 + mtime + 大小）；列出后被清理的文件跳过。"""
    sig = []
    for p in files:
        try:
            sig.append((p, os.path.getmtime(p), os.path.getsize(p)))
        except OSError:
            continue
    return tuple(sig)


def _parse_log(path):
    """解析单个日志尾部的所有 StartKSong 记录，返回 [(songname, singername), ...]。"""
    try:
        size = os.path.getsize(path)
        with open(path, "rb") as f:
            start = max(0, size - _TAIL_BYTES)
            # UTF-16LE 双字节对齐，避免从奇数偏移解码产生乱码
            if start % 2:
                start += 1
            f.seek(start)
            raw = f.read()
        text = raw.decode("utf-16-le", "ignore")
    except OSError:
        return []
    out = []
    for line in text.splitlines():
        if "StartKSong" not in line:
            continue
        m_name = _SONGNAME_RE.search(line)
        m_singer = _SINGERNAME_RE.search(line)
        if m_name and m_singer:
            out.append((m_name.group(1).strip(), m_singer.group(1).strip()))
    return out


class WeSingLogMeta:
    """缓存日志解析结果；日志体积/修改时间变化时才重新读盘。"""

    def __init__(self):
        self._sig = None
        self._records = []

    def read(self, title=None):
        """返回与 title 匹配的 (songname, singername)；不匹配返回 None。

        title 为空时返回最近一条记录。找不到记录（日志尚未写入或已清理）
        时返回 None，由调用方退回原有兜底，不伪造歌手。
        """
        files = _log_files()
        sig = _log_sig(files)
        if sig != self._sig:
            self._sig = sig
            self._records = []
            for p in files:
                self._records.extend(_parse_log(p))
        if not self._records:
            return None
        if not title:
            return self._records[-1]
        key = _norm(title)
        for name, singer in reversed(self._records):
            if _norm(name) == key and singer:
                return (name, singer)
        return None

    def reset(self):
        self._sig = None
        self._records = []
