#!/bin/bash
# PromptForge — start the Codex Desktop capture watcher as a launchd agent
# so it runs at login and restarts on crash. Filesystem-only — never opens
# a network port.

set -e
ROOT="$(cd "$(dirname "$0")" && pwd)"
LABEL="com.pmlab.codex-watcher"
LAUNCH_DIR="$HOME/Library/LaunchAgents"
PLIST="$LAUNCH_DIR/$LABEL.plist"
LOG_DIR="$HOME/.pmlab"

mkdir -p "$LAUNCH_DIR" "$LOG_DIR"

# Sanity check: Codex sessions dir should exist if the Mac app is installed.
if [ ! -d "$HOME/.codex/sessions" ]; then
  echo "⚠  ~/.codex/sessions not found."
  echo "   Install Codex Desktop (https://chatgpt.com/codex) or the codex CLI"
  echo "   and run at least one session, then re-run this script."
  exit 1
fi

# Resolve python3 (prefer system python3 on macOS).
PYTHON="$(command -v python3 || true)"
if [ -z "$PYTHON" ]; then
  echo "python3 not found. Install Xcode Command Line Tools: xcode-select --install"
  exit 1
fi

# Number of historical days to backfill on first run (override at install time):
#   PMLAB_CODEX_BACKFILL_DAYS=0 ./start-codex-watcher.sh   # live only
#   PMLAB_CODEX_BACKFILL_DAYS=30 ./start-codex-watcher.sh  # last 30 days
BACKFILL_DAYS="${PMLAB_CODEX_BACKFILL_DAYS:-7}"

cat > "$PLIST" <<XML
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$PYTHON</string>
    <string>$ROOT/pmlab-codex-watch.py</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key><false/>
    <key>Crashed</key><true/>
  </dict>
  <key>StandardOutPath</key><string>$LOG_DIR/codex-watcher.out.log</string>
  <key>StandardErrorPath</key><string>$LOG_DIR/codex-watcher.err.log</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>/usr/local/bin:/usr/bin:/bin</string>
    <key>PMLAB_CODEX_BACKFILL_DAYS</key><string>$BACKFILL_DAYS</string>
  </dict>
</dict>
</plist>
XML

# Safe reload: unload first if already loaded.
launchctl unload "$PLIST" 2>/dev/null || true
launchctl load -w "$PLIST"

sleep 0.6
if launchctl list | grep -q "$LABEL"; then
  echo "✓ Codex watcher running (label: $LABEL, backfill: ${BACKFILL_DAYS}d)"
  echo ""
  echo "Output:    ~/.pmlab/codex-captures.jsonl"
  echo "Logs:      tail -f ~/.pmlab/codex-watcher.err.log"
  echo "Stop:      $ROOT/stop-codex-watcher.sh"
  echo "Status:    $ROOT/status-codex-watcher.sh"
  echo ""
  echo "The captures will be merged into the same http://127.0.0.1:8765/captures"
  echo "endpoint as Cursor, so they flow into the Lab automatically."
else
  echo "Watcher installed but launchd reports it not running."
  echo "Check:  tail -n 30 ~/.pmlab/codex-watcher.err.log"
fi
