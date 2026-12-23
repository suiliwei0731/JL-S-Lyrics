# -*- coding: utf-8 -*-
"""UIA ValuePattern 进度采集（全民K歌）。

全民K歌不注册 GSMTC 会话，进度滑块也没有 RangeValuePattern，但 ValuePattern.Value
是 0-1000 的进度千分数（约 0.2s 精度）；总时长从时间文本 `mm:ss | mm:ss` 右半读取。
它没有可读的播放/暂停按钮状态，因此用 value 是否推进判断播放状态：连续停滞超过
STALL_S 视为暂停，重新推进即恢复。

只读系统 UIA 控件，不读进程内存、不注入。调用方需已在 COM 初始化的线程中。
"""
import re
import time

TIME_RE = re.compile(r"(\d{1,2}):(\d{2})\s*[|/]\s*(\d{1,2}):(\d{2})")
VALUE_MAX = 1000.0
STALL_S = 1.2  # value 连续不变超过该秒数视为暂停（轮询 0.5s，容忍两拍抖动）


def parse_duration(text):
    """从 `mm:ss | mm:ss` 时间文本右侧解析总时长（秒）；失败返回 None。"""
    m = TIME_RE.search(text or "")
    if not m:
        return None
    dur = int(m.group(3)) * 60 + int(m.group(4))
    return dur if dur > 0 else None


def interpret_value(raw, last_value, last_change, now, stall_s=STALL_S,
                    last_playing=None):
    """由连续 value 采样推断播放状态。

    返回 (playing, should_report, last_value, last_change)：
    - 首次采样 playing 为 None（沿用调用方现有状态，避免暂停启动时误外推）
    - value 推进即认为在播放，并刷新变化时刻
    - value 停滞超过 stall_s 判为暂停；状态翻转时 should_report 为 True，
      即使位置没变也要上报，否则快照里的 playing 会卡在旧值
    """
    try:
        val = float(raw)
    except (TypeError, ValueError):
        return None, False, last_value, last_change
    if not (0.0 <= val <= VALUE_MAX):
        return None, False, last_value, last_change
    if last_value is None:
        return None, True, val, now
    if abs(val - last_value) > 0.001:
        return True, True, val, now
    playing = (now - last_change) < stall_s
    return playing, playing != last_playing, last_value, last_change


class UiaValueProgress:
    """缓存滑块与时间文本句柄，每拍只读属性值，不重扫整棵 UIA 树。"""

    def __init__(self, stall_s=STALL_S):
        self.stall_s = stall_s
        self._win = None
        self._slider = None
        self._time_ctrl = None
        self._last_value = None
        self._last_change = 0.0
        self._last_playing = None

    def reset(self):
        self._win = None
        self._slider = None
        self._time_ctrl = None
        self._last_value = None
        self._last_change = 0.0
        self._last_playing = None

    @staticmethod
    def _bfs_find(win, predicate, max_nodes=1500):
        q = [win]
        n = 0
        while q and n < max_nodes:
            c = q.pop(0)
            n += 1
            try:
                if predicate(c):
                    return c
            except Exception:
                pass
            try:
                q.extend(c.GetChildren())
            except Exception:
                pass
        return None

    def _find_slider(self, win):
        return self._bfs_find(
            win,
            lambda c: c.ControlTypeName == "SliderControl"
            and c.GetValuePattern() is not None,
        )

    def _find_time(self, win):
        return self._bfs_find(
            win,
            lambda c: c.ControlTypeName == "TextControl"
            and TIME_RE.search(c.Name or ""),
        )

    def read(self, win):
        """返回 {'pos_ms', 'dur_ms', 'playing'}；读不到返回 None。"""
        if win is None:
            self.reset()
            return None
        if win is not self._win:
            self.reset()
            self._win = win

        if self._slider is None:
            self._slider = self._find_slider(win)
        if self._slider is None:
            return None

        try:
            vp = self._slider.GetValuePattern()
            raw = vp.Value if vp is not None else None
        except Exception:
            self._slider = None
            return None
        if raw is None:
            self._slider = None
            return None

        if self._time_ctrl is None:
            self._time_ctrl = self._find_time(win)
        dur_s = None
        if self._time_ctrl is not None:
            try:
                dur_s = parse_duration(self._time_ctrl.Name or "")
            except Exception:
                self._time_ctrl = None
            if dur_s is None:
                self._time_ctrl = None
        if dur_s is None:
            self._time_ctrl = self._find_time(win)
            if self._time_ctrl is not None:
                try:
                    dur_s = parse_duration(self._time_ctrl.Name or "")
                except Exception:
                    dur_s = None

        # 没有总时长时不凑位置、也不消耗采样状态，等拿到时间文本再一起上报
        if dur_s is None:
            return None
        try:
            pos_ms = int(round(float(raw) / VALUE_MAX * dur_s * 1000))
        except (TypeError, ValueError):
            return None

        now = time.monotonic()
        playing, should_report, new_value, new_change = interpret_value(
            raw, self._last_value, self._last_change, now, self.stall_s,
            self._last_playing,
        )
        if not should_report:
            return None
        self._last_value, self._last_change, self._last_playing = (
            new_value, new_change, playing
        )
        return {"pos_ms": pos_ms, "dur_ms": int(dur_s * 1000), "playing": playing}
