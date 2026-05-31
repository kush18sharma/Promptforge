#!/bin/bash
# PromptForge — stop the Codex Desktop capture watcher launchd agent.
# Idempotent: safe to run even if the agent isn't installed.

LABEL="com.pmlab.codex-watcher"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"

if [ -f "$PLIST" ]; then
  launchctl unload "$PLIST" 2>/dev/null || true
  rm -f "$PLIST"
  echo "✓ Codex watcher unloaded and plist removed."
else
  echo "Codex watcher was not installed (no plist at $PLIST)."
fi

# Also kill any stray copy of the watcher process if launchd missed it.
pkill -f "pmlab-codex-watch.py" 2>/dev/null || true
