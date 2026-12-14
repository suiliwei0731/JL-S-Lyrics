# -*- coding: utf-8 -*-
"""歌词获取编排：本地 → 本播放器在线 → lrclib，结果落磁盘缓存。"""
import json
import logging
import os
import re
import time

from app_paths import CACHE_DIR
from lyrics.local_sources import (
    LOCAL_LYRIC_WAIT_S, _kugou_lyric_dirs, _local_krc_lines, _local_qrc_lines, _qq_lyric_dirs,
)
from lyrics.online_sources import (
    _kugou_fetch, _pick_best, _qq_online_fetch, _resolve_artist, _search_api,
)
from lyrics.parsing import parse_lrc

logger = logging.getLogger("lyric")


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

    def get(self, title, artist, duration_s=None, force_refresh=False, prefer=None):
        """返回 lines 列表；无歌词返回 []。

        prefer 为播放器 id（kugou / qq），决定先扫哪种本地歌词缓存。
        首次查询会为本地歌词轮询等待 LOCAL_LYRIC_WAIT_S，尽量拿到逐字歌词。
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

        if cached is not None and (cached_source.endswith("-local")
                                   or prefer not in ("kugou", "qq")):
            self._cache[key] = cached
            return cached

        wait_s = 0.0 if key in self._waited else LOCAL_LYRIC_WAIT_S
        self._waited.add(key)

        if cached is not None:
            # 缓存来自在线（整行 LRC）：播放器可能刚把本地歌词下载完，先给本地一次机会
            lines, source = self._local_only(title, artist, duration_s, prefer, wait_s)
            if not lines:
                self._cache[key] = cached
                return cached
        else:
            # 1) 先用媒体信息里的歌手查：本地歌词（带等待）→ 本播放器在线 → lrclib
            lines, source = self._attempt(title, artist, duration_s, prefer, wait_s)

        # 2) 歌手为空/查不到时，按歌名+时长反查歌手后重试一次
        if not lines:
            resolved = self._artist_by_title.get(title) or _resolve_artist(title, duration_s)
            if resolved:
                self._artist_by_title[title] = resolved
                if resolved != (artist or ""):
                    logger.info("歌手缺失，按歌名反查到 %r，重试 %s", resolved, title)
                    lines, source = self._attempt(title, resolved, duration_s, prefer, 0.0)

        if lines:
            try:
                with open(cp, "w", encoding="utf-8") as f:
                    json.dump({"v": 3, "lines": lines, "source": source,
                               "fetched_at": int(time.time())}, f, ensure_ascii=False)
            except Exception:
                pass
            self._cache[key] = lines
            return lines

        self._cache[key] = None
        return []

    def _local_only(self, title, artist, duration_s, prefer=None, wait_s=0.0):
        """只查当前播放器的本地歌词；首次未命中时在 wait_s 秒内轮询等下载完成。"""
        if prefer == "qq":
            fetch, source = (lambda: _local_qrc_lines(title, artist, duration_s)), "qq-local"
            has_dir = bool(_qq_lyric_dirs())
        else:
            fetch, source = (lambda: _local_krc_lines(title, artist)), "kugou-local"
            has_dir = bool(_kugou_lyric_dirs())
        deadline = time.time() + (max(wait_s, 0.0) if has_dir else 0.0)
        waited = False
        while True:
            got = fetch()
            if got and any(ln.get("text") for ln in got):
                return got, source
            if time.time() >= deadline:
                break
            waited = True
            time.sleep(0.5)
        if waited:
            logger.info("本地歌词 %.0fs 内未就绪：%s", max(wait_s, 0.0), title)
        return None, ""

    def _attempt(self, title, artist, duration_s, prefer=None, local_wait=0.0):
        """一次查询：只走当前播放器自己的线路，最后统一用 lrclib 兜底。

        酷狗：本地 KRC → 酷狗在线 KRC
        QQ  ：本地 QRC → QQ 在线歌词
        """
        got, source = self._local_only(title, artist, duration_s, prefer, local_wait)
        if got:
            return got, source

        if prefer == "qq":
            try:
                got = _qq_online_fetch(artist, title, duration_s)
                if got and any(ln.get("text") for ln in got):
                    return got, "qq-online"
            except Exception:
                logger.exception("QQ 在线歌词失败 %s - %s", artist, title)
        else:
            try:
                got = _kugou_fetch(artist, title, duration_s)
                if got and any(ln.get("text") for ln in got):
                    return got, "kugou"
            except Exception:
                logger.exception("酷狗歌词失败 %s - %s", artist, title)
        try:
            results = _search_api(artist, title)
            best = _pick_best(results, duration_s)
            if best:
                return parse_lrc(best["syncedLyrics"]), "lrclib"
        except Exception:
            logger.exception("lrclib 搜索失败 %s - %s", artist, title)
        return None, ""

    def resolved_artist(self, title):
        """返回按歌名反查到的歌手（供界面展示）。"""
        return self._artist_by_title.get(title, "")
