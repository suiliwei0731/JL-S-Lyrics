# -*- coding: utf-8 -*-
"""core.config 单测：字段 clamp、行型派生、历史迁移。

不触碰真实用户配置：文件相关测试用 tmp_path + monkeypatch 隔离。
"""
import json

import pytest

from core import config


@pytest.fixture(autouse=True)
def _reset_player_ids():
    """每个用例重置合法播放器 id 集合，避免串扰。"""
    config._set_player_ids({"kugou", "qqmusic"})
    yield
    config._set_player_ids({"kugou", "qqmusic"})


# ---------- clamp ----------

def test_clamp_int_bounds():
    assert config.clamp("cur_size", 64) == 64
    assert config.clamp("cur_size", 10) == 16  # 下限
    assert config.clamp("cur_size", 999) == 160  # 上限
    assert config.clamp("other_size", "30") == 30  # 字符串数字可转换


def test_clamp_int_invalid_returns_none():
    # 非法值拒绝（历史行为是抛异常；收敛后静默忽略，正常路径不受影响）
    assert config.clamp("cur_size", "abc") is None
    assert config.clamp("cur_size", None) is None


def test_clamp_float_bounds():
    assert config.clamp("scroll_speed", 0.1) == 0.1
    assert config.clamp("scroll_speed", -1) == 0.0
    assert config.clamp("scroll_speed", 3) == 1.5


def test_clamp_bool():
    assert config.clamp("triangle", True) is True
    assert config.clamp("triangle", 0) is False
    assert config.clamp("click_through", "x") is True  # bool() 真值


def test_clamp_enum_accept_reject():
    assert config.clamp("align", "center") == "center"
    assert config.clamp("align", "justify") is None
    assert config.clamp("lyric_mode", "letter") == "letter"
    assert config.clamp("lyric_mode", "invalid") is None


def test_clamp_color():
    assert config.clamp("bg_color", "#00ff00") == "#00ff00"
    assert config.clamp("bg_color", "#FFF") is None  # 必须 6 位
    assert config.clamp("karaoke_color", "") is None
    assert config.clamp("bg_color", None) is None


def test_clamp_bg_mode_normalizes():
    assert config.clamp("bg_mode", "transparent") == "transparent"
    assert config.clamp("bg_mode", "green") == "green"
    assert config.clamp("bg_mode", "anything") == "green"


def test_clamp_letter_rows():
    assert config.clamp("letter_rows", 2) == 2
    assert config.clamp("letter_rows", 1) == 1
    assert config.clamp("letter_rows", 5) == 1  # 非 2 一律收敛为 1
    assert config.clamp("letter_rows", "2") == 2


def test_clamp_raw_passthrough():
    assert config.clamp("font_family", "任意字体") == "任意字体"
    assert config.clamp("cur_color", "#not-a-color-but-raw") == "#not-a-color-but-raw"
    assert config.clamp("skipped_version", "1.0.5") == "1.0.5"


def test_clamp_unknown_key_returns_value():
    assert config.clamp("nonexistent", 42) == 42


def test_defaults_keys_all_have_field_rules():
    # 每个默认项都必须有规则（或显式 None），防止新增字段漏配校验
    for key in config.DEFAULTS:
        assert key in config.FIELD_RULES, f"missing rule for {key}"


# ---------- 行型派生 ----------

def test_rows_locked_letter_mode():
    assert config.rows_locked({"lyric_mode": "letter", "letter_rows": 1}) is True


def test_rows_locked_dual_rows():
    assert config.rows_locked({"lyric_mode": "parallel", "letter_rows": 2}) is True


def test_rows_unlocked_parallel_single():
    assert config.rows_locked({"lyric_mode": "parallel", "letter_rows": 1}) is False


def test_rows_locked_defaults():
    # 默认 letter_rows=2 → 锁定
    assert config.rows_locked({}) is True


def test_derive_display_state_locks_rows():
    out = config.derive_display_state(
        {"lyric_mode": "letter", "prev_rows": 3, "next_rows": 3}
    )
    assert out["prev_rows"] == 0
    assert out["next_rows"] == 0


def test_derive_display_state_does_not_mutate_input():
    src = {"lyric_mode": "letter", "prev_rows": 2, "next_rows": 2}
    config.derive_display_state(src)
    assert src["prev_rows"] == 2  # 入参不变


def test_derive_display_state_passthrough():
    out = config.derive_display_state(
        {"lyric_mode": "parallel", "letter_rows": 1, "prev_rows": 2, "next_rows": 1}
    )
    assert out["prev_rows"] == 2
    assert out["next_rows"] == 1


# ---------- 历史迁移 ----------

def _run_migrations(saved):
    """模拟 load_config 的「合并 saved → cfg + 应用迁移」步骤（不碰文件系统）。"""
    cfg = dict(config.DEFAULTS)
    cfg.update({k: saved[k] for k in config.DEFAULTS if k in saved})
    migrated = config._apply_migrations(saved, cfg)
    return cfg, migrated


def test_migration_skin_becomes_karaoke_switch():
    cfg, migrated = _run_migrations({"skin": "karaoke"})
    assert cfg["karaoke"] is True
    assert migrated is True


def test_migration_karaoke_already_present_not_forced():
    cfg, migrated = _run_migrations({"skin": "karaoke", "karaoke": False})
    assert cfg["karaoke"] is False  # 已有显式值不覆盖
    assert migrated is True  # skin 迁移仍标记


def test_migration_invalid_player_falls_back():
    cfg, migrated = _run_migrations({"player": "unknown_player"})
    assert cfg["player"] == "kugou"
    assert migrated is True


def test_migration_valid_player_kept():
    cfg, migrated = _run_migrations({"player": "qqmusic"})
    assert cfg["player"] == "qqmusic"
    assert migrated is False


def test_migration_legacy_font_family():
    cfg, _ = _run_migrations({"cur_font_family": "LegacyFont"})
    assert cfg["font_family"] == "LegacyFont"


def test_migration_font_family_present_not_overridden():
    cfg, _ = _run_migrations(
        {"font_family": "NewFont", "cur_font_family": "LegacyFont"}
    )
    assert cfg["font_family"] == "NewFont"


@pytest.mark.parametrize(("value", "expected"), [(2, 6), (24, 24), (49, 49), (50, 50), (51, 50)])
def test_max_chars_setting_and_reload(value, expected):
    assert config.clamp("max_chars", value) == expected
    cfg, _ = _run_migrations({"max_chars": value})
    assert cfg["max_chars"] == expected


def test_migration_max_chars_invalid_falls_back():
    cfg, _ = _run_migrations({"max_chars": "not-a-number"})
    assert cfg["max_chars"] == 10


# ---------- load_config 端到端（隔离文件系统） ----------

def test_load_config_missing_file_returns_defaults(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "CONFIG_PATH", str(tmp_path / "nope.json"))
    monkeypatch.setattr(config, "BUNDLE_DIR", str(tmp_path / "nope_dir"))
    cfg, migrated = config.load_config(player_ids={"kugou"})
    assert cfg == config.DEFAULTS
    assert migrated is False


def test_load_config_reads_and_migrates(tmp_path, monkeypatch):
    cfg_file = tmp_path / "config.json"
    cfg_file.write_text(
        json.dumps({"player": "qqmusic", "cur_size": 999, "skin": "karaoke"}),
        encoding="utf-8",
    )
    monkeypatch.setattr(config, "CONFIG_PATH", str(cfg_file))
    monkeypatch.setattr(config, "BUNDLE_DIR", str(tmp_path / "nope_dir"))
    cfg, migrated = config.load_config(player_ids={"kugou", "qqmusic"})
    assert cfg["player"] == "qqmusic"
    # 加载时不 clamp cur_size（只有 max_chars 收敛），与历史行为一致
    assert cfg["cur_size"] == 999
    assert cfg["karaoke"] is True
    assert migrated is True


def test_load_config_ignores_unknown_keys(tmp_path, monkeypatch):
    cfg_file = tmp_path / "config.json"
    cfg_file.write_text(
        json.dumps({"player": "kugou", "weird_legacy_key": 123}),
        encoding="utf-8",
    )
    monkeypatch.setattr(config, "CONFIG_PATH", str(cfg_file))
    monkeypatch.setattr(config, "BUNDLE_DIR", str(tmp_path / "nope_dir"))
    cfg, _ = config.load_config(player_ids={"kugou"})
    assert "weird_legacy_key" not in cfg


def test_load_config_corrupt_file_returns_defaults(tmp_path, monkeypatch):
    cfg_file = tmp_path / "config.json"
    cfg_file.write_text("{not valid json", encoding="utf-8")
    monkeypatch.setattr(config, "CONFIG_PATH", str(cfg_file))
    monkeypatch.setattr(config, "BUNDLE_DIR", str(tmp_path / "nope_dir"))
    cfg, migrated = config.load_config(player_ids={"kugou"})
    assert cfg == config.DEFAULTS
    assert migrated is False
