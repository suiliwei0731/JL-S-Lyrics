import ctypes
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from ui.overlay_api import OverlayApi


@pytest.mark.parametrize(
    "scale", [1, 1.25, 1.5],
)
def test_auto_resize_never_moves_window(monkeypatch, scale):
    api = OverlayApi()
    form = SimpleNamespace(_scale=scale, Handle=Mock())
    form.Handle.ToInt64.return_value = 123
    api._window = SimpleNamespace(native=form)
    resize = Mock()
    monkeypatch.setattr(ctypes.windll.user32, "SetWindowPos", resize)
    for w, h, expected_w in [(510, 720, 510), (0, 140, 510), (2000, 1200, 2000), (120, 50, 120)]:
        api.set_overlay_size(w, h)
        resize.assert_called_with(123, None, 0, 0, round(expected_w * scale), round(h * scale), 0x0016)

    monkeypatch.setattr("ui.overlay_api._apply_overlay_mode", Mock())
    form.Show = Mock()
    for through in (True, False):
        resize.reset_mock()
        api._do_switch_mode(through)
        resize.assert_called_once_with(123, None, 0, 0, round(120 * scale), round(50 * scale), 0x0016)
