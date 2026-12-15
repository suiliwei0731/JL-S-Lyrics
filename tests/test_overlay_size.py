from unittest.mock import Mock

import pytest

from ui.overlay_api import OverlayApi


@pytest.mark.parametrize(
    ("args", "anchors"),
    [
        ((), ("center", "left")),
        (("top", "left"), ("top", "left")),
        (("center", "center"), ("center", "center")),
        (("bottom", "right"), ("bottom", "right")),
    ],
)
def test_overlay_size_bridge_preserves_layout_anchor(monkeypatch, args, anchors):
    api = OverlayApi()
    api._window = object()
    resize = Mock()
    monkeypatch.setattr(api, "_apply_overlay_size", resize)
    api.set_overlay_size(510, 720, *args)
    resize.assert_called_once_with(720, *anchors)
    assert api._last_w == 510
