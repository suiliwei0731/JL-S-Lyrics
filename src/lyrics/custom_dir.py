# -*- coding: utf-8 -*-
"""自定义本地歌词目录：用户自己放歌词文件，优先级高于任何播放器缓存与在线接口。

- 目录由 `config.json` 的 `local_lyric_dir` 指定，留空时用 `app_paths.LYRIC_DIR`；
- 匹配顺序：先找「歌手 - 歌名」，找不到再找「歌名」（都不区分大小写与空白/连字符）；
- 支持 `.lrc` / `.krc` / `.qrc`，按扩展名选择解析器，逐字歌词优先。
"""
import logging
import os
import shutil

from app_paths import LYRIC_DIR
from core.config import read_config_snapshot
from lyrics.parsing import _decode_krc, _norm_key, parse_lrc
from qrc_decoder import decrypt_qrc, parse_qrc

logger = logging.getLogger("lyric")

EXTS = (".lrc", ".krc", ".qrc")


def dir_path():
    """当前生效的自定义歌词目录（配置优先，留空用默认位置）。"""
    cfg = read_config_snapshot() or {}
    p = str(cfg.get("local_lyric_dir") or "").strip()
    return p or LYRIC_DIR


def ensure_dir():
    """确保目录存在，返回路径（创建失败也返回，由调用方按空目录处理）。"""
    d = dir_path()
    try:
        os.makedirs(d, exist_ok=True)
    except OSError:
        logger.exception("创建自定义歌词目录失败 %s", d)
    return d


def _decode_text(raw):
    """歌词文本解码：UTF-8（含 BOM）优先，退回 GBK。"""
    for enc in ("utf-8-sig", "gbk"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", "ignore")


def read_lines(path):
    """解析单个歌词文件为 lines；不支持的格式或解析失败返回 None。"""
    ext = os.path.splitext(path)[1].lower()
    try:
        with open(path, "rb") as f:
            raw = f.read()
        if ext == ".qrc":
            lines = parse_qrc(decrypt_qrc(raw))
        elif ext == ".krc":
            lines = _decode_krc(raw)
        else:
            lines = parse_lrc(_decode_text(raw))
    except Exception:
        logger.exception("自定义歌词解析失败 %s", path)
        return None
    return lines or None


def list_files():
    """列出目录下的歌词文件，按文件名排序，返回 [{name, path, size, mtime}]。"""
    d = dir_path()
    if not os.path.isdir(d):
        return []
    items = []
    try:
        names = sorted(os.listdir(d))
    except OSError:
        return []
    for n in names:
        if os.path.splitext(n)[1].lower() not in EXTS:
            continue
        p = os.path.join(d, n)
        try:
            st = os.stat(p)
        except OSError:
            continue
        items.append({"name": n, "path": p, "size": st.st_size, "mtime": int(st.st_mtime)})
    return items


def match_path(title, artist):
    """按歌名/歌手在目录里找歌词文件路径；找不到返回 None。

    先试「歌手 - 歌名」，再试「歌名」。
    """
    nt = _norm_key(title)
    if not nt:
        return None
    d = dir_path()
    if not os.path.isdir(d):
        return None
    try:
        names = sorted(os.listdir(d))
    except OSError:
        return None

    exact = {}     # 去扩展名后的完整名（规范化）-> path
    by_title = {}  # 歌名（规范化）-> path
    for n in names:
        stem, ext = os.path.splitext(n)
        if ext.lower() not in EXTS:
            continue
        p = os.path.join(d, n)
        exact.setdefault(_norm_key(stem), p)
        t = stem.split(" - ", 1)[1] if " - " in stem else stem
        by_title.setdefault(_norm_key(t), p)

    if artist:
        hit = exact.get(_norm_key(f"{artist} - {title}"))
        if hit:
            return hit
    return by_title.get(nt)


def lines_for(title, artist, duration_s=None):
    """自定义目录里的歌词 lines；没有匹配返回 None。"""
    path = match_path(title, artist)
    if not path:
        return None
    return read_lines(path)


def import_files(paths, overwrite=False):
    """把外部歌词文件复制进自定义目录。

    返回 {"copied": [...], "skipped": [...], "conflicts": [...], "errors": [...]}，
    重名时 overwrite=True 覆盖，否则记入 conflicts 不复制（不自动重命名）。
    """
    d = ensure_dir()
    out = {"copied": [], "skipped": [], "conflicts": [], "errors": []}
    for src in paths:
        try:
            src = str(src)
            name = os.path.basename(src)
            if not name:
                continue
            if os.path.splitext(name)[1].lower() not in EXTS:
                out["skipped"].append(name)
                continue
            if not os.path.isfile(src):
                out["skipped"].append(name)
                continue
            dst = os.path.join(d, name)
            if os.path.exists(dst) and not overwrite:
                out["conflicts"].append(name)
                continue
            if os.path.abspath(src) != os.path.abspath(dst):
                shutil.copyfile(src, dst)
            out["copied"].append(name)
        except Exception:
            logger.exception("导入自定义歌词失败 %s", src)
            out["errors"].append(os.path.basename(str(src)))
    return out
