#!/bin/bash
# PromptForge — Cursor → Lab one-shot sync.
# 1. Copies ~/.pmlab/cursor-captures.jsonl to the macOS clipboard.
# 2. Opens the Lab with a #paste-cursor anchor so the Lab auto-imports from the clipboard.
#
# Bind this to a global hotkey via Shortcuts.app for instant sync, or just run it on demand.

set -u

FILE="$HOME/.pmlab/cursor-captures.jsonl"
LAB="$(cd "$(dirname "$0")/.." && pwd)/index.html"

if [ ! -f "$FILE" ]; then
  echo "No capture file at $FILE — have you sent a prompt in Cursor yet?"
  exit 1
fi

LINES="$(wc -l < "$FILE" | tr -d ' ')"
if [ "$LINES" -eq 0 ]; then
  echo "Capture file is empty."
  exit 1
fi

pbcopy < "$FILE"
echo "Copied $LINES captured lines to clipboard."

# Open the Lab with the auto-paste anchor.
# Default to Chrome (where the extension lives); fall back to default browser.
if open -Ra "Google Chrome" 2>/dev/null; then
  open -a "Google Chrome" "file://$LAB#paste-cursor"
elif open -Ra "Brave Browser" 2>/dev/null; then
  open -a "Brave Browser" "file://$LAB#paste-cursor"
elif open -Ra "Microsoft Edge" 2>/dev/null; then
  open -a "Microsoft Edge" "file://$LAB#paste-cursor"
elif open -Ra "Arc" 2>/dev/null; then
  open -a "Arc" "file://$LAB#paste-cursor"
else
  open "file://$LAB#paste-cursor"
fi

echo "Opened the Lab. It will paste captures from the clipboard automatically."
