# -*- coding: utf-8 -*-
"""
歌词获取：按播放器走各自线路——酷狗为本地 KRC → 酷狗在线 KRC，
QQ 音乐为本地 QRC → QQ 在线歌词；两者最后统一用 lrclib 兜底。
结果落本地磁盘缓存，避免重复请求。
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
from qrc_decoder import decrypt_qrc, parse_qrc

LRC_TIME_RE = re.compile(r'\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]')
KRC_LINE_RE = re.compile(r'^\[(\d+),(\d+)\](.*)$')
KRC_WORD_RE = re.compile(r'<(\d+),(\d+),-?\d+>([^<]*)')

# 酷狗客户端 KRC 的固定异或表（公开逆向格式）
KRC_KEY = bytes([0x40, 0x47, 0x61, 0x77, 0x5e, 0x32, 0x74, 0x47,
                 0x51, 0x36, 0x31, 0x2d, 0xce, 0xd2, 0x6e, 0x69])
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/120.0 Safari/537.36")
# 新歌开始播放时播放器下载歌词需要一点时间：首次查不到本地歌词时轮询等待的秒数
LOCAL_LYRIC_WAIT_S = 8.0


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


def _decode_krc(raw):
    """bytes → lines。兼容 krc1 加密头，明文内容按 KRC/LRC 解析。"""
    if raw[:4] == b"krc1":
        body = bytearray(raw[4:])
        for i in range(len(body)):
            body[i] ^= KRC_KEY[i % 16]
        raw = zlib.decompress(bytes(body))
    text = raw.decode("utf-8", errors="ignore")
    return parse_krc(text) or parse_lrc(text)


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


def _sanitize(name):
    return re.sub(r'[\\/:*?"<>|]+', "_", (name or "").strip())


KRC_NAME_SUFFIX_RE = re.compile(r"-[0-9a-fA-F]{32}-\d+-\d+$")
_local_index = {"stamp": None, "at": 0.0, "items": []}


def _registry_entry_path(item):
    """取注册表项对应的安装路径：InstallLocation → DisplayIcon → UninstallString。"""
    import winreg
    for value_name in ("InstallLocation", "DisplayIcon", "UninstallString"):
        try:
            raw = str(winreg.QueryValueEx(item, value_name)[0]).strip()
        except OSError:
            continue
        if not raw:
            continue
        raw = re.sub(r",\d+$", "", raw).strip()   # DisplayIcon 常带 ",0" 图标索引
        if raw.startswith('"'):
            end = raw.find('"', 1)
            raw = raw[1:end] if end > 0 else raw.strip('"')
        raw = raw.strip()
        if not (os.path.isfile(raw) or os.path.isdir(raw)):
            # 未加引号且带参数时，截到 .exe 为止（路径本身可能含空格）
            m = re.search(r"\.exe\b", raw, re.I)
            if m:
                raw = raw[:m.end()]
        if os.path.isfile(raw):
            raw = os.path.dirname(raw)
        if raw and os.path.isdir(raw):
            return raw
    return ""


def _registry_install_dirs(*hints):
    """从卸载注册表项按 DisplayName 关键字找安装目录，覆盖装在非 C 盘的情况。"""
    try:
        import winreg
    except Exception:
        return []
    found = []
    sub_keys = (r"Software\Microsoft\Windows\CurrentVersion\Uninstall",
                r"Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall")
    for root in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
        for sub in sub_keys:
            try:
                with winreg.OpenKey(root, sub) as key:
                    for i in range(winreg.QueryInfoKey(key)[0]):
                        try:
                            with winreg.OpenKey(key, winreg.EnumKey(key, i)) as item:
                                name = str(winreg.QueryValueEx(item, "DisplayName")[0])
                                if not any(h in name for h in hints):
                                    continue
                                path = _registry_entry_path(item)
                                if path:
                                    found.append(path)
                        except OSError:
                            continue
            except OSError:
                continue
    return found


def _dedupe_dirs(dirs):
    """去重并保持顺序，只保留真实存在的目录。"""
    seen, out = set(), []
    for d in dirs:
        try:
            key = os.path.normcase(os.path.abspath(d))
        except (OSError, ValueError):
            continue
        if key not in seen and os.path.isdir(d):
            seen.add(key)
            out.append(d)
    return out


def _kugou_ini_lyric_dirs(inst_dirs=()):
    """从酷狗配置读歌词目录：APPDATA 的 KuGou.ini + 各安装目录里的 KuGou.ini。"""
    appdata = os.environ.get("APPDATA")
    files = [os.path.join(appdata, "Kugou8", "KuGou.ini")] if appdata else []
    for inst in inst_dirs:
        parent = os.path.dirname(inst.rstrip("\\/"))
        files.append(os.path.join(inst, "KuGou.ini"))
        files.append(os.path.join(parent, "KuGou.ini"))
    dirs = []
    for ini in files:
        try:
            with open(ini, "rb") as f:
                raw = f.read()
        except OSError:
            continue
        # 酷狗配置可能是 UTF-16LE（带 BOM），按 BOM 解码
        if raw[:2] in (b"\xff\xfe", b"\xfe\xff"):
            text = raw.decode("utf-16", "ignore")
        else:
            text = raw.decode("utf-8", "ignore")
        for m in re.finditer(r"LyricPath\s*=\s*([^\r\n]+)", text):
            path = m.group(1).strip().strip('"').strip()
            if path:
                dirs.append(path)
    return dirs


def _fixed_drive_roots():
    """本机存在的盘符根目录（用来兼容装在 D/E 等盘的客户端）。"""
    import string
    return [f"{c}:\\" for c in string.ascii_uppercase if os.path.isdir(f"{c}:\\")]


_kugou_dirs_cache = {"at": 0.0, "dirs": []}


def _kugou_lyric_dirs():
    """酷狗本地歌词目录：配置文件的 LyricPath + 默认目录 + 安装目录 + 全盘符浅扫。

    探测涉及注册表遍历，按 120 秒缓存，避免每次查歌词/轮询都扫一遍。
    """
    c = _kugou_dirs_cache
    if c["at"] and time.time() - c["at"] < 120:
        return c["dirs"]
    inst_dirs = _registry_install_dirs("酷狗", "KuGou")
    cands = list(_kugou_ini_lyric_dirs(inst_dirs))
    cands.append(r"C:\KuGou\Lyric")
    for drive in _fixed_drive_roots():
        cands.append(os.path.join(drive, "KuGou", "Lyric"))
    for base in (os.environ.get("ProgramFiles"), os.environ.get("ProgramFiles(x86)")):
        if base:
            cands.append(os.path.join(base, "KuGou", "KGMusic", "Lyric"))
    for inst in inst_dirs:
        cands.append(os.path.join(inst, "Lyric"))
        cands.append(os.path.join(inst, "KGMusic", "Lyric"))
    appdata = os.environ.get("APPDATA")
    if appdata:
        cands.append(os.path.join(appdata, "Kugou8", "Lyric"))
    cands.append(os.path.join(os.path.expanduser("~"), "KuGou", "Lyric"))
    c["dirs"], c["at"] = _dedupe_dirs(cands), time.time()
    return c["dirs"]


def _norm_key(s):
    return re.sub(r"[\s\-_·・.]+", "", s or "").lower()


def _parse_krc_name(stem):
    """`歌手 - 歌名-hash-id-00000000` → (歌手, 歌名)。"""
    base = KRC_NAME_SUFFIX_RE.sub("", stem)
    if " - " in base:
        artist, title = base.split(" - ", 1)
        return artist.strip(), title.strip()
    return "", base.strip()


def _kugou_index():
    """本地 KRC 索引 [(path, artist, title)]；目录 mtime 变化或超过 60s 时才重建。"""
    try:
        dirs = _kugou_lyric_dirs()
        stamp = tuple((d, os.path.getmtime(d)) for d in dirs)
    except OSError:
        return []
    c = _local_index
    if c["stamp"] == stamp and time.time() - c["at"] < 60:
        return c["items"]
    items = []
    for d, _ in stamp:
        try:
            names = os.listdir(d)
        except OSError:
            continue
        for n in names:
            if n.lower().endswith(".krc"):
                artist, title = _parse_krc_name(n[:-4])
                items.append((os.path.join(d, n), artist, title))
    c["stamp"], c["at"], c["items"] = stamp, time.time(), items
    return items


def _local_krc_lines(title, artist):
    """按歌名+歌手在本地 KRC 里取最匹配的一份；没有可接受的匹配返回 None。"""
    nt, na = _norm_key(title), _norm_key(artist)
    if not nt:
        return None
    best_score, best_path = 0, None
    for path, f_artist, f_title in _kugou_index():
        ft = _norm_key(f_title)
        if ft == nt:
            score = 100
        elif nt in ft or ft in nt:
            score = 40
        else:
            continue
        if na:
            fa = _norm_key(f_artist)
            if fa == na:
                score += 60
            elif na in fa or fa in na:
                score += 30
            else:
                continue
        if score > best_score:
            best_score, best_path = score, path
    # 80 分起：歌名精确，或歌名近似且歌手完全一致
    if not best_path or best_score < 80:
        return None
    try:
        with open(best_path, "rb") as f:
            return _decode_krc(f.read())
    except Exception as e:
        print(f"[lyric] 本地 KRC 解析失败 {best_path}: {e!r}", flush=True)
        return None


QQ_NAME_RE = re.compile(r"^(?P<artist>.+?) - (?P<title>.+?) - (?P<dur>\d+)(?: - .*)?$")
_qq_index_cache = {"stamp": None, "at": 0.0, "items": []}


def _qq_cache_root_from_ini():
    """QQ 音乐把缓存根目录记在 WebkitCachePath.ini（Path=...\\QQMusicCache\\WebkitCache）。"""
    appdata = os.environ.get("APPDATA")
    if not appdata:
        return ""
    ini = os.path.join(appdata, "Tencent", "QQMusic", "WebkitCachePath.ini")
    try:
        with open(ini, "rb") as f:
            text = f.read().decode("utf-8", "ignore")
    except OSError:
        return ""
    m = re.search(r"Path\s*=\s*(.+)", text)
    if not m:
        return ""
    webkit = m.group(1).strip()
    parent = os.path.dirname(webkit.rstrip("\\/"))
    if os.path.basename(parent).lower() == "qqmusiccache":
        return parent
    return ""


def _qq_lyric_dirs():
    """QQ 音乐本地歌词目录：缓存根目录（可被用户改盘）+ 标准缓存目录 + 旧版文档目录。"""
    cands = []
    root = _qq_cache_root_from_ini()
    if root:
        cands.append(os.path.join(root, "QQMusicLyricNew"))
    appdata = os.environ.get("APPDATA")
    local = os.environ.get("LOCALAPPDATA")
    if appdata:
        cands.append(os.path.join(appdata, "Tencent", "QQMusic",
                                  "QQMusicCache", "QQMusicLyricNew"))
    if local:
        cands.append(os.path.join(local, "Tencent", "QQMusic",
                                  "QQMusicCache", "QQMusicLyricNew"))
    home = os.path.expanduser("~")
    cands.append(os.path.join(home, "Documents", "Tencent Files", "QQMusic",
                              "LyricNew", "QQMusicLyricNew"))
    return _dedupe_dirs(cands)


def _parse_qrc_name(stem):
    """`歌手 - 歌名 - 238 - 专辑_qm` → (歌手, 歌名, 时长)；非主歌词返回 None。"""
    if not stem.endswith("_qm"):
        return None  # 跳过 _qmRoma / _qmts 等罗马音、翻译文件
    m = QQ_NAME_RE.match(stem[:-3])
    if not m:
        return None
    return m.group("artist").strip(), m.group("title").strip(), int(m.group("dur"))


def _qq_index():
    """本地 QRC 索引 [(path, artist, title, duration_s)]；mtime 变化或超过 60s 才重建。"""
    try:
        dirs = _qq_lyric_dirs()
        stamp = tuple((d, os.path.getmtime(d)) for d in dirs)
    except OSError:
        return []
    c = _qq_index_cache
    if c["stamp"] == stamp and time.time() - c["at"] < 60:
        return c["items"]
    items = []
    for d, _ in stamp:
        try:
            names = os.listdir(d)
        except OSError:
            continue
        for n in names:
            if not n.lower().endswith(".qrc"):
                continue
            parsed = _parse_qrc_name(n[:-4])
            if parsed:
                items.append((os.path.join(d, n), parsed[0], parsed[1], parsed[2]))
    c["stamp"], c["at"], c["items"] = stamp, time.time(), items
    return items


def _local_qrc_lines(title, artist, duration_s=None):
    """按歌名+歌手+时长在本地 QRC 里取最匹配的一份；没有可接受的匹配返回 None。"""
    nt, na = _norm_key(title), _norm_key(artist)
    if not nt:
        return None
    best_score, best_path = 0, None
    for path, f_artist, f_title, f_dur in _qq_index():
        ft = _norm_key(f_title)
        if ft == nt:
            score = 100
        elif nt in ft or ft in nt:
            score = 40
        else:
            continue
        if na:
            fa = _norm_key(f_artist)
            if fa == na:
                score += 60
            elif na in fa or fa in na:
                score += 30
            else:
                continue
        if duration_s and f_dur:
            gap = abs(f_dur - duration_s)
            if gap <= 2:
                score += 20
            elif gap <= 5:
                score += 10
        if score > best_score:
            best_score, best_path = score, path
    if not best_path or best_score < 80:
        return None
    try:
        with open(best_path, "rb") as f:
            return parse_qrc(decrypt_qrc(f.read()))
    except Exception as e:
        print(f"[lyric] 本地 QRC 解析失败 {best_path}: {e!r}", flush=True)
        return None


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
                    print(f"[lyric] 歌手缺失，按歌名反查到 {resolved!r}，重试 {title}", flush=True)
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
            print(f"[lyric] 本地歌词 {max(wait_s, 0.0):.0f}s 内未就绪：{title}", flush=True)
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
            except Exception as e:
                print(f"[lyric] QQ 在线歌词失败 {artist} - {title}: {e!r}", flush=True)
        else:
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
