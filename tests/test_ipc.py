# -*- coding: utf-8 -*-
"""core.ipc 单测：统一 JSON 读写与原子写。"""
import json
import os

from core import ipc


def test_read_json_missing_returns_default(tmp_path):
    assert ipc.read_json(str(tmp_path / "missing.json")) is None
    assert ipc.read_json(str(tmp_path / "missing.json"), default={}) == {}


def test_read_json_returns_parsed(tmp_path):
    p = tmp_path / "data.json"
    p.write_text(json.dumps({"a": 1, "b": [2, 3]}), encoding="utf-8")
    assert ipc.read_json(str(p)) == {"a": 1, "b": [2, 3]}


def test_read_json_invalid_returns_default(tmp_path):
    p = tmp_path / "bad.json"
    p.write_text("{broken", encoding="utf-8")
    assert ipc.read_json(str(p), default={"fallback": True}) == {"fallback": True}


def test_atomic_write_json_writes_content(tmp_path):
    p = tmp_path / "state.json"
    assert ipc.atomic_write_json(str(p), {"ts": 123}) is True
    assert json.loads(p.read_text(encoding="utf-8")) == {"ts": 123}


def test_atomic_write_json_no_tmp_left_behind(tmp_path):
    p = tmp_path / "state.json"
    ipc.atomic_write_json(str(p), {"ok": True})
    assert not os.path.exists(str(p) + ".tmp")


def test_atomic_write_json_with_indent(tmp_path):
    p = tmp_path / "config.json"
    ipc.atomic_write_json(str(p), {"a": 1}, indent=2)
    text = p.read_text(encoding="utf-8")
    assert "\n" in text  # 带缩进 => 人类可读多行
    assert json.loads(text) == {"a": 1}


def test_atomic_write_json_overwrites_existing(tmp_path):
    p = tmp_path / "state.json"
    p.write_text("old content", encoding="utf-8")
    ipc.atomic_write_json(str(p), {"new": True})
    assert json.loads(p.read_text(encoding="utf-8")) == {"new": True}
    assert not os.path.exists(str(p) + ".tmp")
