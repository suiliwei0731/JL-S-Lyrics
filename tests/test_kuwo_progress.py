# -*- coding: utf-8 -*-
"""酷我进度来源（回环音频 + 本地缓存频谱匹配）的纯函数测试。

numpy / soundfile / pyaudiowpatch 只在酷我进度里用到，未安装时相关用例跳过，
其余用例（缓存发现、未就绪时的读取）仍会执行。
"""
import os

import pytest

from player import audio_progress as ap


def test_read_returns_none_before_reference_loaded():
    tracker = ap.AudioProgress({"audio_cache": ("不存在的目录",)})
    assert tracker.read() is None


def test_make_source_selects_by_audio_source():
    assert isinstance(ap._make_source({"audio_source": "netease"}, lambda: ("", "")),
                      ap._NeteaseSource)
    assert isinstance(ap._make_source({"audio_cache": ("x",)}, None), ap._FilesSource)
    assert isinstance(ap._make_source(None, None), ap._FilesSource)


def test_latest_ogg_picks_newest_and_missing_dir(tmp_path):
    old = tmp_path / "1.ogg"
    new = tmp_path / "2.ogg"
    old.write_bytes(b"a")
    new.write_bytes(b"bb")
    os.utime(old, (10, 10))
    os.utime(new, (20, 20))
    assert ap._latest_ogg([str(tmp_path)]) == new
    assert ap._latest_ogg([str(tmp_path / "missing")]) is None
    assert ap._latest_ogg([]) is None


def test_correlate_localizes_shifted_window():
    np = pytest.importorskip("numpy")
    rng = np.random.default_rng(0)
    ref = rng.standard_normal((400, 8)).astype("float32")
    query = ref[120:200].copy()
    z = ap._correlate(np, ref, query)
    assert int(z.argmax()) == 120


def test_features_are_unit_normalized_per_frame():
    np = pytest.importorskip("numpy")
    wave = np.random.default_rng(1).standard_normal((44100 * 3, 2)).astype("float32")
    feats = ap._features(np, wave, 44100)
    assert feats.ndim == 2 and feats.shape[0] > 0
    norms = np.linalg.norm(feats, axis=1)
    assert np.allclose(norms, 1.0, atol=1e-5)


def test_features_returns_none_for_too_short_input():
    np = pytest.importorskip("numpy")
    assert ap._features(np, np.zeros((10, 1), dtype="float32"), 44100) is None
