# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller 打包配置（onedir）。

离线打包：只使用本机已安装的 Python 依赖，不联网下载任何组件；
产物为 dist/TiktokLiveBroadcast-PersonalizedLyricsTool/TiktokLiveBroadcast-PersonalizedLyricsTool.exe，再由 build/installer.nsi 打成安装包。
"""
import os
from PyInstaller.utils.hooks import collect_all, collect_submodules

ROOT = os.path.abspath(os.path.join(SPECPATH, ".."))

datas = [(os.path.join(ROOT, "public"), "public")]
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

a = Analysis(
    [os.path.join(ROOT, "app.py")],
    pathex=[ROOT],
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

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="TiktokLiveBroadcast-PersonalizedLyricsTool",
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
)
coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=[],
    name="TiktokLiveBroadcast-PersonalizedLyricsTool",
)
