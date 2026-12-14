# -*- coding: utf-8 -*-
"""qrc_decoder 纯函数回归测试：QRC XML 解析 + 解密 round-trip。"""
import zlib

from qrc_decoder import _transform, decrypt_qrc, parse_qrc

TWO_LINE_XML = (
    '<Lyric LyricContent="[1000,500](1000,200)你(1200,300)好&#10;'
    '[2000,600](2000,300)世(2300,300)界" />'
)


def _encrypt_for_test(plaintext):
    """用 decrypt_qrc 的逆过程构造一份合法密文，仅用于 round-trip 测试。"""
    data = zlib.compress(plaintext.encode("utf-8"))
    if len(data) % 8:
        data += b"\x00" * (8 - len(data) % 8)
    # 解密顺序：k1(False) → k2(True) → k3(False) → zlib；加密取逆序
    data = _transform(data, b"!@#)(*$%", True)
    data = _transform(data, b"123ZXC!@", False)
    data = _transform(data, b"!@#)(NHL", True)
    return data


def test_parse_qrc_two_lines_with_words():
    lines = parse_qrc(TWO_LINE_XML)
    assert len(lines) == 2
    assert lines[0] == {
        "start_ms": 1000, "end_ms": 1500, "text": "你好",
        "words": [
            {"start_ms": 1000, "end_ms": 1200, "text": "你"},
            {"start_ms": 1200, "end_ms": 1500, "text": "好"},
        ],
    }
    assert lines[1] == {
        "start_ms": 2000, "end_ms": 2600, "text": "世界",
        "words": [
            {"start_ms": 2000, "end_ms": 2300, "text": "世"},
            {"start_ms": 2300, "end_ms": 2600, "text": "界"},
        ],
    }


def test_parse_qrc_word_timing_is_absolute_not_relative_to_line():
    """回归：QRC 逐词 offset 是歌曲绝对时间，不能叠加行首时间（曾导致逐字卡住）。"""
    lines = parse_qrc('<Lyric LyricContent="[5000,500](5000,200)字" />')
    assert lines[0]["words"][0]["start_ms"] == 5000


def test_parse_qrc_plain_text_line_becomes_single_word():
    lines = parse_qrc('<Lyric LyricContent="[5000,500]间奏" />')
    assert lines == [{
        "start_ms": 5000, "end_ms": 5500, "text": "间奏",
        "words": [{"start_ms": 5000, "end_ms": 5500, "text": "间奏"}],
    }]


def test_parse_qrc_fixes_zero_duration_to_next_line_or_5s():
    lines = parse_qrc('<Lyric LyricContent="[1000,0]a&#10;[3000,500]b" />')
    assert lines[0]["end_ms"] == 3000
    assert lines[1]["end_ms"] == 3500
    last = parse_qrc('<Lyric LyricContent="[5000,0]c" />')
    assert last[0]["end_ms"] == 10000


def test_parse_qrc_sorts_lines_by_start():
    lines = parse_qrc('<Lyric LyricContent="[3000,500]b&#10;[1000,500]a" />')
    assert [ln["start_ms"] for ln in lines] == [1000, 3000]


def test_parse_qrc_without_lyric_content_returns_empty():
    assert parse_qrc('<Lyric />') == []
    assert parse_qrc("") == []


def test_decrypt_qrc_roundtrip():
    plain = "hello 世界"
    assert decrypt_qrc(_encrypt_for_test(plain)) == plain
