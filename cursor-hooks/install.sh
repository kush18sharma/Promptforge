#!/bin/bash
# Installs PromptForge Cursor hooks into ~/.cursor/ as user-level hooks.
# - beforeSubmitPrompt -> pmlab-capture.sh   (prompts)
# - afterAgentResponse -> pmlab-response.sh  (responses)
# Filenames stay pmlab-* for backward compatibility with existing installs.
# Merge-safe: if you already have ~/.cursor/hooks.json we only add our entries.

set -e
ROOT="$(cd "$(dirname "$0")" && pwd)"
DST="$HOME/.cursor"
mkdir -p "$DST/hooks"

cp "$ROOT/pmlab-capture.sh"  "$DST/hooks/pmlab-capture.sh"
cp "$ROOT/pmlab-response.sh" "$DST/hooks/pmlab-response.sh"
chmod +x "$DST/hooks/pmlab-capture.sh" "$DST/hooks/pmlab-response.sh"

HOOKS_JSON="$DST/hooks.json"
if [ -f "$HOOKS_JSON" ]; then
  python3 - "$HOOKS_JSON" <<'PY'
import json, sys
path = sys.argv[1]
try:
    with open(path) as f:
        cfg = json.load(f)
except Exception:
    cfg = {"version": 1, "hooks": {}}
cfg.setdefault("version", 1)
cfg.setdefault("hooks", {})

def add(event, cmd):
    arr = cfg["hooks"].setdefault(event, [])
    if not any(h.get("command") == cmd for h in arr):
        arr.append({"command": cmd})

add("beforeSubmitPrompt",  "./hooks/pmlab-capture.sh")
add("afterAgentResponse",  "./hooks/pmlab-response.sh")

with open(path, "w") as f:
    json.dump(cfg, f, indent=2)
print("Merged PromptForge hooks into", path)
PY
else
  cat > "$HOOKS_JSON" <<JSON
{
  "version": 1,
  "hooks": {
    "beforeSubmitPrompt": [
      { "command": "./hooks/pmlab-capture.sh" }
    ],
    "afterAgentResponse": [
      { "command": "./hooks/pmlab-response.sh" }
    ]
  }
}
JSON
  echo "Created $HOOKS_JSON"
fi

mkdir -p "$HOME/.pmlab"
touch "$HOME/.pmlab/cursor-captures.jsonl"
touch "$HOME/.pmlab/codex-captures.jsonl"

echo ""
echo "Installed Cursor hooks:"
echo "  - prompts   (beforeSubmitPrompt)  -> ~/.pmlab/cursor-captures.jsonl"
echo "  - responses (afterAgentResponse) -> ~/.pmlab/cursor-captures.jsonl"
echo ""

# Auto-start the local capture server so the extension can pull new captures in real time.
if [ -x "$ROOT/start-server.sh" ]; then
  echo "Starting local capture server (auto-syncs Cursor + Codex → Lab)…"
  "$ROOT/start-server.sh"
else
  echo "Note: $ROOT/start-server.sh not found — run it manually for auto-sync."
fi

# Auto-start the Codex Desktop watcher if the Codex Mac app / CLI is installed.
if [ -d "$HOME/.codex/sessions" ] && [ -x "$ROOT/start-codex-watcher.sh" ]; then
  echo ""
  echo "Detected Codex Desktop at ~/.codex/sessions — starting Codex watcher…"
  "$ROOT/start-codex-watcher.sh"
elif [ -x "$ROOT/start-codex-watcher.sh" ]; then
  echo ""
  echo "Skipping Codex watcher: ~/.codex/sessions not found."
  echo "Install Codex Desktop and re-run: $ROOT/start-codex-watcher.sh"
fi

echo ""
echo "Next:"
echo "  1. Restart Cursor (or 'Reload Hooks' in Cursor settings)."
echo "  2. Reload the PromptForge extension at chrome://extensions so it picks up"
echo "     the new 127.0.0.1:8765 host permission."
echo "  3. Open the Lab — Captures will flow in automatically within ~30s of"
echo "     sending a prompt in Cursor or Codex Desktop (instant when the Lab"
echo "     tab is focused)."
