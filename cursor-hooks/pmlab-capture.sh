#!/bin/bash
# PromptForge — Cursor prompt capture hook.
# Appends every prompt you submit to Cursor as a JSON line to ~/.pmlab/cursor-captures.jsonl
# Fails open (no effect on Cursor) on any error.

set -u

OUT_DIR="$HOME/.pmlab"
OUT_FILE="$OUT_DIR/cursor-captures.jsonl"
DEBUG_FILE="$OUT_DIR/cursor-hook-debug-last.json"   # raw payload of the most recent call (overwritten)
mkdir -p "$OUT_DIR"

# Read hook input JSON from stdin into a variable.
INPUT="$(cat || true)"

# Run a Python helper with the raw JSON in an env var so stdin is free.
PMLAB_INPUT="$INPUT" PMLAB_OUT_FILE="$OUT_FILE" PMLAB_DEBUG_FILE="$DEBUG_FILE" python3 - <<'PY' || true
import os, json, time, hashlib

raw = os.environ.get("PMLAB_INPUT", "") or ""
out_file = os.environ.get("PMLAB_OUT_FILE", "")
debug_file = os.environ.get("PMLAB_DEBUG_FILE", "")

try:
    data = json.loads(raw) if raw.strip() else {}
except Exception:
    data = {"raw": raw[:2000]}

# Always overwrite the debug file so we can inspect whatever Cursor sends.
try:
    if debug_file:
        with open(debug_file, "w", encoding="utf-8") as f:
            json.dump({"kind": "beforeSubmitPrompt", "ts": int(time.time()*1000), "data": data}, f, indent=2, ensure_ascii=False)
except Exception:
    pass

def find_value(d, keys, depth=0):
    """Deep search for the first non-empty string value matching any of the keys."""
    if depth > 6 or not isinstance(d, (dict, list)):
        return ""
    if isinstance(d, dict):
        for k in keys:
            v = d.get(k)
            if isinstance(v, str) and v.strip():
                return v.strip()
            if isinstance(v, (int, float)):
                return str(v)
        for v in d.values():
            r = find_value(v, keys, depth + 1)
            if r:
                return r
    elif isinstance(d, list):
        for v in d:
            r = find_value(v, keys, depth + 1)
            if r:
                return r
    return ""

PROMPT_KEYS = ("prompt", "user_prompt", "userMessage", "message", "input", "content", "text")
MODEL_KEYS = (
    "model", "model_id", "modelId", "modelName", "model_name",
    "selectedModel", "selected_model", "current_model", "currentModel",
    "composerModel", "agent_model", "agentModel",
)
WORKSPACE_KEYS = ("workspace", "workspace_root", "workspaceRoot", "workspaceRoots", "cwd", "rootPath")
CONV_KEYS = ("conversation_id", "conversationId", "thread_id", "threadId", "generation_id", "generationId")

prompt = find_value(data, PROMPT_KEYS)
if not prompt:
    raise SystemExit(0)

model = find_value(data, MODEL_KEYS) or "cursor-unknown"
workspace = find_value(data, WORKSPACE_KEYS) or os.environ.get("PWD", "")
conv = find_value(data, CONV_KEYS)

ts = int(time.time() * 1000)
in_tokens = max(1, (len(prompt.strip()) + 3) // 4)
cap_id = "cursor_" + hashlib.sha1((prompt[:200] + str(ts // 1000)).encode("utf-8")).hexdigest()[:10]

record = {
    "id": cap_id,
    "source": "Cursor",
    "model": model,
    "prompt": prompt,
    "response": "",
    "ts": ts,
    "inputTokens": in_tokens,
    "outputTokens": 0,
    "via": "cursor-hook",
    "workspace": workspace,
}
if conv:
    record["conversationId"] = conv

try:
    with open(out_file, "a", encoding="utf-8") as f:
        f.write(json.dumps(record, ensure_ascii=False) + "\n")
except Exception:
    pass
PY

# beforeSubmitPrompt may return a permission decision. We don't modify behavior.
echo '{}'
exit 0
