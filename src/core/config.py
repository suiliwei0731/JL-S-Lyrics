# -*- coding: utf-8 -*-
"""配置单一来源（single source of truth）。

- DEFAULTS：所有配置项的默认值
- FIELD_RULES：每个字段的类型与 clamp 规则，控制台 setter 的校验从此收敛
- load_config：读取 config.json + 历史迁移，返回 (cfg, migrated)
- save_config：原子写 config.json
- clamp：按字段规则规范化单个值（供 setter 调用）
- rows_locked / derive_display_state：行型派生规则的唯一实现，
  控制台与浮窗的 get_state 都必须经过这里，保证两边显示规则一致
- motion_specs：从 frontend/motion/<id>/effect.json 动态扫描皮肤的页面/接口配置（(id, mtime) 缓存），
  是皮肤 ID / 尺寸 / 拆句 / 入口的唯一来源；控制台卡片的展示元数据（名称/作者/价格/风格/
  标签/发布时间/推荐位）只来自 frontend/motion/catalog.json，按 (路径, mtime) 缓存，
  effect.json 不承载展示元数据（写了会被忽略并记 warning），表里未登记的皮肤按默认值处理
"""
import json
import logging
import os
import re
from datetime import datetime

from app_paths import BUNDLE_DIR, CONFIG_PATH, FRONTEND_DIR
from core import ipc

logger = logging.getLogger("core.config")

DEFAULTS = {
    "player": "kugou",
    "font_family": "SimHei",
    "cur_color": "#ffffff",
    "cur_size": 64,
    "other_color": "#9a9a9a",
    "other_size": 30,
    "align": "left",
    "triangle": True,
    "tri_size": 26,
    "line_gap": 14,
    "lyric_mode": "parallel",
    "prev_rows": 1,
    "next_rows": 1,
    "scroll_speed": 0.1,
    "offset_ms": 0,
    "bg_color": "#00ff00",
    "bg_mode": "green",
    "max_chars": 10,
    "click_through": False,
    "topmost": False,
    "karaoke": False,
    "karaoke_color": "#ff4d4d",
    "karaoke_reveal": False,
    "vertical": False,
    "scroll_anim": True,
    "letter_rows": 2,
    "letter_offset": 200,
    # 布局页的模式与动效选择：基础模式用上面的 lyric_mode/align/letter_rows 记录，
    # 动效模式记在 motion_effect，两边互不覆盖
    "layout_zone": "basic",
    "motion_effect": "star-strings",
    "local_lyric_dir": "",
    "skipped_version": "",
}

# 动效皮肤配置：页面/接口配置的唯一声明来源是每套皮肤目录里的 effect.json，由 motion_specs() 动态扫描。
# 内部结构至少含 id / name / page / size / entry / lineFeed / splitPer / params / api。
# 缓存键 (id, mtime)：mtime 变化即重新读取并校验；扫描顺序按目录名排序，保证稳定。
# 控制台卡片展示元数据（name/author/price/style/tags/uploaded_at/recommended）只在
# MOTION_DIR/catalog.json（随 frontend 整目录打包），改表即改线上展示；effect.json 只写页面/接口配置。
MOTION_DIR = os.path.join(FRONTEND_DIR, "motion")
MOTION_CATALOG_NAME = "catalog.json"
DEFAULT_MOTION_EFFECT = "star-strings"
# 展示元数据字段：只允许写在 catalog.json，effect.json 里出现会被忽略并记 warning
_MOTION_META_FIELDS = ("name", "author", "price", "style", "tags", "uploaded_at", "recommended")
_MOTION_LINE_FEEDS = ("current", "pair", "words")
# 皮肤风格标签（控制台「风格」筛选的选项来源）
_MOTION_STYLES = ("红歌", "简约", "朴素", "复古")
# 控制台悬浮详情里的自由标签（如「民族风」「蓝色」）：最多存 6 个、每个 1–4 字、详情只显示前 3 个
_MOTION_TAGS_MAX = 6
_MOTION_TAG_LEN_MAX = 4
_MOTION_TAGS_SHOWN = 3
# 展示元数据默认值与价格上限（个位 + 两位小数，0.00–9.99）
_MOTION_AUTHOR_DEFAULT = "匿名"
_MOTION_PRICE_MAX = 9.99
_MOTION_CACHE = {}  # (id, mtime) -> spec dict 或 None（无效皮肤）
_MOTION_LAST_KEY = {}  # id -> 最近一次缓存键，用于清掉过期键
_MOTION_CATALOG_CACHE = {"path": None, "mtime": None, "effects": {}}  # 展示元数据表缓存
_MOTION_EMPTY_WARNED = False

# 动效 id 改名记录：旧 config.json 里保存的旧 id 迁移到新 id，避免改名前选中的动效失效。
MOTION_EFFECT_RENAMES = {
    "luminous-melody": "star-strings",
    "cloud-brocade": "cloud-song",
    "red-song": "splendid-chapter",
}


def _positive_int(value):
    return isinstance(value, int) and not isinstance(value, bool) and value > 0


_UPLOAD_AT_RE = re.compile(
    r"^(\d{4})[.\-/](\d{1,2})[.\-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$"
)


def _parse_upload_ts(value):
    """解析 uploaded_at（YYYY.MM.DD HH:MM[:SS]，兼容 - / 分隔），返回 epoch 秒；缺省 0.0，非法 None。"""
    if not value:
        return 0.0
    m = _UPLOAD_AT_RE.match(str(value).strip())
    if not m:
        return None
    y, mo, d, hh, mm, ss = m.groups()
    try:
        return datetime(int(y), int(mo), int(d), int(hh), int(mm), int(ss or 0)).timestamp()
    except ValueError:
        return None


def _parse_price(raw):
    """解析价格：非负数字或数字字符串（可带 ￥/¥、千分位逗号），四舍五入到分；非法返回 None。"""
    if isinstance(raw, bool) or raw is None:
        return None
    if isinstance(raw, str):
        text = raw.replace("￥", "").replace("¥", "").replace(",", "").strip()
        if not text:
            return 0.0
        try:
            raw = float(text)
        except ValueError:
            return None
    if not isinstance(raw, (int, float)):
        return None
    if raw != raw or raw in (float("inf"), float("-inf")) or raw < 0:
        return None
    return round(float(raw), 2)


def _parse_effect_meta(data, label):
    """校验并清洗控制台卡片展示元数据，返回 meta dict。

    单个字段写错只回退该字段默认值并记 warning，不丢整条、不阻塞皮肤加载：
    - name 可选，控制台卡片显示的动效名称；缺省/非法时返回 None（由皮肤 id 兜底）
    - author 缺省/非法 -> 「匿名」
    - price 只写数字（数字字符串也接受），0.00–9.99（个位 + 两位小数，保留两位小数）；
      0 即免费，写超 9.99 钳到 9.99 并记日志，不会掉成 0.00 变免费
    - style 只认 _MOTION_STYLES，留空或写错都不参与风格筛选
    - tags 最多 6 个、每个 1–4 字；超字/空项丢弃，前端详情只显示前 3 个
    - uploaded_at 为 YYYY.MM.DD HH:MM，非法置空（详情显示 —、排序排后）
    - recommended 布尔，缺省 False；不再使用 hot（无真实数据，热门排序=热门在前、同档位按发布时间最新）
    """
    if not isinstance(data, dict):
        data = {}

    def warn_field(field, reason):
        if field in data:
            logger.warning("展示元数据 %s 的 %s=%r 无效（%s），已按默认处理",
                           label, field, data.get(field), reason)

    name = data.get("name")
    if name is None:
        name = None  # 不写 name 时由皮肤 id 兜底
    elif not isinstance(name, str) or not name.strip():
        warn_field("name", "须为非空字符串")
        name = None
    else:
        name = name.strip()

    author = data.get("author", _MOTION_AUTHOR_DEFAULT)
    if not isinstance(author, str) or not author.strip():
        warn_field("author", "须为非空字符串")
        author = _MOTION_AUTHOR_DEFAULT
    author = author.strip()

    price = _parse_price(data.get("price", 0.0))
    if price is None:
        warn_field("price", "须为非负数字，如 0、3.5 或 \"3.50\"")
        price = 0.0
    elif price > _MOTION_PRICE_MAX:
        logger.warning("展示元数据 %s 的 price=%r 超出上限 %.2f，已按上限处理",
                       label, data.get("price"), _MOTION_PRICE_MAX)
        price = _MOTION_PRICE_MAX

    style = data.get("style", "")
    if not isinstance(style, str) or (style.strip() and style.strip() not in _MOTION_STYLES):
        warn_field("style", f"须为空或 {_MOTION_STYLES} 之一")
        style = ""
    else:
        style = style.strip()

    raw_tags = data.get("tags", [])
    if not isinstance(raw_tags, list):
        warn_field("tags", "须为字符串数组")
        raw_tags = []
    clean_tags = []
    for tag in raw_tags:
        text = tag.strip() if isinstance(tag, str) else ""
        if not (1 <= len(text) <= _MOTION_TAG_LEN_MAX):
            logger.warning("展示元数据 %s 的标签 %r 不在 1–%d 字内，已忽略",
                           label, tag, _MOTION_TAG_LEN_MAX)
            continue
        if len(clean_tags) >= _MOTION_TAGS_MAX:
            logger.warning("展示元数据 %s 的标签超过 %d 个，多出的已忽略", label, _MOTION_TAGS_MAX)
            break
        clean_tags.append(text)

    uploaded_at = data.get("uploaded_at", "")
    upload_ts = _parse_upload_ts(uploaded_at) if isinstance(uploaded_at, str) else None
    if upload_ts is None:
        warn_field("uploaded_at", "格式须为 YYYY.MM.DD HH:MM")
        uploaded_at = ""
        upload_ts = 0.0
    else:
        uploaded_at = uploaded_at.strip()

    recommended = data.get("recommended", False)
    if not isinstance(recommended, bool):
        warn_field("recommended", "须为 true 或 false")
        recommended = False

    return {
        "name": name,
        "author": author,
        "price": float(price),
        "style": style,
        "tags": clean_tags,
        "uploaded_at": uploaded_at,
        "upload_ts": upload_ts,
        "recommended": recommended,
    }


def _validate_effect(data, skin_id, path):
    """校验一份 effect.json，返回 spec dict；无效返回 None（已记日志，不抛异常）。"""
    if not isinstance(data, dict):
        logger.warning("跳过无效动效配置 %s：不是 JSON 对象", path)
        return None

    def reject(reason):
        logger.warning("跳过无效动效配置 %s：%s", path, reason)
        return None

    if data.get("id") != skin_id:
        return reject(f"id 与目录名不一致（{data.get('id')!r} != {skin_id!r}）")
    if not _positive_int(data.get("api")) or data["api"] != 1:
        return reject("api 必须为 1")
    size = data.get("size")
    if not (isinstance(size, (list, tuple)) and len(size) == 2
            and all(_positive_int(v) for v in size)):
        return reject("size 必须是两个正整数")
    entry = data.get("entry")
    if not isinstance(entry, str) or not entry.strip():
        return reject("entry 缺失或非字符串")
    norm = entry.replace("\\", "/")
    parts = norm.split("/")
    if (norm.startswith("/") or re.match(r"^[A-Za-z]:", norm)
            or ".." in parts or any(not p for p in parts)):
        return reject("entry 越界（含 ..、绝对路径、盘符或空段）")
    skin_dir = os.path.dirname(path)
    target = os.path.abspath(os.path.join(skin_dir, *parts))
    if os.path.commonpath([target, os.path.abspath(skin_dir)]) != os.path.abspath(skin_dir):
        return reject("entry 指向皮肤目录之外")
    if not os.path.isfile(target):
        return reject(f"entry 指向的文件不存在（{target}）")
    if data.get("lineFeed") not in _MOTION_LINE_FEEDS:
        return reject("lineFeed 不在允许列表内")
    if not _positive_int(data.get("splitPer")):
        return reject("splitPer 必须是正整数")
    if not isinstance(data.get("params"), dict):
        return reject("params 必须是对象")

    # 展示元数据只来自 catalog.json；effect.json 里出现的展示字段一律忽略并提醒
    legacy = [key for key in _MOTION_META_FIELDS if key in data]
    if legacy:
        logger.warning("展示元数据字段 %s 不再写在 effect.json（%s），已忽略；请维护在 catalog.json 的 effects.%s",
                       "/".join(legacy), path, skin_id)
    meta = _parse_effect_meta({}, path)

    return {
        **meta,
        "id": skin_id,
        "name": skin_id,  # 展示名只来自 catalog.json，未登记时回退为皮肤 id
        "api": 1,
        "size": (int(size[0]), int(size[1])),
        "entry": norm,
        "lineFeed": data["lineFeed"],
        "splitPer": int(data["splitPer"]),
        "params": dict(data["params"]),
        "page": f"motion/{skin_id}/{norm}",
    }


def _load_motion_catalog():
    """读取展示元数据集中表 catalog.json，按 (路径, mtime) 缓存，返回 {id: meta}。

    文件缺失 / 解析失败 / 条目无效时记日志并忽略该条，由默认展示值兜底（名称回退皮肤 id），
    不影响皮肤本身的加载。
    """
    path = os.path.join(MOTION_DIR, MOTION_CATALOG_NAME)
    try:
        mtime = os.stat(path).st_mtime_ns
    except OSError:
        _MOTION_CATALOG_CACHE.update(path=path, mtime=None, effects={})
        return {}
    if _MOTION_CATALOG_CACHE.get("path") == path and _MOTION_CATALOG_CACHE.get("mtime") == mtime:
        return _MOTION_CATALOG_CACHE["effects"]
    effects = {}
    try:
        with open(path, encoding="utf-8") as fh:
            raw = json.load(fh)
    except (OSError, ValueError, UnicodeError) as exc:
        logger.warning("展示元数据表 %s 无法读取或解析（%s），回退到默认展示值", path, exc)
    else:
        entries = raw.get("effects") if isinstance(raw, dict) else None
        if not isinstance(entries, dict):
            logger.warning("展示元数据表 %s 缺少 effects 对象，回退到默认展示值", path)
        else:
            for skin_id, entry in entries.items():
                if not isinstance(skin_id, str) or skin_id.startswith("_"):
                    continue
                if not isinstance(entry, dict):
                    logger.warning("展示元数据表 %s 的条目 %s 不是 JSON 对象，已忽略", path, skin_id)
                    continue
                # 单字段写错只回退该字段默认值（_parse_effect_meta 内记日志），不丢整条
                effects[skin_id] = _parse_effect_meta(entry, f"effects.{skin_id}")
    _MOTION_CATALOG_CACHE.update(path=path, mtime=mtime, effects=effects)
    return effects


def _read_effect(path, skin_id, mtime):
    """按 (id, mtime) 缓存读取并校验单个 effect.json。"""
    key = (skin_id, mtime)
    if key in _MOTION_CACHE:
        return _MOTION_CACHE[key]
    try:
        with open(path, encoding="utf-8") as fh:
            data = json.load(fh)
        spec = _validate_effect(data, skin_id, path)
    except (OSError, ValueError, UnicodeError) as exc:
        logger.warning("跳过无效动效配置 %s：无法读取或解析（%s）", path, exc)
        spec = None
    old = _MOTION_LAST_KEY.get(skin_id)
    if old is not None and old != key:
        _MOTION_CACHE.pop(old, None)
    _MOTION_LAST_KEY[skin_id] = key
    _MOTION_CACHE[key] = spec
    return spec


def motion_specs():
    """扫描全部皮肤目录，返回 {id: spec}（仅有效皮肤，按目录名稳定排序）。

    展示元数据只来自 catalog.json：表中有该皮肤条目时整条覆盖，没有则用默认值
    （名称回退皮肤 id）。
    """
    global _MOTION_EMPTY_WARNED
    specs = {}
    catalog = _load_motion_catalog()
    try:
        names = sorted(os.listdir(MOTION_DIR))
    except OSError as exc:
        logger.warning("无法扫描动效目录 %s：%s", MOTION_DIR, exc)
        names = []
    for name in names:
        path = os.path.join(MOTION_DIR, name, "effect.json")
        if not os.path.isfile(path):
            continue
        try:
            mtime = os.stat(path).st_mtime_ns
        except OSError as exc:
            logger.warning("跳过无效动效配置 %s：无法读取 mtime（%s）", path, exc)
            continue
        spec = _read_effect(path, name, mtime)
        if spec:
            meta = catalog.get(name)
            if meta:
                # name 为 None 表示 catalog 没写名称，保留皮肤 id 兜底
                spec = {**spec, **{k: v for k, v in meta.items() if v is not None}}
            specs[name] = spec
    if not specs and not _MOTION_EMPTY_WARNED:
        _MOTION_EMPTY_WARNED = True
        logger.error("没有有效的动效皮肤配置（%s 下未找到合法 effect.json），动效模式安全降级", MOTION_DIR)
    elif specs:
        _MOTION_EMPTY_WARNED = False
    return specs


def _resolve_motion_spec(value):
    """按所选 id 取有效配置；无效时依次回退默认皮肤、有效列表第一项；全无效返回 None。"""
    specs = motion_specs()
    if not specs:
        return None
    key = str(value or "")
    if key in specs:
        return specs[key]
    fallback = DEFAULT_MOTION_EFFECT if DEFAULT_MOTION_EFFECT in specs else next(iter(specs))
    logger.warning("动效配置无效（%r），回退到 %s", key, fallback)
    return specs[fallback]


def motion_effects_list():
    """控制台卡片列表（含筛选/排序用元数据），顺序与 motion_specs 一致。

    price 为数值，免费与否由前端按 price <= 0 派生，配置中不使用「免费」标记。
    """
    keys = ("id", "name", "author", "price", "style", "tags",
            "uploaded_at", "upload_ts", "recommended")
    return [{k: s[k] for k in keys} for s in motion_specs().values()]


def motion_config(motion_effect=None):
    """get_state().motion 的配置对象（仅配置，不含运行数据）；无有效皮肤返回 None。"""
    spec = _resolve_motion_spec(motion_effect)
    if spec is None:
        return None
    out = {k: spec[k] for k in ("id", "name", "api", "entry", "lineFeed", "splitPer", "params")}
    out["size"] = list(spec["size"])
    return out


def motion_effect_spec(cfg):
    """动效模式下返回 (页面相对路径, 固定窗口尺寸)；基础模式返回 (None, None)。"""
    if cfg.get("layout_zone") != "motion":
        return None, None
    spec = _resolve_motion_spec(cfg.get("motion_effect"))
    if not spec:
        return None, None
    return spec["page"], spec["size"]


# 6 位十六进制颜色
_COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")

# 合法播放器 id 集合（运行时由 load_config 填充，避免 core 反向依赖 players）
_player_ids = None


def _set_player_ids(player_ids):
    global _player_ids
    if player_ids is not None:
        _player_ids = set(player_ids)
    elif _player_ids is None:
        from players import PLAYERS  # 延迟导入：core 不静态依赖业务层

        _player_ids = {p["id"] for p in PLAYERS}
    return _player_ids


# 每个字段的规范化规则。None 表示由调用方自行处理（如 player：动态枚举 + 副作用）。
# kind:
#   "raw"        原样写入（颜色字符串等，格式由前端保证）
#   "int"        (lo, hi) 整数夹取
#   "float"      (lo, hi) 浮点夹取
#   "bool"       bool(value)
#   "enum"       (合法值元组)，不在其中返回 None（拒绝）
#   "color"      6 位十六进制颜色，不合法返回 None
#   "bg_mode"    "transparent" 原样，其余归一为 "green"
#   "letter_rows" 2 或 1
FIELD_RULES = {
    "player": None,
    "font_family": ("raw",),
    "cur_color": ("raw",),
    "cur_size": ("int", 16, 160),
    "other_color": ("raw",),
    "other_size": ("int", 12, 96),
    "align": ("enum", ("left", "center", "right")),
    "triangle": ("bool",),
    "tri_size": ("int", 0, 60),
    "line_gap": ("int", 0, 100),
    "lyric_mode": ("enum", ("parallel", "fan", "letter")),
    "prev_rows": ("int", 0, 5),
    "next_rows": ("int", 0, 5),
    "scroll_speed": ("float", 0.0, 1.5),
    "offset_ms": ("int", -3000, 3000),
    "bg_color": ("color",),
    "bg_mode": ("bg_mode",),
    "max_chars": ("int", 6, 50),
    "click_through": ("bool",),
    "topmost": ("bool",),
    "karaoke": ("bool",),
    "karaoke_color": ("color",),
    "karaoke_reveal": ("bool",),
    "vertical": ("bool",),
    "scroll_anim": ("bool",),
    "letter_rows": ("letter_rows",),
    "letter_offset": ("int", 0, 600),
    "layout_zone": ("enum", ("basic", "motion")),
    # 动效 id 由 effect.json 扫描结果动态生成，不硬编码枚举
    "motion_effect": ("motion_ids",),
    "local_lyric_dir": ("raw",),
    "skipped_version": ("raw",),
}


def clamp(key, value):
    """按字段规则规范化单个值。

    返回规范化后的值；规则拒绝（枚举不符、颜色格式错、类型转换失败）返回 None，
    调用方据此跳过写入。对合法输入与历史 setter 的 max/min 夹取完全等价。
    """
    rule = FIELD_RULES.get(key)
    if rule is None:
        return value
    kind = rule[0]
    try:
        if kind == "raw":
            return value
        if kind == "int":
            return max(rule[1], min(rule[2], int(value)))
        if kind == "float":
            return max(rule[1], min(rule[2], float(value)))
        if kind == "bool":
            return bool(value)
        if kind == "enum":
            return value if value in rule[1] else None
        if kind == "motion_ids":
            return value if value in motion_specs() else None
        if kind == "color":
            v = str(value or "")
            return v if _COLOR_RE.match(v) else None
        if kind == "bg_mode":
            return "transparent" if value == "transparent" else "green"
        if kind == "letter_rows":
            return 2 if int(value) == 2 else 1
    except (TypeError, ValueError):
        return None
    return None


def rows_locked(cfg):
    """信笺模式或双行时，上下句（prev/next rows）固定为 0，不允许修改。

    这是控制台与浮窗共享的派生谓词，setter 守卫与 get_state 输出都用它。
    """
    return cfg.get("lyric_mode") == "letter" or int(cfg.get("letter_rows", 2)) == 2


def derive_display_state(cfg):
    """应用行型派生规则，返回新 dict（不修改入参）。

    信笺或双行时 prev_rows / next_rows 强制为 0。控制台和浮窗的 get_state
    都必须经过这里，保证两边显示规则一致（消除历史上三处重复推导）。
    """
    out = dict(cfg)
    # 旧菜单的“双行错位 · 左对齐”与双行信笺共用同一布局。
    if out.get("lyric_mode") == "parallel" and out.get("align") == "left" and out.get("letter_rows") == 2:
        out["lyric_mode"] = "letter"
    if rows_locked(out):
        out["prev_rows"] = 0
        out["next_rows"] = 0
    return out


def _apply_migrations(saved, cfg):
    """历史配置迁移，返回是否发生了需要回写的迁移。

    与原 Api._load_config 行为一致：
    - 旧版 skin=karaoke → 独立 karaoke 开关
    - 非法 player id 回退默认（kugou）
    - font_family 旧字段（cur/other_font_family）兼容
    - max_chars 收敛到 6–50
    - 动效 id 改名（见 MOTION_EFFECT_RENAMES）
    """
    migrated = False
    if saved.get("skin") == "karaoke":
        if "karaoke" not in saved:
            cfg["karaoke"] = True
        migrated = True
    if cfg.get("player") not in _player_ids:
        cfg["player"] = "kugou"
        migrated = True
    renamed = MOTION_EFFECT_RENAMES.get(cfg.get("motion_effect"))
    if renamed:
        cfg["motion_effect"] = renamed
        migrated = True
    if "font_family" not in saved:
        legacy_font = saved.get("cur_font_family") or saved.get("other_font_family")
        if legacy_font:
            cfg["font_family"] = legacy_font
    try:
        cfg["max_chars"] = max(6, min(50, int(cfg.get("max_chars", 10))))
    except Exception:
        cfg["max_chars"] = 10
    return migrated


def load_config(player_ids=None):
    """读取 config.json 并应用迁移，返回 (cfg_dict, migrated_bool)。

    player_ids：合法播放器 id 集合；传 None 时从 players 模块动态获取。
    文件不存在 / 解析失败 / 非 dict 时返回默认配置（不抛异常）。
    """
    _set_player_ids(player_ids)
    path = CONFIG_PATH
    if not os.path.exists(path):
        legacy = os.path.join(BUNDLE_DIR, "config.json")
        path = legacy if os.path.exists(legacy) else None
    cfg = dict(DEFAULTS)
    if not path:
        return cfg, False
    try:
        saved = ipc.read_json(path)
        if saved is None:
            return cfg, False
        cfg.update({k: saved[k] for k in DEFAULTS if k in saved})
        migrated = _apply_migrations(saved, cfg)
    except Exception:
        return cfg, False
    return cfg, migrated


def read_config_snapshot():
    """只读 config.json 的原始内容，不做迁移、不写回。

    供浮窗等只读消费方使用：读取失败返回 None，调用方沿用上次缓存，
    避免回退默认值造成闪烁。
    """
    return ipc.read_json(CONFIG_PATH)


def save_config(cfg):
    """原子写 config.json（带缩进，保持人类可读）。"""
    return ipc.atomic_write_json(CONFIG_PATH, cfg, indent=2)
