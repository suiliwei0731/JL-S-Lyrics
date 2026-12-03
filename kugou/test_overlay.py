# -*- coding: utf-8 -*-
"""最小 pywebview + transparent 测试"""
import sys, os, ctypes, time
sys.stdout.reconfigure(line_buffering=True) if hasattr(sys.stdout, 'reconfigure') else None
print("STEP 1: import webview", flush=True)
import webview
print("STEP 2: import faulthandler", flush=True)
import faulthandler
faulthandler.enable(all_threads=True)

print("STEP 3: create_window", flush=True)
win = webview.create_window("test", "about:blank", width=400, height=200,
                            frameless=True, transparent=True, easy_drag=True,
                            resizable=True, on_top=True)
print("STEP 4: window created, webview.start()", flush=True)
webview.start()
print("STEP 5: webview.start() returned", flush=True)
