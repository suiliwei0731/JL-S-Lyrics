# -*- coding: utf-8 -*-
"""在线歌词请求：酷狗 KRC、lrclib LRC、QQ 音乐 QRC/LRC、网易云 LRC。"""
import base64
import json
import re
import urllib.parse
import urllib.request

import netease
from lyrics.parsing import _decode_krc, _norm_key, parse_lrc
from qrc_decoder import decrypt_qrc, parse_qrc

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/120.0 Safari/537.36")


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
    return _decode_krc(base64.b64decode(content))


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


QQ_UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
         "(KHTML, like Gecko) Chrome/120.0 Safari/537.36")
QQ_REFERER = "https://y.qq.com/portal/player.html"


def _qq_http_text(url):
    req = urllib.request.Request(url, headers={"User-Agent": QQ_UA, "Referer": QQ_REFERER})
    with urllib.request.urlopen(req, timeout=15) as resp:
        return resp.read().decode("utf-8", errors="ignore")


def _qq_search(title, artist, duration_s=None):
    """QQ 音乐在线搜歌，返回最匹配的 (songmid, 时长s)；失败返回 None。"""
    url = "https://c.y.qq.com/soso/fcgi-bin/client_search_cp?" + urllib.parse.urlencode({
        "w": title, "format": "json", "n": 10, "p": 1,
    })
    data = json.loads(_qq_http_text(url))
    songs = (((data.get("data") or {}).get("song") or {}).get("list") or [])
    best, best_score = None, 0.0
    for s in songs:
        name = (s.get("title") or s.get("songname") or "").strip()
        mid = s.get("songmid")
        if not mid:
            continue
        if _norm_key(name) == _norm_key(title):
            score = 100.0
        elif _norm_key(title) in _norm_key(name):
            score = 40.0
        else:
            continue
        singers = "/".join(x.get("name", "") for x in (s.get("singer") or []))
        if artist and _norm_key(artist) and _norm_key(artist) in _norm_key(singers):
            score += 50
        dur = s.get("interval") or 0
        if duration_s and dur:
            score -= min(abs(dur - duration_s), 60)
        if score > best_score:
            best, best_score = (mid, dur), score
    return best


def _qq_online_fetch(artist, title, duration_s):
    """QQ 音乐在线歌词；优先自带逐字的 QRC，取不到时回退该接口返回的 LRC。"""
    found = _qq_search(title, artist, duration_s)
    if not found:
        return None
    mid = found[0]
    url = "https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?" + urllib.parse.urlencode({
        "songmid": mid, "format": "json", "nobase64": 1,
        "g_tk": 5381, "loginUin": 0, "hostUin": 0,
        "inCharset": "utf8", "outCharset": "utf-8",
        "notice": 0, "platform": "yqq.json", "needNewCode": 0,
    })
    data = json.loads(_qq_http_text(url))
    lyric = data.get("lyric") or ""
    if not lyric:
        return None
    if lyric.lstrip().startswith("<"):
        return parse_qrc(lyric) or None
    if lyric.lstrip().startswith("["):
        return parse_lrc(lyric) or None
    try:
        raw = base64.b64decode(lyric)
    except Exception:
        return parse_lrc(lyric) or None
    try:
        return parse_qrc(decrypt_qrc(raw)) or None
    except Exception:
        return parse_lrc(raw.decode("utf-8", errors="ignore")) or None


NETEASE_LYRIC_API = "https://music.163.com/api/song/lyric"


def _netease_online_fetch(artist, title, duration_s):
    """网易云在线歌词：先按歌名/歌手在本机歌曲库反查 songid，再取该 id 的 LRC。

    客户端不缓存明文歌词，但 ``Library\\webdb.dat`` 里有正在播放（及历史）歌曲的
    id，所以这里不用网易云的搜索接口（其 WEAPI 需要加密参数）。取不到返回 None。
    """
    song_id = netease.find_song_id(title, artist)
    if not song_id:
        return None
    url = NETEASE_LYRIC_API + "?" + urllib.parse.urlencode(
        {"id": song_id, "lv": 1, "kv": 1, "tv": -1})
    req = urllib.request.Request(url, headers={
        "User-Agent": UA, "Referer": "https://music.163.com/",
    })
    with urllib.request.urlopen(req, timeout=15) as resp:
        data = json.loads(resp.read().decode("utf-8", errors="ignore"))
    lrc = (data.get("lrc") or {}).get("lyric") or ""
    return parse_lrc(lrc) if lrc else None
