# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller 打包配置（onedir）。

离线打包：只使用本机已安装的 Python 依赖，不联网下载任何组件；
产物为 dist/简流个性化歌词控制台/简流个性化歌词控制台.exe，再由 build/installer.nsi 打成安装包。
"""
import os
from PyInstaller.utils.hooks import collect_all, collect_submodules, collect_data_files

ROOT = os.path.abspath(os.path.join(SPECPATH, ".."))
SRC = os.path.join(ROOT, "src")

datas = [(os.path.join(SRC, "frontend"), "frontend")]
binaries = []
hiddenimports = ["webview.platforms.winforms"]

# winsdk / uiautomation / comtypes 大量使用动态导入与包内二进制，整包收集
for pkg in ("winsdk", "uiautomation", "comtypes"):
    d, b, h = collect_all(pkg)
    datas += d
    binaries += b
    hiddenimports += h

# comtypes 运行时按名字导入生成的类型库模块（UIAutomationClient 等）
hiddenimports += collect_submodules("comtypes.gen")

# 酷我进度：numpy 在 player/audio_progress.py 里延迟导入，静态分析看不到；
# soundfile 需要自带 libsndfile，PyAudioWPatch 需要其顶层扩展模块 _portaudiowpatch。
datas += collect_data_files("_soundfile_data")
hiddenimports += [
    "numpy", "numpy.fft",
    "soundfile", "_soundfile", "_soundfile_data",
    "cffi", "_cffi_backend",
    "pyaudiowpatch", "_portaudiowpatch",
]

a = Analysis(
    [os.path.join(SRC, "app.py")],
    pathex=[SRC],
    binaries=binaries,
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[],
    noarchive=False,
    optimize=0,
)
pyz = PYZ(a.pure)

_ver_file = os.path.join(SPECPATH, "version_info.txt")

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="简流个性化歌词控制台",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=False,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
    icon=os.path.join(SPECPATH, "icon.ico"),
    version=_ver_file if os.path.exists(_ver_file) else None,
)
coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=[],
    name="简流个性化歌词控制台",
)
