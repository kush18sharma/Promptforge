#!/usr/bin/env python3
"""
PromptForge — local capture server.

Exposes ~/.pmlab/cursor-captures.jsonl on http://127.0.0.1:8765 so the browser
extension (and the Lab, when allowed) can poll for new captures.

The on-disk path stays ~/.pmlab/ for backward compatibility with existing
launchd agents and prior installs — only the user-visible brand changed.

Bind: 127.0.0.1 only — never listens on a public interface.
Zero deps — uses only the Python stdlib so it runs on macOS out of the box.
"""

import http.server
import json
import os
import socket
import sys
import time
from urllib.parse import urlparse, parse_qs

HOST = "127.0.0.1"
PORT = 8765
# Capture-source files we merge into a single /captures response. Add a
# new tuple here for any future native-app watcher and the extension picks
# it up automatically — no extension changes required.
CAPTURE_FILES = [
    ("cursor", os.path.expanduser("~/.pmlab/cursor-captures.jsonl")),
    ("codex", os.path.expanduser("~/.pmlab/codex-captures.jsonl")),
]


def _read_one(path: str, since_ts: float):
    if not os.path.exists(path):
        return []
    out = []
    try:
        with open(path, "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                try:
                    d = json.loads(line)
                except Exception:
                    continue
                if not isinstance(d, dict):
                    continue
                if float(d.get("ts", 0)) > since_ts:
                    out.append(d)
    except Exception as e:
        sys.stderr.write(f"read error ({path}): {e}\n")
    return out


def read_captures(since_ts: float = 0.0):
    """Merge all configured JSONL feeds, return parsed records with ts > since_ts,
    sorted oldest → newest so the extension applies them in order."""
    merged = []
    for _name, path in CAPTURE_FILES:
        merged.extend(_read_one(path, since_ts))
    merged.sort(key=lambda d: float(d.get("ts", 0)))
    return merged


class Handler(http.server.BaseHTTPRequestHandler):
    def _cors(self):
        # Allow extension and Lab (file:// or chrome-extension://) to fetch.
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "*")
        # Allow Chrome's Private Network Access preflight for localhost.
        self.send_header("Access-Control-Allow-Private-Network", "true")

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path
        q = parse_qs(parsed.query)

        if path in ("/", "/health"):
            self._json(200, {
                "ok": True,
                "service": "promptforge",
                "sources": [
                    {
                        "name": name,
                        "file": p,
                        "exists": os.path.exists(p),
                        "size": os.path.getsize(p) if os.path.exists(p) else 0,
                    }
                    for (name, p) in CAPTURE_FILES
                ],
                "time": int(time.time() * 1000),
            })
            return

        if path == "/captures":
            try:
                since = float(q.get("since", ["0"])[0])
            except Exception:
                since = 0.0
            caps = read_captures(since)
            latest_ts = max((float(c.get("ts", 0)) for c in caps), default=since)
            self._json(200, {
                "captures": caps,
                "count": len(caps),
                "latestTs": latest_ts,
                "serverTime": int(time.time() * 1000),
            })
            return

        self._json(404, {"error": "not found"})

    def _json(self, status, body):
        data = json.dumps(body).encode("utf-8")
        self.send_response(status)
        self._cors()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        try:
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError):
            pass

    # Quieter logs (one line per request, not the noisy default).
    def log_message(self, fmt, *args):
        sys.stderr.write(
            f"[{time.strftime('%H:%M:%S')}] {self.client_address[0]} - {fmt % args}\n"
        )


def main():
    # Ensure every captures file exists so the first request returns [] cleanly.
    for _name, p in CAPTURE_FILES:
        os.makedirs(os.path.dirname(p), exist_ok=True)
        if not os.path.exists(p):
            open(p, "a").close()

    try:
        server = http.server.HTTPServer((HOST, PORT), Handler)
    except OSError as e:
        sys.stderr.write(f"Could not bind {HOST}:{PORT} — already running? ({e})\n")
        sys.exit(1)

    sys.stderr.write(f"PromptForge capture server listening on http://{HOST}:{PORT}/captures\n")
    for name, p in CAPTURE_FILES:
        sys.stderr.write(f"Watching ({name}): {p}\n")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        sys.stderr.write("\nshutting down\n")


if __name__ == "__main__":
    main()
