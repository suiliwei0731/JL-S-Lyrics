# -*- coding: utf-8 -*-
"""网易云参考音频：.uc 缓存 → 解密 → 系统解码器 → 波形。

音频缓存 ``<songid>-320-<md5>.uc`` 整文件逐字节 XOR 0xA3 后是标准 M4A/AAC
（头部固定为 ``ftyp M4A``）。这里解出 M4A 后交给 Windows 自带的 Media Foundation
转成 WAV，再读成波形，供 player/audio_progress.py 做频谱匹配。

只用系统组件（winsdk + 系统解码器），不引入额外解码库，也不读写客户端内存。
"""
import atexit
import ctypes
import logging
import os
import shutil
import tempfile
import threading

import netease

logger = logging.getLogger("player.audio")

# XOR 0xA3 是逐字节映射，用 bytes.translate 的 256 字节查表由 C 层完成，5MB 缓存毫秒级
_XOR_TABLE = bytes(b ^ 0xA3 for b in range(256))

_lock = threading.Lock()
_cache = {"sid": None, "stamp": None, "wav": None, "dir": None}
_com_local = threading.local()


@atexit.register
def _cleanup():
    """进程退出时删掉最后一个解码临时目录，避免每次启动都残留一份 WAV。"""
    with _lock:
        tmpdir = _cache.get("dir")
    if tmpdir:
        shutil.rmtree(tmpdir, ignore_errors=True)


def reference_wave(sf, title, artist):
    """当前歌曲的参考波形 (wave, rate)；歌曲未知或缓存未就绪返回 None。"""
    song_id = netease.find_song_id(title, artist)
    uc = netease.cache_uc_path(song_id)
    if not uc:
        return None
    wav = _decoded_wav(song_id, uc)
    if not wav:
        return None
    try:
        return sf.read(wav, always_2d=True, dtype="float32")
    except Exception:
        logger.debug("读取解码缓存失败 %s", wav, exc_info=True)
        return None


def _decoded_wav(song_id, uc_path):
    """把 .uc 解码成 WAV；同一首歌只解一次，结果路径缓存复用。"""
    try:
        stat = os.stat(uc_path)
    except OSError:
        return None
    stamp = (stat.st_size, int(stat.st_mtime))
    with _lock:
        if _cache["sid"] == song_id and _cache["stamp"] == stamp and _cache["wav"]:
            return _cache["wav"]
    wav, tmpdir = _transcode(uc_path)
    if not wav:
        return None
    with _lock:
        old = _cache["dir"]
        _cache.update({"sid": song_id, "stamp": stamp, "wav": wav, "dir": tmpdir})
    if old and old != tmpdir:
        shutil.rmtree(old, ignore_errors=True)
    return wav


def _transcode(uc_path):
    """XOR 解密 → M4A → Media Foundation 转 WAV，返回 (WAV 路径, 临时目录)；失败返回 (None, None)。"""
    _ensure_com()
    try:
        from winsdk.windows.media.mediaproperties import (
            AudioEncodingQuality, MediaEncodingProfile,
        )
        from winsdk.windows.media.transcoding import MediaTranscoder
        from winsdk.windows.storage import StorageFile, StorageFolder
    except Exception:
        logger.debug("winsdk 不可用，无法解码网易云缓存", exc_info=True)
        return None, None
    tmpdir = tempfile.mkdtemp(prefix="jls-ncm-")
    try:
        with open(uc_path, "rb") as f:
            data = f.read()
        m4a = os.path.join(tmpdir, "ref.m4a")
        with open(m4a, "wb") as f:
            f.write(data.translate(_XOR_TABLE))
        src = _await(StorageFile.get_file_from_path_async(m4a))
        folder = _await(StorageFolder.get_folder_from_path_async(tmpdir))
        dst = _await(folder.create_file_async("ref.wav"))
        profile = MediaEncodingProfile.create_wav(AudioEncodingQuality.HIGH)
        prep = _await(MediaTranscoder().prepare_file_transcode_async(src, dst, profile))
        if not prep.can_transcode:
            logger.debug("系统解码器不支持该缓存：%s", uc_path)
            shutil.rmtree(tmpdir, ignore_errors=True)
            return None, None
        _await(prep.transcode_async())
        return dst.path, tmpdir
    except Exception:
        logger.debug("网易云缓存解码失败 %s", uc_path, exc_info=True)
        shutil.rmtree(tmpdir, ignore_errors=True)
        return None, None


def _ensure_com():
    """WinRT 调用要求所在线程已初始化 COM；每个线程补一次（COM 套间是按线程的）。"""
    if getattr(_com_local, "ready", False):
        return
    try:
        ctypes.windll.ole32.CoInitializeEx(None, 2)  # APARTMENTTHREADED
    except Exception:
        pass
    _com_local.ready = True


def _await(op, timeout=20):
    """同步等待 WinRT 异步操作（回调 + Event，避免子线程 asyncio 死锁）。"""
    ev = threading.Event()
    box = {}

    def on_done(operation, status):
        try:
            box["result"] = operation.get_results()
        except Exception as e:
            box["error"] = e
        ev.set()

    op.completed = on_done
    if not ev.wait(timeout):
        raise TimeoutError("winrt op timeout")
    if "error" in box:
        raise box["error"]
    return box["result"]
