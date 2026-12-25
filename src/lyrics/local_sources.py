# -*- coding: utf-8 -*-
"""本地歌词发现：扫描酷狗 KRC 与 QQ 音乐 QRC 缓存目录并匹配歌名/歌手。"""
import logging
import os
import re
import time

from lyrics.custom_dir import read_lines
from lyrics.parsing import _decode_krc, _norm_key
from qrc_decoder import decrypt_qrc, parse_qrc

logger = logging.getLogger("lyric")

KRC_NAME_SUFFIX_RE = re.compile(r"-[0-9a-fA-F]{32}-\d+-\d+$")
_local_index = {"stamp": None, "at": 0.0, "items": []}
KUWO_LYRIC_DIR = r"C:\KwDownload\Lyric"
_kuwo_dirs_cache = {"key": None, "at": 0.0, "dirs": []}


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


def _fixed_drive_roots():
    """本机存在的盘符根目录（用来兼容装在 D/E 等盘的客户端）。"""
    import string
    return [f"{c}:\\" for c in string.ascii_uppercase if os.path.isdir(f"{c}:\\")]


def _kuwo_lyric_dirs():
    """酷我本地歌词目录：默认目录 + 各盘符的 KwDownload\\Lyric（装在非 C 盘也能找到）。

    全盘符探测按 120 秒缓存，避免每次查歌词都 stat 一轮。
    """
    c = _kuwo_dirs_cache
    if c["key"] == KUWO_LYRIC_DIR and c["at"] and time.time() - c["at"] < 120:
        return c["dirs"]
    cands = [KUWO_LYRIC_DIR]
    for drive in _fixed_drive_roots():
        cands.append(os.path.join(drive, "KwDownload", "Lyric"))
    c["key"], c["dirs"], c["at"] = KUWO_LYRIC_DIR, _dedupe_dirs(cands), time.time()
    return c["dirs"]


def _kuwo_available():
    return bool(_kuwo_lyric_dirs())


def _local_kuwo_lines(title, artist, duration_s=None):
    if not artist or not title:
        return None
    name = f"{artist}-{title}.lrc"
    if re.search(r'[\\/:*?"<>|\x00-\x1f]', name):
        return None
    for dir_path in _kuwo_lyric_dirs():
        path = os.path.join(dir_path, name)
        if os.path.isfile(path):
            return read_lines(path)
    return None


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
            elif not fa:
                pass  # 文件名没有歌手信息：只按歌名判定，不误加分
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
    except Exception:
        logger.exception("本地 KRC 解析失败 %s", best_path)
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
            elif not fa:
                pass  # 文件名没有歌手信息：只按歌名判定，不误加分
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
    except Exception:
        logger.exception("本地 QRC 解析失败 %s", best_path)
        return None
