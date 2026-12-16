# -*- coding: utf-8 -*-
"""网易云本机数据与参考音频来源的纯函数测试。

netease.py 只读 webdb.dat（可能不存在），netease_audio.py 的解码依赖 winsdk /
系统解码器；这里只覆盖不触盘、不触系统组件的部分：名称标准化、字段解析、
按歌名/歌手反查 songid、缓存定位、XOR 查表与歌曲未知时的回退。
"""
import os

import netease
from player import netease_audio
from players import get_player


def _json(name, artists, duration=200000):
    return ('{"name": "%s", "duration": %d, "artists": [%s]}'
            % (name, duration, ", ".join('{"name": "%s"}' % a for a in artists)))


def test_norm_strips_spaces_and_lowercases():
    assert netease._norm("  Hello  World ") == "helloworld"
    assert netease._norm(None) == ""
    assert netease._norm("") == ""


def test_info_parses_name_and_artists():
    assert netease._info(_json("恋爱脑", ["soldier", "刀酱"])) == ("恋爱脑", "soldier/刀酱")
    assert netease._info('{"artists": []}') is None
    assert netease._info("not json") is None
    assert netease._info(None) is None


def test_find_song_id_matches_title_and_artist(monkeypatch):
    monkeypatch.setattr(netease, "_tracks", lambda: [
        ("1", "恋爱脑", "soldier/刀酱"),
        ("2", "别的歌", "别人"),
    ])
    assert netease.find_song_id("恋爱脑", "soldier/刀酱") == "1"
    # 歌名必须完全一致
    assert netease.find_song_id("恋爱", "soldier") is None
    assert netease.find_song_id("", "soldier") is None


def test_find_song_id_prefers_exact_artist_over_partial(monkeypatch):
    monkeypatch.setattr(netease, "_tracks", lambda: [
        ("1", "歌", "张三/李四"),   # 包含：+30
        ("2", "歌", "张三"),        # 完全一致：+60，应胜出
    ])
    assert netease.find_song_id("歌", "张三") == "2"


def test_find_song_id_without_artist_takes_first(monkeypatch):
    # 无歌手时只看歌名，同分取列表靠前者（_tracks 已按最近播放排序）
    monkeypatch.setattr(netease, "_tracks", lambda: [
        ("1", "歌", "甲"),
        ("2", "歌", "乙"),
    ])
    assert netease.find_song_id("歌", "") == "1"


def test_cache_uc_path_prefers_320(monkeypatch, tmp_path):
    monkeypatch.setattr(netease, "cache_dir", lambda: str(tmp_path))
    (tmp_path / "9-128-abc.uc").write_bytes(b"a")
    (tmp_path / "9-320-xyz.uc").write_bytes(b"b")
    assert os.path.basename(netease.cache_uc_path("9")) == "9-320-xyz.uc"


def test_cache_uc_path_falls_back_and_missing(monkeypatch, tmp_path):
    monkeypatch.setattr(netease, "cache_dir", lambda: str(tmp_path))
    assert netease.cache_uc_path("9") is None
    assert netease.cache_uc_path(None) is None
    (tmp_path / "9-128-only.uc").write_bytes(b"a")
    assert os.path.basename(netease.cache_uc_path("9")) == "9-128-only.uc"


def test_xor_table_is_bytewise_0xa3():
    assert len(netease_audio._XOR_TABLE) == 256
    assert netease_audio._XOR_TABLE[0] == 0xA3
    assert netease_audio._XOR_TABLE[0xA3] == 0
    assert b"AB".translate(netease_audio._XOR_TABLE) == bytes([0x41 ^ 0xA3, 0x42 ^ 0xA3])


def test_reference_wave_none_when_song_unknown(monkeypatch):
    monkeypatch.setattr(netease, "find_song_id", lambda title, artist: None)
    assert netease_audio.reference_wave(None, "歌", "手") is None


def test_reference_wave_none_when_cache_missing(monkeypatch):
    monkeypatch.setattr(netease, "find_song_id", lambda title, artist: "9")
    monkeypatch.setattr(netease, "cache_uc_path", lambda song_id: None)
    assert netease_audio.reference_wave(None, "歌", "手") is None


def test_decoded_wav_none_for_missing_cache_file(tmp_path):
    assert netease_audio._decoded_wav("9", str(tmp_path / "nope.uc")) is None


def test_netease_player_registration():
    p = get_player("netease")
    assert p["progress"] == "audio"
    assert p["audio_source"] == "netease"
    assert p["title_source"] == "window"
    assert p["proc"] == ("cloudmusic",)
    assert p["lyric_online"] == ("netease",)
    assert p["lyric_local"] == ()


def test_netease_online_source_registered():
    from lyrics import provider
    assert "netease" in provider._ONLINE_SOURCES
