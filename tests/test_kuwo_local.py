from lyrics import local_sources
from lyrics.provider import LyricProvider


def test_kuwo_cache_uses_artist_and_preserves_version(tmp_path, monkeypatch):
    monkeypatch.setattr(local_sources, "KUWO_LYRIC_DIR", str(tmp_path))
    (tmp_path / "A-B-Track (Live).lrc").write_bytes(
        "[ver:v1.0]\n[00:01.250]测试\n".encode("gbk")
    )
    lookup = LyricProvider()._local_lines
    lines, source = lookup("kuwo", "Track (Live)", "A-B", None)
    assert (source, lines[0]["start_ms"], lines[0]["text"]) == ("kuwo-local", 1250, "测试")
    for title, artist in [("Track", "A-B"), ("Track (Live)", "Other"),
                          ("Track (Live)", ""), ("../Track", "A-B")]:
        assert lookup("kuwo", title, artist, None) == (None, "")
