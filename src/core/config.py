# -*- coding: utf-8 -*-
"""配置单一来源（single source of truth）。

- DEFAULTS：所有配置项的默认值
- FIELD_RULES：每个字段的类型与 clamp 规则，控制台 setter 的校验从此收敛
- load_config：读取 config.json + 历史迁移，返回 (cfg, migrated)
- save_config：原子写 config.json
- clamp：按字段规则规范化单个值（供 setter 调用）
- rows_locked / derive_display_state：行型派生规则的唯一实现，
  控制台与浮窗的 get_state 都必须经过这里，保证两边显示规则一致
- motion_specs：从 frontend/motion/<id>/effect.json 动态扫描皮肤配置（(id, mtime) 缓存），
  是皮肤 ID / 名称 / 尺寸 / 拆句参数的唯一来源
"""
import json
import logging
import os
import re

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

# 动效皮肤配置：唯一声明来源是每套皮肤目录里的 effect.json，由 motion_specs() 动态扫描。
# 内部结构至少含 id / name / page / size / entry / lineFeed / splitPer / params / api。
# 缓存键 (id, mtime)：mtime 变化即重新读取并校验；扫描顺序按目录名排序，保证稳定。
MOTION_DIR = os.path.join(FRONTEND_DIR, "motion")
DEFAULT_MOTION_EFFECT = "star-strings"
_MOTION_LINE_FEEDS = ("current", "pair", "words")
_MOTION_CACHE = {}  # (id, mtime) -> spec dict 或 None（无效皮肤）
_MOTION_LAST_KEY = {}  # id -> 最近一次缓存键，用于清掉过期键
_MOTION_EMPTY_WARNED = False

# 动效 id 改名记录：旧 config.json 里保存的旧 id 迁移到新 id，避免改名前选中的动效失效。
MOTION_EFFECT_RENAMES = {
    "luminous-melody": "star-strings",
    "cloud-brocade": "cloud-song",
    "red-song": "splendid-chapter",
}


def _positive_int(value):
    return isinstance(value, int) and not isinstance(value, bool) and value > 0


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
    name = data.get("name")
    if not isinstance(name, str) or not name.strip():
        return reject("name 缺失或非字符串")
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

    return {
        "id": skin_id,
        "name": name,
        "api": 1,
        "size": (int(size[0]), int(size[1])),
        "entry": norm,
        "lineFeed": data["lineFeed"],
        "splitPer": int(data["splitPer"]),
        "params": dict(data["params"]),
        "page": f"motion/{skin_id}/{norm}",
    }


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
    """扫描全部皮肤目录，返回 {id: spec}（仅有效皮肤，按目录名稳定排序）。"""
    global _MOTION_EMPTY_WARNED
    specs = {}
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
    """控制台卡片列表：[{id, name}, ...]，顺序与 motion_specs 一致。"""
    return [{"id": s["id"], "name": s["name"]} for s in motion_specs().values()]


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
