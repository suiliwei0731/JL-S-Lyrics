# -*- coding: utf-8 -*-
"""网易云 CDP 只读验证探针（单次 Runtime.evaluate）。

前置：网易云需带 `--remote-debugging-port=9222` 启动。

本脚本只做一件事：在页面里执行**一条只读表达式**，看看播放进度能否从
现有全局对象或 DOM 文本里直接读到。不注册事件、不注入脚本、不修改页面、
不写任何值、不读进程内存。

用法：
    python tools/netease_cdp_probe.py
    python tools/netease_cdp_probe.py --port 9222 --json
"""
import argparse
import json
import os
import socket
import sys
import urllib.request

DEFAULT_EXPR = r"""
(() => {
  const out = {};
  try {
    out.title = document.title;
    out.globals = Object.keys(window)
      .filter(k => /player|audio|orpheus|play|music|nm/i.test(k)).slice(0, 40);
    const p = window.player || window.audioPlayer || window.orpheus;
    if (p) {
      out.playerType = typeof p;
      try { out.playerKeys = Object.keys(p).slice(0, 40); } catch (e) { out.playerKeys = String(e); }
      try { out.currentTime = p.currentTime; } catch (e) {}
      try { out.duration = p.duration; } catch (e) {}
      try { out.playing = p.playing; } catch (e) {}
    }
    const times = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = walker.nextNode()) && times.length < 10) {
      const t = (n.nodeValue || '').trim();
      if (/^\d{1,2}:\d{2}$/.test(t)) times.push(t);
    }
    out.times = times;
  } catch (e) { out.error = String(e); }
  return JSON.stringify(out);
})()
"""


CORONA_EXPR = r"""
(() => {
  const out = {};
  const readOnlyCall = (obj, name) => {
    try {
      if (typeof obj[name] === 'function') return obj[name]();
    } catch (e) {}
    return undefined;
  };
  const probe = (name, obj) => {
    if (!obj) return null;
    const info = { type: typeof obj };
    try { info.own = Object.getOwnPropertyNames(obj).slice(0, 60); } catch (e) { info.ownErr = String(e); }
    try { info.proto = Object.getOwnPropertyNames(Object.getPrototypeOf(obj) || {}).slice(0, 60); } catch (e) {}
    for (const f of ['currentTime', 'duration', 'position', 'playing', 'paused', 'media', 'player', 'audio', 'config', 'state']) {
      try {
        const val = obj[f];
        if (val === undefined) continue;
        info[f] = (val !== null && typeof val === 'object')
          ? '[object]' + Object.keys(val).slice(0, 8).join(',')
          : val;
      } catch (e) {}
    }
    // 只调用于读取的 getter，不调用 play / pause / seek 等会改变播放状态的方法
    const t = readOnlyCall(obj, 'getCurrentTime');
    if (t !== undefined) info.getCurrentTime = t;
    const d = readOnlyCall(obj, 'getDuration');
    if (d !== undefined) info.getDuration = d;
    return info;
  };
  try {
    out.MusicCorona = probe('MusicCorona', window.MusicCorona);
    out._MusicCorona = probe('_MusicCorona', window._MusicCorona);
  } catch (e) { out.error = String(e); }
  return JSON.stringify(out);
})()
"""


def list_targets(port, timeout=3.0):
    with urllib.request.urlopen(f"http://127.0.0.1:{port}/json/list", timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8", "replace"))


def _recv_exact(sock, n):
    buf = b""
    while len(buf) < n:
        chunk = sock.recv(n - len(buf))
        if not chunk:
            raise ConnectionError("socket closed")
        buf += chunk
    return buf


def _send_text(sock, text):
    payload = text.encode("utf-8")
    mask = os.urandom(4)
    header = bytearray([0x81])
    n = len(payload)
    if n < 126:
        header.append(0x80 | n)
    elif n < 65536:
        header.append(0x80 | 126)
        header += n.to_bytes(2, "big")
    else:
        header.append(0x80 | 127)
        header += n.to_bytes(8, "big")
    header += mask
    masked = bytes(c ^ mask[i % 4] for i, c in enumerate(payload))
    sock.sendall(bytes(header) + masked)


def _recv_text(sock):
    """读一条完整的文本帧（忽略 ping/pong）。"""
    while True:
        b1, b2 = _recv_exact(sock, 2)
        opcode = b1 & 0x0F
        length = b2 & 0x7F
        if length == 126:
            length = int.from_bytes(_recv_exact(sock, 2), "big")
        elif length == 127:
            length = int.from_bytes(_recv_exact(sock, 8), "big")
        payload = _recv_exact(sock, length) if length else b""
        if opcode == 0x1:
            return payload.decode("utf-8", "replace")
        if opcode == 0x8:
            raise ConnectionError("websocket closed by peer")
        # 0x9 ping / 0xA pong / 0x0 续帧：跳过继续读


def cdp_evaluate(port, ws_url, expression, timeout=8.0):
    host, _, path = ws_url.split("/", 2)[2].partition("/")
    hostname, _, port_str = host.partition(":")
    with socket.create_connection((hostname or "127.0.0.1", int(port_str or 80)),
                                  timeout=timeout) as sock:
        sock.settimeout(timeout)
        key = os.urandom(16).hex()
        req = (f"GET /{path} HTTP/1.1\r\nHost: {host}\r\n"
               "Upgrade: websocket\r\nConnection: Upgrade\r\n"
               f"Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n")
        sock.sendall(req.encode())
        head = b""
        while b"\r\n\r\n" not in head:
            head += sock.recv(4096)
        if b" 101 " not in head.split(b"\r\n", 1)[0]:
            raise RuntimeError("websocket upgrade failed: " +
                               head.split(b"\r\n", 1)[0].decode("latin-1"))
        msg = {"id": 1, "method": "Runtime.evaluate",
               "params": {"expression": expression, "returnByValue": True}}
        _send_text(sock, json.dumps(msg))
        while True:
            reply = json.loads(_recv_text(sock))
            if reply.get("id") == 1:
                return reply


def main():
    parser = argparse.ArgumentParser(description="网易云 CDP 单次只读表达式验证")
    parser.add_argument("--port", type=int, default=9222)
    parser.add_argument("--preset", choices=("default", "corona"), default="default",
                        help="default=全局对象与DOM文本；corona=检查 MusicCorona 播放时钟")
    parser.add_argument("--expr", default="", help="自定义只读表达式（留空用 preset）")
    parser.add_argument("--json", action="store_true", help="只输出 JSON")
    args = parser.parse_args()
    expression = args.expr or (CORONA_EXPR if args.preset == "corona" else DEFAULT_EXPR)

    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")

    try:
        targets = list_targets(args.port)
    except Exception as e:
        print(f"无法连接 CDP 端口 {args.port}：{e}")
        return 2

    page = next((t for t in targets if t.get("type") == "page"), None)
    if not page:
        print("没有找到 page target")
        return 2
    if not args.json:
        print(f"target: {page.get('title')} | {page.get('url')}")

    ws = page.get("webSocketDebuggerUrl")
    if not ws:
        print("target 没有 webSocketDebuggerUrl")
        return 2

    try:
        reply = cdp_evaluate(args.port, ws, expression)
    except Exception as e:
        print(f"evaluate 失败：{e}")
        return 2

    if args.json:
        print(json.dumps(reply, ensure_ascii=False, indent=2))
        return 0

    result = (reply.get("result") or {}).get("result") or {}
    value = result.get("value")
    print("expression 返回：")
    if isinstance(value, str):
        try:
            print(json.dumps(json.loads(value), ensure_ascii=False, indent=2))
        except Exception:
            print(value)
    else:
        print(json.dumps(reply, ensure_ascii=False, indent=2))
    print("\n注：本次只执行一条只读表达式，未注册事件、未修改页面与任何值。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
