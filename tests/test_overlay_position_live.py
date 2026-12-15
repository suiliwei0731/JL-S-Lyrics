"""交互桌面上设置 JL_TEST_WEBVIEW=1，运行真实浮窗的坐标回归。"""
import ctypes
import json
import os
import time
from ctypes import wintypes
from pathlib import Path

import pytest

from core.config import DEFAULTS
from ui.overlay_api import OverlayApi
from ui.window import window_handle

OVERLAY_PAGE = Path(__file__).resolve().parents[1] / "src/frontend/overlay.html"


def song(seed, count=12):
    return [dict(text=seed * (6 + (i % 5) * 3), start_ms=i * 5000, end_ms=(i + 1) * 5000)
            for i in range(count)]


# 布局参数与字号全程不变，只切歌：确保浮窗原点不因切歌/搜索中/无歌词而移动
SONG_PHASES = [
    ("首曲中段", dict(lyric_status="ok", lines=song("一"), position_ms=26000)),
    ("搜索中", dict(lyric_status="searching", lines=[])),
    ("次曲开头", dict(lyric_status="ok", lines=song("二"), position_ms=500)),
    ("次曲中段", dict(lyric_status="ok", lines=song("二"), position_ms=31000)),
    ("整首无歌词", dict(lyric_status="none", lines=[])),
    ("三曲中段", dict(lyric_status="ok", lines=song("三"), position_ms=31000)),
]

SONG_LAYOUTS = [
    ("横排单行左", dict(lyric_mode="parallel", align="left", letter_rows=1, vertical=False)),
    ("横排单行中", dict(lyric_mode="parallel", align="center", letter_rows=1, vertical=False)),
    ("横排单行右", dict(lyric_mode="parallel", align="right", letter_rows=1, vertical=False)),
    ("竖排单行左", dict(lyric_mode="parallel", align="left", letter_rows=1, vertical=True)),
    ("扇形左", dict(lyric_mode="fan", align="left", letter_rows=1, vertical=False)),
    ("双行信笺", dict(lyric_mode="letter", align="left", letter_rows=2, vertical=False)),
]


@pytest.mark.skipif(os.getenv("JL_TEST_WEBVIEW") != "1", reason="需要 Windows 交互桌面")
def test_overlay_song_switch_keeps_screen_position():
    """布局参数与字号不变时，切歌、搜索中、整首无歌词都不应移动浮窗。"""
    import webview

    class Probe(OverlayApi):
        def get_state(self):
            return json.dumps(self.snapshot)

    base = dict(DEFAULTS, connected=True, playing=False, scroll_speed=0, cur_size=32,
                other_size=24, prev_rows=2, next_rows=2, line_gap=20, max_chars=12,
                tri_size=0)
    api = Probe()
    api.snapshot = dict(base, **SONG_PHASES[0][1])
    win = webview.create_window("浮窗切歌回归", OVERLAY_PAGE.as_uri(), js_api=api,
                                frameless=True, width=900, height=400)
    api._window = win
    errors = []

    def run():
        try:
            win.events.loaded.wait(15)
            hwnd = window_handle(win)
            user = ctypes.windll.user32
            for name, layout in SONG_LAYOUTS:
                api.snapshot = dict(base, **layout)
                time.sleep(1.4)
                # 除了屏内位置，再测一次部分出屏的位置（历史上这条路径会把窗口拉回屏内）
                spots = [(300, 260)]
                if name in ("横排单行左", "双行信笺"):
                    spots.append((-140, 200))
                for x, y in spots:
                    assert user.SetWindowPos(hwnd, None, x, y, 0, 0, 0x0015)
                    time.sleep(1.0)
                    for phase, patch in SONG_PHASES:
                        api.snapshot = dict(api.snapshot, **patch)
                        end = time.monotonic() + 1.0
                        while time.monotonic() < end:
                            r = wintypes.RECT()
                            assert user.GetWindowRect(hwnd, ctypes.byref(r))
                            assert (r.left, r.top) == (x, y), (name, phase, x, y, r.left, r.top)
                            time.sleep(0.04)
        except Exception as exc:
            errors.append(exc)
        finally:
            win.destroy()

    webview.start(run, gui="edgechromium")
    if errors:
        raise errors[0]


@pytest.mark.skipif(os.getenv("JL_TEST_WEBVIEW") != "1", reason="需要 Windows 交互桌面")
def test_overlay_settings_keep_screen_position():
    import webview

    class Probe(OverlayApi):
        def get_state(self):
            return json.dumps(self.snapshot)

    lines = [dict(text="歌" * 28, start_ms=i * 3000, end_ms=(i + 1) * 3000) for i in range(6)]
    api = Probe()
    api.snapshot = dict(DEFAULTS, connected=True, playing=False, lines=lines, position_ms=100,
                        scroll_speed=0, cur_size=32, triangle=True)
    page = Path(__file__).resolve().parents[1] / "src/frontend/overlay.html"
    win = webview.create_window("浮窗坐标回归", page.as_uri(), js_api=api, frameless=True)
    api._window = win
    errors = []

    def run():
        try:
            win.events.loaded.wait(15)
            hwnd = window_handle(win)
            user = ctypes.windll.user32
            for x, y in [(90, 80), (-185, 190)]:
                assert user.SetWindowPos(hwnd, None, x, y, 0, 0, 0x0015)
                widths, heights = set(), set()
                for patch in [
                    dict(lyric_mode="parallel", align="left", letter_rows=1, vertical=False, max_chars=6, tri_size=0),
                    dict(max_chars=50), dict(tri_size=60), dict(cur_size=52),
                    dict(line_gap=70, prev_rows=3, next_rows=2),
                    dict(align="center", vertical=True), dict(align="right", lyric_mode="fan"),
                    dict(lyric_mode="letter", align="left", letter_rows=2, letter_offset=155),
                    dict(lyric_status="searching", lines=[]), dict(lyric_status="none"),
                    dict(lyric_status="ok", lines=lines, vertical=False), dict(max_chars=6, tri_size=0),
                ]:
                    api.snapshot = dict(api.snapshot, **patch)
                    end = time.monotonic() + 0.85
                    while time.monotonic() < end:
                        r = wintypes.RECT()
                        assert user.GetWindowRect(hwnd, ctypes.byref(r))
                        assert (r.left, r.top) == (x, y), patch
                        widths.add(r.right - r.left)
                        heights.add(r.bottom - r.top)
                        time.sleep(0.04)
                assert len(widths) > 1 and len(heights) > 1
                # 量当前句句尾，而不是把“窗口左边没动”误作右对齐正确。
                api.snapshot = dict(api.snapshot, lyric_mode="parallel", letter_rows=1, align="right",
                                    cur_size=28, max_chars=6)
                time.sleep(0.85)
                edges, sizes = [], []
                for limit in (6, 24, 50, 6):
                    api.snapshot = dict(api.snapshot, max_chars=limit)
                    time.sleep(0.85)
                    r = wintypes.RECT()
                    assert user.GetWindowRect(hwnd, ctypes.byref(r))
                    fraction = win.evaluate_js(
                        "list.querySelector('.current .text').getBoundingClientRect().right / innerWidth"
                    )
                    sizes.append(r.right - r.left)
                    edges.append(r.left + fraction * sizes[-1])
                    assert r.top == y
                assert sizes[0] < sizes[1] < sizes[2] and sizes[-1] == sizes[0]
                assert max(edges) - min(edges) <= 2, edges
        except Exception as exc:
            errors.append(exc)
        finally:
            win.destroy()

    webview.start(run, gui="edgechromium")
    if errors:
        raise errors[0]
