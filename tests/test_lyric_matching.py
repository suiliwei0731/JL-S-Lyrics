# -*- coding: utf-8 -*-
"""歌词匹配评分与名称清洗纯函数回归测试。"""
from lyrics.online_sources import _clean_name, _pick_best


def test_pick_best_empty_or_no_synced_returns_none():
    assert _pick_best([], 200) is None
    assert _pick_best([{"plainLyrics": "x", "duration": 200}], 200) is None


def test_pick_best_prefers_closest_duration():
    r_far = {"syncedLyrics": "[00:01]a", "duration": 200}
    r_close = {"syncedLyrics": "[00:01]b", "duration": 240}
    assert _pick_best([r_far, r_close], 240) is r_close


def test_pick_best_tiebreak_prefers_simplified_chars():
    r_trad = {"syncedLyrics": "萬國", "duration": 240}
    r_simp = {"syncedLyrics": "中国", "duration": 240}
    assert _pick_best([r_trad, r_simp], 240) is r_simp


def test_clean_name():
    assert _clean_name("Hello World") == "helloworld"
    assert _clean_name(None) == ""
