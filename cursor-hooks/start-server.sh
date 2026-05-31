#!/bin/bash
# PromptForge — start the capture server as a launchd agent so it runs at login
# and restarts on crash. Bound to 127.0.0.1 only.

set -e
ROOT="$(cd "$(dirname "$0")" && pwd)"
LABEL="com.pmlab.server"
LAUNCH_DIR="$HOME/Library/LaunchAgents"
PLIST="$LAUNCH_DIR/$LABEL.plist"
LOG_DIR="$HOME/.pmlab"

mkdir -p "$LAUNCH_DIR" "$LOG_DIR"

# Resolve python3 (prefer system python3 on macOS).
PYTHON="$(command -v python3 || true)"
if [ -z "$PYTHON" ]; then
  echo "python3 not found. Install Xcode Command Line Tools: xcode-select --install"
  exit 1
fi

cat > "$PLIST" <<XML
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$PYTHON</string>
    <string>$ROOT/pmlab-server.py</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key><false/>
    <key>Crashed</key><true/>
  </dict>
  <key>StandardOutPath</key><string>$LOG_DIR/server.out.log</string>
  <key>StandardErrorPath</key><string>$LOG_DIR/server.err.log</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>/usr/local/bin:/usr/bin:/bin</string>
  </dict>
</dict>
</plist>
XML

# Safe reload: unload first if already loaded.
launchctl unload "$PLIST" 2>/dev/null || true
launchctl load -w "$PLIST"

# Tiny health check.
sleep 0.6
if curl -fsS --max-time 1 "http://127.0.0.1:8765/health" >/dev/null 2>&1; then
  echo "✓ PromptForge capture server running on http://127.0.0.1:8765"
  echo ""
  echo "Endpoints:"
  echo "  GET /health    – server status (lists every JSONL feed it merges)"
  echo "  GET /captures  – merged feed from ~/.pmlab/cursor-captures.jsonl"
  echo "                  and ~/.pmlab/codex-captures.jsonl, oldest first"
  echo ""
  echo "Logs:        tail -f ~/.pmlab/server.out.log"
  echo "Stop:        $ROOT/stop-server.sh"
else
  echo "Server installed but no response on :8765 yet."
  echo "Check logs:  tail -n 30 ~/.pmlab/server.err.log"
  echo "Status:      launchctl list | grep $LABEL"
fi
