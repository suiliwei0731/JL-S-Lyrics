# -*- coding: utf-8 -*-
"""歌词获取编排：本地 → 本播放器在线 → lrclib，结果落磁盘缓存。"""
import json
import logging
import os
import re
import time

from app_paths import CACHE_DIR
from core import ipc
from lyrics import custom_dir, soda_cache, wesing_cache
from lyrics.local_sources import (
    _kugou_lyric_dirs, _kuwo_available, _local_krc_lines, _local_kuwo_lines,
    _local_qrc_lines, _qq_lyric_dirs,
)
from lyrics.online_sources import (
    _kugou_fetch, _netease_online_fetch, _pick_best, _qq_online_fetch,
    _resolve_artist, _search_api,
)
from lyrics.parsing import parse_lrc
from players import get_player

logger = logging.getLogger("lyric")

# 内存缓存上限：worker 长期运行时不无界增长（超出后丢弃最早的条目）
_MAX_CACHE = 128

# 本地歌词缓存：id -> (取词函数, source 标签, 目录探测函数)
_LOCAL_SOURCES = {
    "kuwo": (_local_kuwo_lines, "kuwo-local", _kuwo_available),
    "kugou": (lambda title, artist, dur: _local_krc_lines(title, artist), "kugou-local", _kugou_lyric_dirs),
    "qq": (lambda title, artist, dur: _local_qrc_lines(title, artist, dur), "qq-local", _qq_lyric_dirs),
    "soda": (lambda title, artist, dur: soda_cache.lines_for(title, artist, dur), "soda-local", soda_cache.available),
    "wesing": (lambda title, artist, dur: wesing_cache.lines_for(title, artist, dur),
               "wesing-local", wesing_cache.available),
}
# 在线歌词接口：id -> (取词函数, source 标签)
_ONLINE_SOURCES = {
    "kugou": (lambda title, artist, dur: _kugou_fetch(artist, title, dur), "kugou"),
    "qq": (lambda title, artist, dur: _qq_online_fetch(artist, title, dur), "qq-online"),
    "netease": (lambda title, artist, dur: _netease_online_fetch(artist, title, dur), "netease"),
}


def _sanitize(name):
    return re.sub(r'[\\/:*?"<>|]+', "_", (name or "").strip())


def _cache_path(artist, title):
    os.makedirs(CACHE_DIR, exist_ok=True)
    return os.path.join(CACHE_DIR, f"{_sanitize(artist)}__{_sanitize(title)}.json")


class LyricProvider:
    def __init__(self):
        self._cache = {}  # (artist, title) -> lines or None(标记查过无结果)
        self._artist_by_title = {}  # title -> 反查到的歌手
        self._waited = set()  # 已为本地歌词等待过的 key，避免每次重试都空等

    def _remember(self, key, value):
        self._cache[key] = value
        while len(self._cache) > _MAX_CACHE:
            self._cache.pop(next(iter(self._cache)))

    def _remember_artist(self, title, artist):
        self._artist_by_title[title] = artist
        while len(self._artist_by_title) > _MAX_CACHE:
            self._artist_by_title.pop(next(iter(self._artist_by_title)))

    def get(self, title, artist, duration_s=None, force_refresh=False, prefer=None):
        """返回 lines 列表；无歌词返回 []。

        prefer 为播放器 id，歌词线路（本地优先还是在线优先、用哪几家的缓存与接口）
        由 players.py 注册表的 lyric_* 字段决定。
        本地优先的播放器首次查询会按 lyric_local_wait_s 轮询等待，尽量拿到逐字歌词。
        """
        if not title:
            return []
        key = (artist or "", title, prefer or "")
        if not force_refresh and key in self._cache:
            return self._cache[key] or []

        # 磁盘缓存（v3 起有效；旧版本缓存格式/时间基准不同，忽略后重取）
        cp = _cache_path(artist, title)
        cached, cached_source = None, ""
        if not force_refresh and os.path.exists(cp):
            try:
                with open(cp, "r", encoding="utf-8") as f:
                    data = json.load(f)
                if data.get("v") == 3:
                    cached = data.get("lines") or []
                    cached_source = data.get("source") or ""
            except Exception:
                pass

        plan = get_player(prefer)

        # 0) 自定义歌词目录优先级最高：用户手动放入的歌词永远先看，
        #    命中即用，避免被旧的在线/本地缓存挡住。
        custom = custom_dir.lines_for(title, artist, duration_s)
        if custom and any(ln.get("text") for ln in custom):
            self._remember(key, custom)
            return custom

        # 本地缓存已是「本地优先」播放器能拿到的最强结果，直接复用；
        # 「在线优先」的播放器（如历史上配置过的）也直接复用任意缓存，避免每次重跑在线接口。
        if cached is not None and (cached_source.endswith("-local")
                                   or not plan["lyric_local_first"]):
            self._remember(key, cached)
            return cached

        wait_s = 0.0 if key in self._waited else plan["lyric_local_wait_s"]
        if len(self._waited) >= _MAX_CACHE * 4:
            self._waited.clear()
        self._waited.add(key)

        had_artist = bool(artist)
        if cached is not None:
            # 缓存来自在线（整行 LRC）：播放器可能刚把本地歌词下载完，先给本地一次机会
            lines, source = self._local_chain(plan, title, artist, duration_s, wait_s)
            if not lines:
                self._remember(key, cached)
                return cached
        else:
            # 1) 先用媒体信息里的歌手查：按注册表线路走本地 / 在线 → lrclib
            lines, source = self._attempt(title, artist, duration_s, prefer, wait_s)

        # 2) 歌手存在但查不到时，再按歌名+时长反查歌手兜底一次
        if not lines and had_artist:
            resolved = self._artist_by_title.get(title) or _resolve_artist(title, duration_s)
            if resolved and resolved != artist:
                self._remember_artist(title, resolved)
                logger.info("按歌名反查到 %r，重试 %s", resolved, title)
                lines, source = self._attempt(title, resolved, duration_s, prefer, 0.0)

        if lines:
            # 磁盘缓存必须原子写：避免崩溃/并发读到半截 JSON
            ipc.atomic_write_json(cp, {"v": 3, "lines": lines, "source": source,
                                       "fetched_at": int(time.time())})
            self._remember(key, lines)
            return lines

        self._remember(key, None)
        return []

    def _local_lines(self, lid, title, artist, duration_s, wait_s=0.0):
        """借某个客户端的本地歌词缓存；首次未命中时在其歌词目录存在的前提下轮询等 wait_s 秒。"""
        fetch, source, has_dirs = _LOCAL_SOURCES[lid]
        deadline = time.time() + (max(wait_s, 0.0) if has_dirs() else 0.0)
        waited = False
        while True:
            got = fetch(title, artist, duration_s)
            if got and any(ln.get("text") for ln in got):
                return got, source
            if time.time() >= deadline:
                break
            waited = True
            time.sleep(0.5)
        if waited:
            logger.info("本地歌词 %.0fs 内未就绪：%s", max(wait_s, 0.0), title)
        return None, ""

    def _local_chain(self, plan, title, artist, duration_s, wait_s=0.0):
        """按注册表顺序借本地缓存；wait_s 只作用于第一项（本播放器自己的缓存）。"""
        for i, lid in enumerate(plan["lyric_local"]):
            got, source = self._local_lines(lid, title, artist, duration_s, wait_s if i == 0 else 0.0)
            if got:
                return got, source
        return None, ""

    def _attempt(self, title, artist, duration_s, prefer=None, local_wait=0.0):
        """一次查询：本播放器自身的缓存 / 在线接口，最后统一用 lrclib 兜底。

        自定义歌词目录已在 get() 里前置处理，这里不再重复。
        酷狗：本地 KRC → 酷狗在线
        QQ  ：本地 QRC → QQ 在线
        汽水：汽水缓存（entries.db）→ 无在线接口 → lrclib
        全民K歌：本地 QRC → 酷狗 / QQ / 网易云在线（原唱时间轴，可能和伴奏对不齐）→ lrclib
        """
        plan = get_player(prefer)

        if plan["lyric_local_first"]:
            got, source = self._local_chain(plan, title, artist, duration_s, local_wait)
            if got:
                return got, source

        # 搜在线前，歌手为空则先按「歌名+时长」反查：空歌手直接搜 QQ 在线会命中
        # 同名不同歌手的第一条（如《祝福祖国》搜成黑鸭子组合而非汤灿），且命中后
        # 就不会再走到反查兜底。本地歌词优先的播放器不会为本地命中付这次网络开销。
        if not artist:
            resolved = self._artist_by_title.get(title) or _resolve_artist(title, duration_s)
            if resolved:
                self._remember_artist(title, resolved)
                logger.info("歌手缺失，按歌名反查到 %r：%s", resolved, title)
                artist = resolved

        for oid in plan["lyric_online"]:
            fetch, source = _ONLINE_SOURCES[oid]
            try:
                got = fetch(title, artist, duration_s)
                if got and any(ln.get("text") for ln in got):
                    return got, source
            except Exception:
                logger.exception("%s 在线歌词失败 %s - %s", oid, artist, title)

        if not plan["lyric_local_first"]:
            got, source = self._local_chain(plan, title, artist, duration_s, 0.0)
            if got:
                return got, source

        try:
            results = _search_api(artist, title)
            best = _pick_best(results, duration_s)
            if best:
                return parse_lrc(best["syncedLyrics"]), "lrclib"
        except Exception:
            logger.exception("lrclib 搜索失败 %s - %s", artist, title)
        return None, ""
