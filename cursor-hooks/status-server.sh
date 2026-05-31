#!/bin/bash
# PromptForge — quick status of the capture server.

LABEL="com.pmlab.server"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"

echo "─ launchd agent ────────────"
if [ -f "$PLIST" ]; then
  echo "Plist: $PLIST (installed)"
  launchctl list | awk -v l="$LABEL" '$3 == l {printf "Status: PID=%s exit=%s label=%s\n",$1,$2,$3}' || true
else
  echo "Plist: not installed (run start-server.sh)"
fi

echo ""
echo "─ HTTP health ──────────────"
if curl -fsS --max-time 1 "http://127.0.0.1:8765/health"; then
  echo ""
else
  echo "No response on :8765"
fi

echo ""
echo "─ Capture file ─────────────"
FILE="$HOME/.pmlab/cursor-captures.jsonl"
if [ -f "$FILE" ]; then
  printf "Path:  %s\n" "$FILE"
  printf "Lines: %s\n" "$(wc -l < "$FILE" | tr -d ' ')"
else
  echo "File missing — send a prompt in Cursor to create it."
fi
