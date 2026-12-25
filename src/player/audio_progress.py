# -*- coding: utf-8 -*-
"""音频回环进度来源：系统外放声音 + 本地缓存频谱匹配。

酷我 9.x / 网易云都没有 GSMTC 会话（枚举为 0），主窗口也不给可用的进度控件，
在「不注入、不读进程内存」的约束下没有现成的进度通道。它们能提供的是两样东西：

1. 当前歌曲的完整音频缓存：解出来就是总时长与参考波形；
2. 系统播放回环（WASAPI loopback）：正在播出的声音。

把回环音频与缓存音频都转成频谱特征（STFT 幅度谱的分频带差分）后做互相关，
就能定位「正在出声的片段」落在缓存里的绝对秒数。因为它是绝对匹配：
seek 之后能重新定位，暂停时回环静音可据此判定。匹配放在独立线程里，
避免拖住 player/state.py 0.5s 的采样节拍。

参考音频由 players.py 的 ``audio_source`` 决定，两家的缓存形态不同：

- ``files``  ：酷我 ``bin\\temp\\KMusic\\*.ogg``，取最新写入的一个，soundfile 直接读；
- ``netease``：由歌名/歌手在 webdb.dat 反查 songid，取 ``Cache\\Cache\\<songid>-320-*.uc``，
  解密解码见 player/netease_audio.py。

局限性（实测结论）：整行歌词、无逐字；静音即判暂停，系统静音时会一并停住。
"""

from __future__ import annotations

import glob
import logging
import os
import threading
import time
from pathlib import Path

logger = logging.getLogger("player.audio")

# 频谱特征参数（与验证脚本一致）
HOP = 110            # 特征帧步长：11025Hz 下约 10ms
FRAME = 1024
BANDS = 48
TARGET_RATE = 11025

WINDOW_S = 2.0       # 每轮采集回环的时长
SILENT_RMS = 1e-4    # 低于此值视为静音（暂停 / 未播放）
MIN_SCORE = 1.0      # 匹配可信的最低相关分，过低则保留上次位置
WAIT_S = 0.5         # 缓存缺失 / 解码失败时的重试间隔


def _deps():
    """按需导入音频依赖，未选酷我时不引入 numpy。"""
    import numpy as np
    import pyaudiowpatch as pa
    import soundfile as sf
    return np, pa, sf


def _features(np, wave, rate):
    """把波形转成逐帧归一化的频谱差分特征（对增益/编码差异不敏感）。"""
    if wave.ndim == 1:
        wave = wave.reshape(-1, 1)
    mono = wave.mean(axis=1)
    idx = np.arange(len(mono))
    t = np.arange(0, max(len(mono) - 1, 1), rate / TARGET_RATE)
    y = np.interp(t, idx, mono)
    if len(y) < FRAME:
        return None
    frames = np.lib.stride_tricks.sliding_window_view(y, FRAME)[::HOP]
    power = np.abs(np.fft.rfft(frames * np.hanning(FRAME))) ** 2
    edges = np.unique(np.geomspace(5, 460, BANDS).astype(int))
    spec = np.log(1e-12 + np.stack(
        [power[:, a:b].mean(axis=1) for a, b in zip(edges, edges[1:])], axis=1))
    diff = np.clip(spec[5:] - spec[:-5], -3, 3)
    return diff / np.maximum(1e-6, np.linalg.norm(diff, axis=1, keepdims=True))


def _correlate(np, ref, q):
    """逐频带互相关后对频带取平均，返回每个候选起点的分数。"""
    z = np.zeros(ref.shape[0] - q.shape[0] + 1)
    for j in range(q.shape[1]):
        z += np.correlate(ref[:, j], q[:, j], "valid")
    return z / q.shape[1]


def _latest_ogg(patterns):
    """在候选缓存目录里找到最近写入的 .ogg（酷我同一时刻只缓存当前歌曲）。"""
    newest = None
    newest_mtime = -1.0
    for pattern in patterns:
        for hit in glob.glob(os.path.expandvars(pattern)):
            if not os.path.isdir(hit):
                continue
            for f in Path(hit).glob("*.ogg"):
                try:
                    mtime = f.stat().st_mtime
                except OSError:
                    continue
                if mtime > newest_mtime:
                    newest, newest_mtime = f, mtime
    return newest


class _FilesSource:
    """参考音频来自播放器直接落盘的音频文件（酷我 KMusic/*.ogg）。

    stamp 用路径 + 大小 + mtime：切歌就会换文件，同一首不会再解码。
    """

    def __init__(self, patterns):
        self.patterns = tuple(patterns or ())

    def stamp(self):
        path = _latest_ogg(self.patterns)
        if path is None:
            return None
        try:
            stat = path.stat()
        except OSError:
            return None
        return (str(path), stat.st_size, int(stat.st_mtime))

    def load(self, sf):
        path = _latest_ogg(self.patterns)
        if path is None:
            return None
        return sf.read(str(path), always_2d=True, dtype="float32")


class _NeteaseSource:
    """参考音频由网易云缓存解码而来（见 player/netease_audio.py）。

    stamp 就是 songid：歌名/歌手变了才会重新反查与解码。
    """

    def __init__(self, track):
        self.track = track

    def stamp(self):
        import netease
        title, artist = self.track()
        song_id = netease.find_song_id(title, artist)
        return song_id if netease.cache_uc_path(song_id) else None

    def load(self, sf):
        from player import netease_audio
        title, artist = self.track()
        return netease_audio.reference_wave(sf, title, artist)


def _make_source(player, track):
    if (player or {}).get("audio_source") == "netease":
        return _NeteaseSource(track)
    return _FilesSource((player or {}).get("audio_cache") or ())


class AudioProgress:
    """后台线程维护「当前播放秒数」，供 player/state.py 采样。

    player：players.py 的注册项，audio_source 决定参考音频来源，
    未指定时按 files 处理（用 audio_cache 的 glob 找酷我 ogg）。
    track ：返回当前 (歌名, 歌手) 的函数，供按歌定位缓存的来源使用。
    """

    def __init__(self, player=None, track=None):
        self._source = _make_source(player, track or (lambda: ("", "")))
        self.lock = threading.Lock()
        self._stop = False
        self._thread = None
        self._pos_s = 0.0
        self._dur_s = 0.0
        self._playing = False
        self._ready = False
        self._error = ""

    # ---------- 公共接口 ----------
    def start(self):
        self._thread = threading.Thread(target=self._run, daemon=True,
                                        name="audio-progress")
        self._thread.start()

    def stop(self):
        self._stop = True

    def read(self):
        """返回 {pos_ms, dur_ms, playing}；参考音频尚未就绪时返回 None。"""
        with self.lock:
            if not self._ready:
                return None
            return {
                "pos_ms": int(max(0.0, self._pos_s) * 1000),
                "dur_ms": int(max(0.0, self._dur_s) * 1000),
                "playing": self._playing,
            }

    def error(self):
        """不可用原因（如缺少音频依赖 / 未找到回环设备）；正常运行时为空字符串。"""
        with self.lock:
            return self._error

    def _set_error(self, msg):
        with self.lock:
            self._error = msg

    # ---------- 后台循环 ----------
    def _run(self):
        try:
            np, pa, sf = _deps()
        except Exception as e:  # 缺少 numpy / soundfile / pyaudiowpatch
            self._set_error(f"缺少音频依赖: {e}")
            logger.warning(self._error)
            return
        while not self._stop:
            try:
                self._session(np, pa, sf)
            except Exception:
                logger.exception("audio progress session failed")
                time.sleep(1.0)

    def _session(self, np, pa, sf):
        """打开回环设备并持续匹配；设备或缓存异常时退出，由 _run 重试。"""
        with pa.PyAudio() as audio:
            dev = self._pick_loopback(audio, pa, np)
            if dev is None:
                # 只有系统根本没有回环设备才算故障；设备存在只是当前静音不算
                msg = "" if self._has_loopback(audio) else "未找到可用的音频回环设备"
                self._set_error(msg)
                logger.warning("未找到可用的回环设备，2s 后重试")
                time.sleep(2.0)
                return
            self._set_error("")
            rate = int(dev["defaultSampleRate"])
            channels = dev["maxInputChannels"]
            with audio.open(format=pa.paFloat32, channels=channels, rate=rate,
                            input=True, input_device_index=dev["index"]) as stream:
                logger.info("回环设备 %s rate=%s ch=%s", dev["name"], rate, channels)
                while not self._stop:
                    self._round(np, sf, stream, rate, channels)

    def _round(self, np, sf, stream, rate, channels):
        if not self._ensure_reference(np, sf):
            time.sleep(WAIT_S)
            return
        wave = self._capture(np, stream, rate, channels)
        if wave is None:
            return
        rms = float(np.sqrt(np.mean(wave ** 2)))
        if rms < SILENT_RMS:
            with self.lock:
                self._playing = False
            return
        np_ok = self._match(np, wave, rate)
        with self.lock:
            self._playing = np_ok

    def _ensure_reference(self, np, sf):
        """缓存换了歌曲就重新载入参考音频；返回是否已有可用参考。"""
        stamp = self._source.stamp()
        if stamp is None:
            return False
        with self.lock:
            if self._ready and getattr(self, "_stamp", None) == stamp:
                return True
        try:
            loaded = self._source.load(sf)
        except Exception:
            logger.debug("参考音频载入失败", exc_info=True)
            loaded = None
        if not loaded:
            return False
        wave, rate = loaded
        features = _features(np, wave, rate)
        if features is None or features.shape[0] < 8:
            return False
        duration = len(wave) / float(rate)
        with self.lock:
            self._ref = features
            self._stamp = stamp
            self._dur_s = duration
            self._pos_s = 0.0
            self._playing = False
            self._ready = True
        logger.info("载入参考音频 %s（%.1fs）", stamp, duration)
        return True

    def _match(self, np, wave, rate):
        """在参考音频里定位当前片段，命中则更新位置，返回是否可信。"""
        q = _features(np, wave, rate)
        with self.lock:
            ref = self._ref
            pos = self._pos_s
        if q is None or ref is None or ref.shape[0] <= q.shape[0]:
            return self._playing
        z = _correlate(np, ref, q)
        k = int(z.argmax())
        if float(z[k]) < MIN_SCORE:
            return self._playing
        # 窗口末尾即当前播放到的位置
        pos = (k + q.shape[0]) * HOP / TARGET_RATE
        with self.lock:
            self._pos_s = pos
        return True

    def _capture(self, np, stream, rate, channels):
        """采集 WINDOW_S 秒回环音频，返回 shape=(n, channels) 的 float32 数组。"""
        need = int(WINDOW_S * rate) * channels * 4
        data = bytearray()
        deadline = time.monotonic() + WINDOW_S + 1.5
        while len(data) < need and time.monotonic() < deadline and not self._stop:
            n = min((need - len(data)) // (channels * 4), stream.get_read_available())
            if n > 0:
                data.extend(stream.read(n, exception_on_overflow=False))
            else:
                time.sleep(0.01)
        if len(data) < need:
            return None
        return np.frombuffer(data, np.float32).reshape(-1, channels)

    @staticmethod
    def _has_loopback(audio):
        """系统是否存在任何可枚举的回环设备。"""
        try:
            return next(audio.get_loopback_device_info_generator(), None) is not None
        except Exception:
            return False

    @staticmethod
    def _pick_loopback(audio, pa, np):
        """枚举所有回环设备，挑当前真正有信号的（默认扬声器可能没接输出）。"""
        best, best_rms = None, 0.0
        for dev in audio.get_loopback_device_info_generator():
            rate, channels = int(dev["defaultSampleRate"]), dev["maxInputChannels"]
            try:
                with audio.open(format=pa.paFloat32, channels=channels, rate=rate,
                                input=True, input_device_index=dev["index"]) as s:
                    data = bytearray()
                    end = time.monotonic() + 0.4
                    while len(data) < rate * channels * 4 // 2 and time.monotonic() < end:
                        n = s.get_read_available()
                        if n > 0:
                            data.extend(s.read(n, exception_on_overflow=False))
                        else:
                            time.sleep(0.02)
                if len(data) < channels * 4:
                    continue
                rms = float(np.sqrt(np.mean(np.frombuffer(data, "float32") ** 2)))
            except Exception:
                continue
            if rms > best_rms:
                best, best_rms = dev, rms
        return best
