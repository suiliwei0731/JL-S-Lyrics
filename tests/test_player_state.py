# -*- coding: utf-8 -*-
"""player_state 窗口标题解析纯函数测试。

player_state 依赖 winsdk / uiautomation（仅 Windows），非 Windows 环境下
整个模块跳过，不影响其余测试。
"""
import pytest

player_state = pytest.importorskip("player.state")
_parse_window_track = player_state._parse_window_track

KUGOU = {"brand": "酷狗音乐", "artist_first": True}
QQ = {"brand": "QQ音乐", "artist_first": False}
KUWO = {"brand": "酷我音乐", "artist_first": False, "title_sep": "-"}


def test_parse_kugou_window_title_strips_brand_artist_first():
    assert _parse_window_track("花粥 - 早起歌 - 酷狗音乐", KUGOU) == ("早起歌", "花粥")


def test_parse_kuwo_window_title_no_space_artist_last():
    """酷我标题形如「歌名-歌手-酷我音乐」，无空格且歌手在后。"""
    assert _parse_window_track("爱情的索嗨 (酱嗨版)-刀酱-酷我音乐 ", KUWO) == (
        "爱情的索嗨 (酱嗨版)", "刀酱")


def test_parse_kuwo_title_containing_separator_keeps_full_name():
    """歌名本身含「-」时按末尾分隔符切分，歌手取最后一段。"""
    assert _parse_window_track("A-B-C-歌手-酷我音乐", KUWO) == ("A-B-C", "歌手")


def test_parse_kuwo_window_title_only_brand():
    assert _parse_window_track("酷我音乐", KUWO) == ("", "")


def test_parse_qq_window_title_title_first():
    assert _parse_window_track("七里香 - 周杰伦", QQ) == ("七里香", "周杰伦")


def test_parse_window_title_strips_qq_brand_suffix():
    assert _parse_window_track("七里香 - 周杰伦 - QQ音乐", QQ) == ("七里香", "周杰伦")


def test_parse_window_title_empty_or_unparseable():
    assert _parse_window_track("", QQ) == ("", "")
    assert _parse_window_track(None, KUGOU) == ("", "")
    assert _parse_window_track("无分隔符", QQ) == ("", "")


def test_track_key_distinguishes_same_name_tracks():
    """同名歌曲靠专辑 / 曲目号区分，避免连续同名曲目被判成没切歌。"""
    _track_key = player_state._track_key
    studio = _track_key("七里香", "周杰伦", "七里香", 1)
    live = _track_key("七里香", "周杰伦", "2004 无与伦比演唱会", 3)
    assert studio != live
    assert studio == _track_key(" 七里香 ", "周杰伦", "七里香", 1)


def test_track_key_falls_back_to_title_and_artist():
    """没有专辑信息时退化为歌名 + 歌手（酷狗只有窗口标题的情况）。"""
    _track_key = player_state._track_key
    assert _track_key("早起歌", "花粥", "", None) == _track_key("早起歌", "花粥")
    assert _track_key("早起歌", "花粥") != _track_key("早起歌", "花粥2")
