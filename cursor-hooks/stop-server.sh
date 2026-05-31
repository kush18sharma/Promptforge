#!/bin/bash
# PromptForge — stop the capture server and remove the launchd agent.

LABEL="com.pmlab.server"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"

if [ -f "$PLIST" ]; then
  launchctl unload "$PLIST" 2>/dev/null || true
  rm -f "$PLIST"
  echo "Stopped & removed launchd agent."
else
  echo "Agent not installed."
fi

# Kill any stragglers just in case.
pkill -f "pmlab-server.py" 2>/dev/null || true
echo "Done."
