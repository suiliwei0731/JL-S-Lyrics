# -*- coding: utf-8 -*-
"""
歌词获取：优先酷狗歌词服务（KRC，含逐字时间戳），失败退回 lrclib 公开 API。
本地磁盘缓存，避免重复请求。
"""
import base64
import json
import os
import re
import time
import urllib.parse
import urllib.request
import zlib

from app_paths import CACHE_DIR

LRC_TIME_RE = re.compile(r'\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]')
KRC_LINE_RE = re.compile(r'^\[(\d+),(\d+)\](.*)$')
KRC_WORD_RE = re.compile(r'<(\d+),(\d+),-?\d+>([^<]*)')

# 酷狗客户端 KRC 的固定异或表（公开逆向格式）
KRC_KEY = bytes([0x40, 0x47, 0x61, 0x77, 0x5e, 0x32, 0x74, 0x47,
                 0x51, 0x36, 0x31, 0x2d, 0xce, 0xd2, 0x6e, 0x69])
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/120.0 Safari/537.36")


def parse_krc(text):
    """解析 KRC 文本为 [{start_ms, end_ms, text, words}, ...]。"""
    offset = 0
    m = re.search(r'\[offset:(-?\d+)\]', text)
    if m:
        offset = int(m.group(1))
    lines = []
    for raw in text.splitlines():
        m = KRC_LINE_RE.match(raw.strip())
        if not m:
            continue
        start = int(m.group(1)) + offset
        dur = int(m.group(2))
        words = []
        for wm in KRC_WORD_RE.finditer(m.group(3)):
            off, wdur, wtxt = int(wm.group(1)), int(wm.group(2)), wm.group(3)
            if wtxt:
                words.append({"start_ms": start + off,
                              "end_ms": start + off + wdur,
                              "text": wtxt})
        content = "".join(w["text"] for w in words).strip()
        lines.append({"start_ms": start, "end_ms": start + dur,
                      "text": content, "words": words})
    lines.sort(key=lambda x: x["start_ms"])
    for i, ln in enumerate(lines):
        if ln["end_ms"] <= ln["start_ms"]:
            ln["end_ms"] = lines[i + 1]["start_ms"] if i + 1 < len(lines) else ln["start_ms"] + 5000
    return lines


def _http_json(url, timeout=12):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8", errors="ignore"))


def _kugou_fetch(artist, title, duration_s):
    """调用酷狗歌词服务，返回逐字 lines；失败返回 None。"""
    keyword = f"{artist} - {title}" if artist else title
    q = urllib.parse.urlencode({
        "ver": "1", "man": "yes", "client": "mobi", "keyword": keyword,
        "duration": int(duration_s * 1000) if duration_s else 0,
    })
    data = _http_json("https://krcs.kugou.com/search?" + q)
    cands = data.get("candidates") or []
    if not cands:
        return None

    def score(c):
        s = 0.0
        if (c.get("song") or "").strip() == title.strip():
            s += 100
        if artist and artist.strip() in (c.get("singer") or ""):
            s += 50
        d = c.get("duration") or 0
        if duration_s and d:
            s -= min(abs(d - duration_s * 1000) / 1000.0, 100)
        s += (c.get("score") or 0) * 0.1
        return s

    c = max(cands, key=score)
    dl = _http_json("https://lyrics.kugou.com/download?" + urllib.parse.urlencode({
        "ver": "1", "client": "pc", "id": c["id"],
        "accesskey": c["accesskey"], "fmt": "krc", "charset": "utf8",
    }))
    content = dl.get("content")
    if not content:
        return None
    raw = base64.b64decode(content)
    if raw[:4] == b"krc1":
        body = bytearray(raw[4:])
        for i in range(len(body)):
            body[i] ^= KRC_KEY[i % 16]
        raw = zlib.decompress(bytes(body))
    text = raw.decode("utf-8", errors="ignore")
    return parse_krc(text) or parse_lrc(text)


def _sanitize(name):
    return re.sub(r'[\\/:*?"<>|]+', "_", (name or "").strip())


def _cache_path(artist, title):
    os.makedirs(CACHE_DIR, exist_ok=True)
    return os.path.join(CACHE_DIR, f"{_sanitize(artist)}__{_sanitize(title)}.json")


def parse_lrc(lrc_text):
    """解析 LRC 文本为 [{start_ms, end_ms, text}, ...]"""
    entries = []
    for raw in lrc_text.splitlines():
        times = []
        rest = raw
        while True:
            m = LRC_TIME_RE.match(rest)
            if not m:
                break
            mm, ss, xx = m.group(1), m.group(2), m.group(3) or "0"
            ms = int(mm) * 60000 + int(ss) * 1000 + int(xx.ljust(3, "0")[:3])
            times.append(ms)
            rest = rest[m.end():]
        text = rest.strip()
        for t in times:
            entries.append((t, text))
    entries.sort(key=lambda x: x[0])
    lines = []
    for i, (t, text) in enumerate(entries):
        end = entries[i + 1][0] if i + 1 < len(entries) else t + 5000
        lines.append({"start_ms": t, "end_ms": end, "text": text})
    return lines


def _search_api(artist, title):
    url = "https://lrclib.net/api/search?" + urllib.parse.urlencode({
        "artist_name": artist, "track_name": title
    })
    req = urllib.request.Request(url, headers={"User-Agent": "gc-lyrics/1.0"})
    with urllib.request.urlopen(req, timeout=15) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _song_search(keyword):
    """酷狗歌曲搜索（用于歌手缺失时反查歌手）。"""
    url = "https://songsearch.kugou.com/song_search_v2?" + urllib.parse.urlencode({
        "keyword": keyword, "page": 1, "pagesize": 10,
        "platform": "WebFilter", "userid": -1, "clientver": 2000,
        "iscorrection": 1, "privilege_filter": 0, "filter": 10,
    })
    data = _http_json(url)
    body = data.get("data") or {}
    return body.get("lists") or body.get("info") or []


def _clean_name(s):
    return re.sub(r"\s+", "", s or "").lower()


def _resolve_artist(title, duration_s=None):
    """按“歌名 + 时长”反查歌手。

    酷狗歌词搜索必须带歌手（只搜歌名会返回 0 条），而部分播放器
    的媒体信息里 artist 为空，导致明明有歌词却搜不到。
    """
    try:
        items = _song_search(title)
    except Exception:
        return ""
    best, best_gap = "", None
    for it in items:
        name = it.get("SongName") or ""
        singer = (it.get("SingerName") or "").strip()
        dur = it.get("Duration") or 0
        if not singer or _clean_name(name) != _clean_name(title):
            continue
        gap = abs(dur - duration_s) if (duration_s and dur) else 0
        if duration_s and dur and gap > 8:
            continue
        if best_gap is None or gap < best_gap:
            best, best_gap = singer, gap
    return best


def _pick_best(results, duration_s):
    """优先选有同步歌词、时长最接近的；同时长下优先简体字多的。"""
    candidates = [r for r in results if r.get("syncedLyrics")]
    if not candidates:
        return None

    def simp_ratio(text):
        # 粗略：常用简体字 vs 繁体字比例（简单启发式）
        trad = set("萬與國個們來時個為會對學後還開能裡")
        s = t = 0
        for ch in text:
            if '\u4e00' <= ch <= '\u9fff':
                s += 1
                if ch in trad:
                    t += 1
        return (s - t) / s if s else 0

    def score(r):
        d = r.get("duration") or 0
        dur_score = -abs(d - duration_s) if duration_s and d else -999
        simp = simp_ratio(r.get("syncedLyrics", "") + r.get("plainLyrics", ""))
        return (dur_score, simp)

    candidates.sort(key=score, reverse=True)
    return candidates[0]


class LyricProvider:
    def __init__(self):
        self._cache = {}  # (artist, title) -> lines or None(标记查过无结果)
        self._artist_by_title = {}  # title -> 反查到的歌手

    def get(self, title, artist, duration_s=None, force_refresh=False):
        """返回 lines 列表；无歌词返回 []。"""
        if not title:
            return []
        key = (artist or "", title)
        if not force_refresh and key in self._cache:
            return self._cache[key] or []

        # 磁盘缓存（v2 起才代表新格式；旧 lrclib 缓存忽略并重新取酷狗歌词）
        cp = _cache_path(artist, title)
        if not force_refresh and os.path.exists(cp):
            try:
                with open(cp, "r", encoding="utf-8") as f:
                    data = json.load(f)
                if data.get("v") == 2:
                    lines = data.get("lines", [])
                    self._cache[key] = lines
                    return lines
            except Exception:
                pass

        # 1) 先用媒体信息里的歌手查：酷狗 KRC 优先，lrclib 兜底
        lines, source = self._attempt(title, artist, duration_s)

        # 2) 歌手为空/查不到时，按歌名+时长反查歌手后重试一次
        if not lines:
            resolved = self._artist_by_title.get(title) or _resolve_artist(title, duration_s)
            if resolved:
                self._artist_by_title[title] = resolved
                if resolved != (artist or ""):
                    print(f"[lyric] 歌手缺失，按歌名反查到 {resolved!r}，重试 {title}", flush=True)
                    lines, source = self._attempt(title, resolved, duration_s)

        if lines:
            try:
                with open(cp, "w", encoding="utf-8") as f:
                    json.dump({"v": 2, "lines": lines, "source": source,
                               "fetched_at": int(time.time())}, f, ensure_ascii=False)
            except Exception:
                pass
            self._cache[key] = lines
            return lines

        self._cache[key] = None
        return []

    def _attempt(self, title, artist, duration_s):
        """一次完整查询：酷狗 KRC → lrclib，返回 (lines, source)。"""
        try:
            got = _kugou_fetch(artist, title, duration_s)
            if got and any(ln.get("text") for ln in got):
                return got, "kugou"
        except Exception as e:
            print(f"[lyric] 酷狗歌词失败 {artist} - {title}: {e!r}", flush=True)
        try:
            results = _search_api(artist, title)
            best = _pick_best(results, duration_s)
            if best:
                return parse_lrc(best["syncedLyrics"]), "lrclib"
        except Exception as e:
            print(f"[lyric] lrclib 搜索失败 {artist} - {title}: {e!r}", flush=True)
        return None, ""

    def resolved_artist(self, title):
        """返回按歌名反查到的歌手（供界面展示）。"""
        return self._artist_by_title.get(title, "")
