import base64
import io
import json
import urllib.error

from ui import console_api
from ui.console_api import Api


MANIFEST = {
    "version": "1.0.9",
    "url": "https://gitee.com/suiliwei0731/jl-s-update/releases/download/v1.0.9/JL-S-PLT-Setup-1.0.9.exe",
    "notes": "修复更新检测。",
}


def _json_bytes(value):
    return json.dumps(value, ensure_ascii=False).encode("utf-8")


def _api_bytes():
    content = base64.b64encode(_json_bytes(MANIFEST)).decode("ascii")
    return _json_bytes({"encoding": "base64", "content": content})


def _check_update(monkeypatch, urlopen):
    monkeypatch.setattr(console_api.urllib.request, "urlopen", urlopen)
    return json.loads(Api.__new__(Api).check_update())


def test_check_update_reads_api_manifest_without_token(monkeypatch):
    monkeypatch.setattr(console_api, "VERSION", "1.0.8")
    calls = []

    def urlopen(req, timeout):
        calls.append(req.full_url)
        assert req.get_header("Authorization") is None
        return io.BytesIO(_api_bytes())

    result = _check_update(monkeypatch, urlopen)

    assert calls == [console_api.UPDATE_SOURCES[0]]
    assert "/api/v5/" in calls[0]
    assert result["current"] == console_api.VERSION
    assert result["latest"] == MANIFEST["version"]
    assert result["url"] == MANIFEST["url"]
    assert result["has_update"] is True


def test_check_update_falls_back_to_raw_after_api_reset(monkeypatch):
    calls = []

    def urlopen(req, timeout):
        calls.append(req.full_url)
        if len(calls) == 1:
            raise urllib.error.URLError(ConnectionResetError(10054, "远程主机强迫关闭了一个现有的连接"))
        return io.BytesIO(_json_bytes(MANIFEST))

    result = _check_update(monkeypatch, urlopen)

    assert calls == list(console_api.UPDATE_SOURCES)
    assert result["latest"] == MANIFEST["version"]
    assert "error" not in result


def test_check_update_reports_error_after_all_sources_fail(monkeypatch):
    calls = []

    def urlopen(req, timeout):
        calls.append(req.full_url)
        raise urllib.error.URLError(TimeoutError("timed out"))

    result = _check_update(monkeypatch, urlopen)

    assert calls == list(console_api.UPDATE_SOURCES)
    assert result["error"] == "network"
    assert result["has_update"] is False
