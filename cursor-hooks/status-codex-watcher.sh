#!/bin/bash
# PromptForge — Codex watcher status report.

LABEL="com.pmlab.codex-watcher"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
OUT="$HOME/.pmlab/codex-captures.jsonl"
STATE="$HOME/.pmlab/codex-watcher-state.json"

echo "─── PromptForge · Codex watcher status ──────────────────────"
echo ""

if [ -f "$PLIST" ]; then
  echo "launchd plist:  $PLIST  (installed)"
else
  echo "launchd plist:  not installed"
fi

if launchctl list 2>/dev/null | grep -q "$LABEL"; then
  STATUS=$(launchctl list | awk -v lbl="$LABEL" '$3==lbl {print "pid="$1, "exit="$2}')
  echo "launchctl:      running  ($STATUS)"
else
  echo "launchctl:      NOT running"
fi

if pgrep -fl "pmlab-codex-watch.py" >/dev/null 2>&1; then
  echo "process:        $(pgrep -fl "pmlab-codex-watch.py" | head -1)"
else
  echo "process:        (none)"
fi

if [ -d "$HOME/.codex/sessions" ]; then
  RECENT=$(find "$HOME/.codex/sessions" -name 'rollout-*.jsonl' -mtime -7 2>/dev/null | wc -l | tr -d ' ')
  echo "codex sessions: ~/.codex/sessions/  ($RECENT rollouts in last 7 days)"
else
  echo "codex sessions: ~/.codex/sessions/  NOT FOUND — install Codex Desktop first"
fi

if [ -f "$OUT" ]; then
  COUNT=$(wc -l < "$OUT" | tr -d ' ')
  SIZE=$(du -h "$OUT" | awk '{print $1}')
  echo "captures file:  $OUT  ($COUNT records, $SIZE)"
else
  echo "captures file:  not yet created"
fi

if [ -f "$STATE" ]; then
  TRACKED=$(python3 -c "import json; print(len(json.load(open('$STATE')).get('files',{})))" 2>/dev/null || echo "?")
  echo "state file:     $STATE  (tracking $TRACKED rollout file(s))"
else
  echo "state file:     not yet created"
fi

# Recent log tail
if [ -f "$HOME/.pmlab/codex-watcher.err.log" ]; then
  echo ""
  echo "─── last 5 log lines ──────────────────────────────────────"
  tail -n 5 "$HOME/.pmlab/codex-watcher.err.log"
fi
