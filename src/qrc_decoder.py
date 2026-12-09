# -*- coding: utf-8 -*-
"""
QQ 音乐本地歌词（QQMusicLyricNew/*.qrc）解码。

文件并不是接口下发的 QRC：先用固定 128 字节表做一次异或（QMC），
去掉 11 字节魔数后再做三段 DES（非标准位序），最后 zlib 解压得到 QRC XML。
算法移植自 MIT 协议项目 https://github.com/jixunmoe-go/qrc 。
"""
import html
import re
import zlib

MASK64 = (1 << 64) - 1

QRC_QMC_MAGIC = bytes([0x98, 0x25, 0xB0, 0xAC, 0xE3, 0x02, 0x83, 0x68, 0xE8, 0xFC, 0x6C])
QMC1_KEY = bytes([
    0xc3, 0x4a, 0xd6, 0xca, 0x90, 0x67, 0xf7, 0x52, 0xd8, 0xa1, 0x66, 0x62, 0x9f, 0x5b, 0x09, 0x00,
    0xc3, 0x5e, 0x95, 0x23, 0x9f, 0x13, 0x11, 0x7e, 0xd8, 0x92, 0x3f, 0xbc, 0x90, 0xbb, 0x74, 0x0e,
    0xc3, 0x47, 0x74, 0x3d, 0x90, 0xaa, 0x3f, 0x51, 0xd8, 0xf4, 0x11, 0x84, 0x9f, 0xde, 0x95, 0x1d,
    0xc3, 0xc6, 0x09, 0xd5, 0x9f, 0xfa, 0x66, 0xf9, 0xd8, 0xf0, 0xf7, 0xa0, 0x90, 0xa1, 0xd6, 0xf3,
    0xc3, 0xf3, 0xd6, 0xa1, 0x90, 0xa0, 0xf7, 0xf0, 0xd8, 0xf9, 0x66, 0xfa, 0x9f, 0xd5, 0x09, 0xc6,
    0xc3, 0x1d, 0x95, 0xde, 0x9f, 0x84, 0x11, 0xf4, 0xd8, 0x51, 0x3f, 0xaa, 0x90, 0x3d, 0x74, 0x47,
    0xc3, 0x0e, 0x74, 0xbb, 0x90, 0xbc, 0x3f, 0x92, 0xd8, 0x7e, 0x11, 0x13, 0x9f, 0x23, 0x95, 0x5e,
    0xc3, 0x00, 0x09, 0x5b, 0x9f, 0x62, 0x66, 0xa1, 0xd8, 0x52, 0xf7, 0x67, 0x90, 0xca, 0xd6, 0x4a,
])

KEY_RND_SHIFTS = [1, 1, 2, 2, 2, 2, 2, 2, 1, 2, 2, 2, 2, 2, 2, 1]
LARGE_STATE_SHIFTS = [0x1a, 0x14, 0x0e, 0x08, 0x3a, 0x34, 0x2e, 0x28]
SBOXES = [
    [14, 0, 4, 15, 13, 7, 1, 4, 2, 14, 15, 2, 11, 13, 8, 1, 3, 10, 10, 6, 6, 12, 12, 11, 5, 9, 9, 5, 0, 3, 7, 8, 4, 15, 1, 12, 14, 8, 8, 2, 13, 4, 6, 9, 2, 1, 11, 7, 15, 5, 12, 11, 9, 3, 7, 14, 3, 10, 10, 0, 5, 6, 0, 13],
    [15, 3, 1, 13, 8, 4, 14, 7, 6, 15, 11, 2, 3, 8, 4, 15, 9, 12, 7, 0, 2, 1, 13, 10, 12, 6, 0, 9, 5, 11, 10, 5, 0, 13, 14, 8, 7, 10, 11, 1, 10, 3, 4, 15, 13, 4, 1, 2, 5, 11, 8, 6, 12, 7, 6, 12, 9, 0, 3, 5, 2, 14, 15, 9],
    [10, 13, 0, 7, 9, 0, 14, 9, 6, 3, 3, 4, 15, 6, 5, 10, 1, 2, 13, 8, 12, 5, 7, 14, 11, 12, 4, 11, 2, 15, 8, 1, 13, 1, 6, 10, 4, 13, 9, 0, 8, 6, 15, 9, 3, 8, 0, 7, 11, 4, 1, 15, 2, 14, 12, 3, 5, 11, 10, 5, 14, 2, 7, 12],
    [7, 13, 13, 8, 14, 11, 3, 5, 0, 6, 6, 15, 9, 0, 10, 3, 1, 4, 2, 7, 8, 2, 5, 12, 11, 1, 12, 10, 4, 14, 15, 9, 10, 3, 6, 15, 9, 0, 0, 6, 12, 10, 11, 10, 7, 13, 13, 8, 15, 9, 1, 4, 3, 5, 14, 11, 5, 12, 2, 7, 8, 2, 4, 14],
    [2, 14, 12, 11, 4, 2, 1, 12, 7, 4, 10, 7, 11, 13, 6, 1, 8, 5, 5, 0, 3, 15, 15, 10, 13, 3, 0, 9, 14, 8, 9, 6, 4, 11, 2, 8, 1, 12, 11, 7, 10, 1, 13, 14, 7, 2, 8, 13, 15, 6, 9, 15, 12, 0, 5, 9, 6, 10, 3, 4, 0, 5, 14, 3],
    [12, 10, 1, 15, 10, 4, 15, 2, 9, 7, 2, 12, 6, 9, 8, 5, 0, 6, 13, 1, 3, 13, 4, 14, 14, 0, 7, 11, 5, 3, 11, 8, 9, 4, 14, 3, 15, 2, 5, 12, 2, 9, 8, 5, 12, 15, 3, 10, 7, 11, 0, 14, 4, 1, 10, 7, 1, 6, 13, 0, 11, 8, 6, 13],
    [4, 13, 11, 0, 2, 11, 14, 7, 15, 4, 0, 9, 8, 1, 13, 10, 3, 14, 12, 3, 9, 5, 7, 12, 5, 2, 10, 15, 6, 8, 1, 6, 1, 6, 4, 11, 11, 13, 13, 8, 12, 1, 3, 4, 7, 10, 14, 7, 10, 9, 15, 5, 6, 0, 8, 15, 0, 14, 5, 2, 9, 3, 2, 12],
    [13, 1, 2, 15, 8, 13, 4, 8, 6, 10, 15, 3, 11, 7, 1, 4, 10, 12, 9, 5, 3, 6, 14, 11, 5, 0, 0, 14, 12, 9, 7, 2, 7, 2, 11, 1, 4, 14, 1, 7, 9, 4, 12, 10, 14, 8, 2, 13, 0, 15, 6, 12, 10, 9, 13, 0, 15, 3, 3, 5, 5, 6, 8, 11],
]
P_BOX = [0x0f, 0x06, 0x13, 0x14, 0x1c, 0x0b, 0x1b, 0x10, 0x00, 0x0e, 0x16, 0x19, 0x04, 0x11, 0x1e, 0x09,
         0x01, 0x07, 0x17, 0x0d, 0x1f, 0x1a, 0x02, 0x08, 0x12, 0x0c, 0x1d, 0x05, 0x15, 0x0a, 0x03, 0x18]
IP = [0x39, 0x31, 0x29, 0x21, 0x19, 0x11, 0x09, 0x01, 0x3b, 0x33, 0x2b, 0x23, 0x1b, 0x13, 0x0b, 0x03,
      0x3d, 0x35, 0x2d, 0x25, 0x1d, 0x15, 0x0d, 0x05, 0x3f, 0x37, 0x2f, 0x27, 0x1f, 0x17, 0x0f, 0x07,
      0x38, 0x30, 0x28, 0x20, 0x18, 0x10, 0x08, 0x00, 0x3a, 0x32, 0x2a, 0x22, 0x1a, 0x12, 0x0a, 0x02,
      0x3c, 0x34, 0x2c, 0x24, 0x1c, 0x14, 0x0c, 0x04, 0x3e, 0x36, 0x2e, 0x26, 0x1e, 0x16, 0x0e, 0x06]
IP_INV = [0x27, 0x07, 0x2f, 0x0f, 0x37, 0x17, 0x3f, 0x1f, 0x26, 0x06, 0x2e, 0x0e, 0x36, 0x16, 0x3e, 0x1e,
          0x25, 0x05, 0x2d, 0x0d, 0x35, 0x15, 0x3d, 0x1d, 0x24, 0x04, 0x2c, 0x0c, 0x34, 0x14, 0x3c, 0x1c,
          0x23, 0x03, 0x2b, 0x0b, 0x33, 0x13, 0x3b, 0x1b, 0x22, 0x02, 0x2a, 0x0a, 0x32, 0x12, 0x3a, 0x1a,
          0x21, 0x01, 0x29, 0x09, 0x31, 0x11, 0x39, 0x19, 0x20, 0x00, 0x28, 0x08, 0x30, 0x10, 0x38, 0x18]
KEY_PERM = [0x38, 0x30, 0x28, 0x20, 0x18, 0x10, 0x08, 0x00, 0x39, 0x31, 0x29, 0x21, 0x19, 0x11, 0x09, 0x01,
            0x3a, 0x32, 0x2a, 0x22, 0x1a, 0x12, 0x0a, 0x02, 0x3b, 0x33, 0x2b, 0x23, 0x3e, 0x36, 0x2e, 0x26,
            0x1e, 0x16, 0x0e, 0x06, 0x3d, 0x35, 0x2d, 0x25, 0x1d, 0x15, 0x0d, 0x05, 0x3c, 0x34, 0x2c, 0x24,
            0x1c, 0x14, 0x0c, 0x04, 0x1b, 0x13, 0x0b, 0x03]
KEY_COMP = [0x0d, 0x10, 0x0a, 0x17, 0x00, 0x04, 0x02, 0x1b, 0x0e, 0x05, 0x14, 0x09, 0x16, 0x12, 0x0b, 0x03,
            0x19, 0x07, 0x0f, 0x06, 0x1a, 0x13, 0x0c, 0x01, 0x2d, 0x38, 0x23, 0x29, 0x33, 0x3b, 0x22, 0x2c,
            0x37, 0x31, 0x25, 0x34, 0x30, 0x35, 0x2b, 0x3c, 0x26, 0x39, 0x32, 0x2e, 0x36, 0x28, 0x21, 0x24]
KEY_EXP = [0x1f, 0x00, 0x01, 0x02, 0x03, 0x04, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x07, 0x08, 0x09, 0x0a,
           0x0b, 0x0c, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f, 0x10, 0x0f, 0x10, 0x11, 0x12, 0x13, 0x14, 0x13, 0x14,
           0x15, 0x16, 0x17, 0x18, 0x17, 0x18, 0x19, 0x1a, 0x1b, 0x1c, 0x1b, 0x1c, 0x1d, 0x1e, 0x1f, 0x00]
SHIFT = [0x80000000 >> i for i in range(32)] + [0x8000000000000000 >> i for i in range(32)]

QRC_LINE_RE = re.compile(r'^\[(\d+),(\d+)\](.*)$')
QRC_WORD_RE = re.compile(r'\((\d+),(\d+)(?:,-?\d+)?\)([^()]*)')
QRC_CONTENT_RE = re.compile(r'LyricContent="(.*?)"\s*/>', re.S)


def _shift(v):
    return SHIFT[v & 0x3f]


def _map_bits(src, table):
    """按表的索引位序重排 64 位（表的位序与 Go 移植源保持一致）。"""
    mid = len(table) // 2
    lo = hi = 0
    for i, v in enumerate(table[:mid]):
        if _shift(v) & src:
            lo |= _shift(i)
    for i, v in enumerate(table[mid:]):
        if _shift(v) & src:
            hi |= _shift(i)
    return (hi << 32) | lo


def _map_u32(src, table):
    res = 0
    for i, v in enumerate(table):
        if _shift(v) & src:
            res |= _shift(i)
    return res & 0xffffffff


def _update_param(p, shift_left):
    return ((p << shift_left) | ((p >> (28 - shift_left)) & 0xFFFFFFF0)) & 0xffffffff


def _subkeys(key, encrypt):
    param = _map_bits(int.from_bytes(key, "little"), KEY_PERM)
    c, d = param & 0xffffffff, param >> 32
    out = [0] * 16
    for i, s in enumerate(KEY_RND_SHIFTS):
        idx = i if encrypt else 15 - i
        c = _update_param(c, s)
        d = _update_param(d, s)
        out[idx] = _map_bits((d << 32) | c, KEY_COMP)
    return out


def _sbox(state):
    res = 0
    for i, sh in enumerate(LARGE_STATE_SHIFTS):
        res = ((res << 4) | SBOXES[i][(state >> sh) & 0x3f]) & MASK64
    return res


def _round(state, key):
    hi, lo = state >> 32, state & 0xffffffff
    st = _map_bits((hi << 32) | hi, KEY_EXP) ^ key
    nlo = _map_u32(_sbox(st), P_BOX) ^ lo
    return (nlo << 32) | hi


def _block(data, keys):
    state = _map_bits(data, IP)
    for k in keys:
        state = _round(state, k)
    state = ((state >> 32) | (state << 32)) & MASK64
    return _map_bits(state, IP_INV)


def _transform(buf, key, encrypt):
    keys = _subkeys(key, encrypt)
    out = bytearray(len(buf))
    for i in range(0, len(buf), 8):
        v = _block(int.from_bytes(buf[i:i + 8], "little"), keys)
        out[i:i + 8] = v.to_bytes(8, "little")
    return bytes(out)


def _qmc_decode(data):
    return bytes(b ^ QMC1_KEY[i & 0x7F] for i, b in enumerate(data))


def decrypt_qrc(raw):
    """qrc 文件字节 → QRC XML 文本。"""
    if raw[:len(QRC_QMC_MAGIC)] == QRC_QMC_MAGIC:
        data = _qmc_decode(raw)[len(QRC_QMC_MAGIC):]
    else:
        data = raw
    if len(data) % 8:
        data = data[:len(data) - len(data) % 8]
    data = _transform(data, b"!@#)(NHL", False)
    data = _transform(data, b"123ZXC!@", True)
    data = _transform(data, b"!@#)(*$%", False)
    return zlib.decompress(data).decode("utf-8", errors="ignore")


def parse_qrc(xml_text):
    """QRC XML → [{start_ms, end_ms, text, words}, ...]。

    直接对原始 XML 取 LyricContent 属性：ElementTree 会把属性里的换行
    规范成空格，丢掉逐行时间轴。
    """
    m = QRC_CONTENT_RE.search(xml_text)
    if not m:
        return []
    content = html.unescape(m.group(1)).replace("\r", "")
    lines = []
    for raw_line in content.split("\n"):
        m = QRC_LINE_RE.match(raw_line.strip())
        if not m:
            continue
        start, dur = int(m.group(1)), int(m.group(2))
        body = m.group(3)
        words = []
        pos = 0
        for wm in QRC_WORD_RE.finditer(body):
            # QRC 的逐词 offset 是歌曲绝对时间（与行首时间同基准），不能再叠加行起点
            off, wdur, text = int(wm.group(1)), int(wm.group(2)), wm.group(3)
            # 词组之外散落的文字（常见于行首，如「词：」）并入相邻词，避免丢字
            text = body[pos:wm.start()] + text
            pos = wm.end()
            if text:
                words.append({"start_ms": off, "end_ms": off + wdur, "text": text})
        tail = body[pos:]
        if tail:
            if words:
                words[-1]["text"] += tail
            else:
                words.append({"start_ms": start, "end_ms": start + dur, "text": tail})
        text = "".join(w["text"] for w in words).strip()
        if not text:
            continue
        lines.append({"start_ms": start, "end_ms": start + dur,
                      "text": text, "words": words})
    lines.sort(key=lambda x: x["start_ms"])
    for i, ln in enumerate(lines):
        if ln["end_ms"] <= ln["start_ms"]:
            ln["end_ms"] = lines[i + 1]["start_ms"] if i + 1 < len(lines) else ln["start_ms"] + 5000
    return lines
