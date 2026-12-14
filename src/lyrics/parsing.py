# -*- coding: utf-8 -*-
"""歌词解析：KRC / LRC 文本 → 统一 lines 结构，以及共享的名称标准化。"""
import re
import zlib

LRC_TIME_RE = re.compile(r'\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]')
KRC_LINE_RE = re.compile(r'^\[(\d+),(\d+)\](.*)$')
KRC_WORD_RE = re.compile(r'<(\d+),(\d+),-?\d+>([^<]*)')

# 酷狗客户端 KRC 的固定异或表（公开逆向格式）
KRC_KEY = bytes([0x40, 0x47, 0x61, 0x77, 0x5e, 0x32, 0x74, 0x47,
                 0x51, 0x36, 0x31, 0x2d, 0xce, 0xd2, 0x6e, 0x69])


def parse_krc(text):
    """解析 KRC 文本为 [{start_ms, end_ms, text, words}, ...]。"""
    offset = 0
    m = re.search(r'\[offset:(-?\d+)\]', text)
    if m:
        offset = int(m.group(1))
    lines = []
    for raw in text.splitlines():
        m = KRC_LINE_RE.match(raw.strip())
        if not m:
            continue
        start = int(m.group(1)) + offset
        dur = int(m.group(2))
        words = []
        for wm in KRC_WORD_RE.finditer(m.group(3)):
            off, wdur, wtxt = int(wm.group(1)), int(wm.group(2)), wm.group(3)
            if wtxt:
                words.append({"start_ms": start + off,
                              "end_ms": start + off + wdur,
                              "text": wtxt})
        content = "".join(w["text"] for w in words).strip()
        lines.append({"start_ms": start, "end_ms": start + dur,
                      "text": content, "words": words})
    lines.sort(key=lambda x: x["start_ms"])
    for i, ln in enumerate(lines):
        if ln["end_ms"] <= ln["start_ms"]:
            ln["end_ms"] = lines[i + 1]["start_ms"] if i + 1 < len(lines) else ln["start_ms"] + 5000
    return lines


def _decode_krc(raw):
    """bytes → lines。兼容 krc1 加密头，明文内容按 KRC/LRC 解析。"""
    if raw[:4] == b"krc1":
        body = bytearray(raw[4:])
        for i in range(len(body)):
            body[i] ^= KRC_KEY[i % 16]
        raw = zlib.decompress(bytes(body))
    text = raw.decode("utf-8", errors="ignore")
    return parse_krc(text) or parse_lrc(text)


def parse_lrc(lrc_text):
    """解析 LRC 文本为 [{start_ms, end_ms, text}, ...]"""
    entries = []
    for raw in lrc_text.splitlines():
        times = []
        rest = raw
        while True:
            m = LRC_TIME_RE.match(rest)
            if not m:
                break
            mm, ss, xx = m.group(1), m.group(2), m.group(3) or "0"
            ms = int(mm) * 60000 + int(ss) * 1000 + int(xx.ljust(3, "0")[:3])
            times.append(ms)
            rest = rest[m.end():]
        text = rest.strip()
        for t in times:
            entries.append((t, text))
    entries.sort(key=lambda x: x[0])
    lines = []
    for i, (t, text) in enumerate(entries):
        end = entries[i + 1][0] if i + 1 < len(entries) else t + 5000
        lines.append({"start_ms": t, "end_ms": end, "text": text})
    return lines


def _norm_key(s):
    return re.sub(r"[\s\-_·・.]+", "", s or "").lower()
