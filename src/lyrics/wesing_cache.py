# -*- coding: utf-8 -*-
"""全民K歌本地 QRC 逐字歌词缓存（只读）。

全民K歌把当前歌曲的歌词下载到
``%APPDATA%\\Tencent\\WeSing\\WeSingCache\\WeSingDL\\Res\\<mid>\\<mid>.qrc``。
文件结构是「一行明文 ``[offset:0]\\n`` + QQ 音乐同款加密 QRC」，
项目 ``qrc_decoder.decrypt_qrc`` 可直接解密，解出的 XML 含
``[ti:歌名]`` / ``[ar:歌手]`` / ``SaveTime="总时长秒"`` 与逐字时间戳。
这是全民K歌自己渲染的那份歌词，与伴奏进度完全对齐，优先于在线搜词。
"""
import glob
import os
import re

from qrc_decoder import decrypt_qrc, parse_qrc

RES_GLOB = os.path.join(
    os.environ.get("APPDATA", ""),
    "Tencent", "WeSing", "WeSingCache", "WeSingDL", "Res", "*", "*.qrc",
)
# [ti:] 与 LyricContent="..." 在同一行，不能加行首 ^ 锚点
_META_RE = re.compile(r"\[(ti|ar|al|offset):([^\]]*)\]")
_SAVE_TIME_RE = re.compile(r'SaveTime="(\d+)"')
# 音译 / 罗马音版本不能替代原歌词
_TRANSLIT_SUFFIX = ("_Roma", "_Kana", "_Trans")


def _norm(text):
    return re.sub(r"\s+", "", (text or "").strip()).casefold()


def available():
    """全民K歌歌词缓存目录是否已存在。"""
    return bool(glob.glob(RES_GLOB))


def decode_qrc(path):
    """解码单个全民K歌 .qrc，返回 (lines, meta)。

    meta 含 ``ti`` / ``ar`` / ``save_time``；格式不符或解密失败返回 ([], {})。
    """
    try:
        with open(path, "rb") as f:
            raw = f.read()
        first, sep, rest = raw.partition(b"\n")
        # 明文头是 [offset:0]（有的版本可能带其他 offset 值），其后才是加密体
        body = rest if sep and first.startswith(b"[offset:") else raw
        xml = decrypt_qrc(body)
    except Exception:
        return [], {}
    lines = parse_qrc(xml)
    if not lines:
        return [], {}
    meta = {k: v.strip() for k, v in _META_RE.findall(xml)}
    m = _SAVE_TIME_RE.search(xml)
    if m:
        try:
            meta["save_time"] = int(m.group(1))
        except ValueError:
            pass
    return lines, meta


def lines_for(title, artist="", duration_s=None, mid=None):
    """按歌名（可选 mid / 总时长校验）取本地逐字歌词，取不到返回 None。

    按 mtime 从新到旧扫描：最近写入的缓存对应最近播放的歌曲；
    用 QRC 内的 [ti:] 与当前歌名交叉验证，避免切歌瞬间读到上一首。
    """
    if mid:
        direct = os.path.join(
            os.environ.get("APPDATA", ""), "Tencent", "WeSing",
            "WeSingCache", "WeSingDL", "Res", str(mid), f"{mid}.qrc",
        )
        if os.path.isfile(direct):
            lines, meta = decode_qrc(direct)
            if lines and (not title or _norm(meta.get("ti")) == _norm(title)):
                return lines

    try:
        files = [p for p in glob.glob(RES_GLOB)
                 if not any(s in os.path.basename(p) for s in _TRANSLIT_SUFFIX)]
    except OSError:
        return None
    def _mtime(p):
        try:
            return os.path.getmtime(p)
        except OSError:
            return -1.0  # 列出后文件被清理：排到最后，后续读取时自然跳过

    files.sort(key=_mtime, reverse=True)
    key = _norm(title)
    for p in files[:20]:
        lines, meta = decode_qrc(p)
        if not lines:
            continue
        if key and _norm(meta.get("ti")) != key:
            continue
        save_time = meta.get("save_time")
        if duration_s and save_time and abs(save_time - duration_s) > 3:
            continue
        return lines
    return None
