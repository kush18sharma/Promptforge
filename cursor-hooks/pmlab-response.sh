#!/bin/bash
# PromptForge — Cursor response capture hook (afterAgentResponse).
# Appends the agent's response as a JSON line to ~/.pmlab/cursor-captures.jsonl
# and the Lab pairs it with the closest preceding prompt by timestamp.

set -u

OUT_DIR="$HOME/.pmlab"
OUT_FILE="$OUT_DIR/cursor-captures.jsonl"
DEBUG_FILE="$OUT_DIR/cursor-hook-response-debug-last.json"
mkdir -p "$OUT_DIR"

INPUT="$(cat || true)"

PMLAB_INPUT="$INPUT" PMLAB_OUT_FILE="$OUT_FILE" PMLAB_DEBUG_FILE="$DEBUG_FILE" python3 - <<'PY' || true
import os, json, time, hashlib

raw = os.environ.get("PMLAB_INPUT", "") or ""
out_file = os.environ.get("PMLAB_OUT_FILE", "")
debug_file = os.environ.get("PMLAB_DEBUG_FILE", "")

try:
    data = json.loads(raw) if raw.strip() else {}
except Exception:
    data = {"raw": raw[:2000]}

try:
    if debug_file:
        with open(debug_file, "w", encoding="utf-8") as f:
            json.dump({"kind": "afterAgentResponse", "ts": int(time.time()*1000), "data": data}, f, indent=2, ensure_ascii=False)
except Exception:
    pass

def find_value(d, keys, depth=0):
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

RESP_KEYS = (
    "response", "text", "content", "message", "output", "completion",
    "agent_response", "result", "assistant_response", "assistantResponse",
)
MODEL_KEYS = (
    "model", "model_id", "modelId", "modelName", "model_name",
    "selectedModel", "selected_model", "current_model", "currentModel",
    "composerModel", "agent_model", "agentModel",
)
CONV_KEYS = ("conversation_id", "conversationId", "thread_id", "threadId", "generation_id", "generationId")

response = find_value(data, RESP_KEYS)
if not response:
    raise SystemExit(0)

model = find_value(data, MODEL_KEYS) or "cursor-unknown"
conv = find_value(data, CONV_KEYS)

ts = int(time.time() * 1000)
out_tokens = max(1, (len(response.strip()) + 3) // 4)
cap_id = "cursor_resp_" + hashlib.sha1((response[:200] + str(ts // 1000)).encode("utf-8")).hexdigest()[:10]

record = {
    "id": cap_id,
    "source": "Cursor",
    "model": model,
    "kind": "response",
    "response": response,
    "ts": ts,
    "outputTokens": out_tokens,
    "via": "cursor-hook-response",
}
if conv:
    record["conversationId"] = conv

try:
    with open(out_file, "a", encoding="utf-8") as f:
        f.write(json.dumps(record, ensure_ascii=False) + "\n")
except Exception:
    pass
PY

echo '{}'
exit 0
