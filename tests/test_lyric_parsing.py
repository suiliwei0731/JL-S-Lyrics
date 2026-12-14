# -*- coding: utf-8 -*-
"""歌词解析与标准化纯函数回归测试。"""
from lyrics.local_sources import _parse_krc_name, _parse_qrc_name
from lyrics.parsing import _decode_krc, _norm_key, parse_krc, parse_lrc
from lyrics.provider import _sanitize


def test_parse_krc_basic_with_offset():
    text = (
        "[offset:500]\n"
        "[1000,500]<0,200,0>你<200,300,0>好\n"
        "[2000,600]<0,300,0>世<300,300,0>界\n"
    )
    lines = parse_krc(text)
    assert len(lines) == 2
    # offset 叠加到行首
    assert lines[0]["start_ms"] == 1500
    assert lines[0]["end_ms"] == 2000
    assert lines[0]["text"] == "你好"
    assert lines[0]["words"] == [
        {"start_ms": 1500, "end_ms": 1700, "text": "你"},
        {"start_ms": 1700, "end_ms": 2000, "text": "好"},
    ]
    assert lines[1]["start_ms"] == 2500


def test_parse_krc_word_offsets_are_relative_to_line_start():
    """KRC 逐词 offset 相对行首（与 QRC 的绝对时间基准不同）。"""
    lines = parse_krc("[5000,500]<100,200,0>字\n")
    assert lines[0]["words"][0]["start_ms"] == 5100


def test_parse_krc_sorts_lines_and_fixes_zero_duration():
    lines = parse_krc("[1000,0]a\n[3000,500]b\n")
    assert [ln["start_ms"] for ln in lines] == [1000, 3000]
    assert lines[0]["end_ms"] == 3000
    last = parse_krc("[5000,0]c\n")
    assert last[0]["end_ms"] == 10000


def test_parse_krc_ignores_metadata_lines():
    lines = parse_krc("[ti:title]\n[ar:artist]\n[1000,500]<0,500,0>歌词\n")
    assert len(lines) == 1
    assert lines[0]["text"] == "歌词"


def test_parse_lrc_basic():
    text = "[00:01.00]第一行\n[00:02.50]第二行\n[00:04.00]第三行\n"
    lines = parse_lrc(text)
    assert [(ln["start_ms"], ln["text"]) for ln in lines] == [
        (1000, "第一行"), (2500, "第二行"), (4000, "第三行"),
    ]
    assert lines[0]["end_ms"] == 2500
    assert lines[-1]["end_ms"] == 9000  # 最后一行默认 +5000


def test_parse_lrc_multiple_timestamps_one_line():
    lines = parse_lrc("[00:01.00][00:03.00]重复行\n")
    assert [ln["start_ms"] for ln in lines] == [1000, 3000]
    assert all(ln["text"] == "重复行" for ln in lines)


def test_parse_lrc_millisecond_separators():
    lines = parse_lrc("[00:01.500]点\n[00:02:500]冒\n")
    assert [ln["start_ms"] for ln in lines] == [1500, 2500]


def test_parse_lrc_ignores_metadata():
    assert parse_lrc("[ti:Title]\n[ar:Artist]\n") == []


def test_decode_krc_plaintext_krc():
    assert _decode_krc(b"[1000,500]<0,200,0>hi")[0]["text"] == "hi"


def test_decode_krc_falls_back_to_lrc():
    lines = _decode_krc(b"[00:01.00]fallback\n")
    assert lines and lines[0]["text"] == "fallback"


def test_norm_key_removes_separators_and_lowercases():
    assert _norm_key("Hello - World_Test.") == "helloworldtest"
    assert _norm_key("A·B・C") == "abc"
    assert _norm_key("") == ""
    assert _norm_key(None) == ""


def test_sanitize_replaces_path_unsafe_chars():
    assert _sanitize("a/b:c*d?") == "a_b_c_d_"
    assert _sanitize("  x  ") == "x"
    assert _sanitize(None) == ""


def test_parse_krc_name_with_hash_suffix():
    stem = "周杰伦 - 七里香-0123456789abcdef0123456789abcdef-12345-0"
    assert _parse_krc_name(stem) == ("周杰伦", "七里香")


def test_parse_krc_name_without_suffix_or_separator():
    assert _parse_krc_name("周杰伦 - 七里香") == ("周杰伦", "七里香")
    assert _parse_krc_name("只有歌名") == ("", "只有歌名")


def test_parse_qrc_name_main_lyric():
    assert _parse_qrc_name("周杰伦 - 七里香 - 238 - 专辑_qm") == ("周杰伦", "七里香", 238)


def test_parse_qrc_name_skips_translation_files():
    assert _parse_qrc_name("周杰伦 - 七里香 - 238 - 专辑_qmRoma") is None
    assert _parse_qrc_name("bad name_qm") is None
