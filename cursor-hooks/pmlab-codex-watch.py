#!/usr/bin/env python3
"""
PromptForge — Codex Desktop capture watcher.

Watches ~/.codex/sessions/**/*.jsonl rollout files written by the Codex
Desktop / Codex CLI and appends paired prompt/response records to
~/.pmlab/codex-captures.jsonl, in the same shape as our Cursor captures.

The local capture server (pmlab-server.py) reads BOTH files and exposes them
on a single /captures endpoint, so the browser extension and Lab need no
changes to consume Codex captures.

State file at ~/.pmlab/codex-watcher-state.json tracks per-rollout file
position so we never re-emit the same turn twice across restarts.

Bind: filesystem only — never opens a network socket.
Zero deps — pure stdlib so it runs on macOS out of the box.
"""

import glob
import hashlib
import json
import os
import re
import sys
import time
from datetime import datetime, timezone

CODEX_SESSIONS = os.path.expanduser("~/.codex/sessions")
OUT_DIR = os.path.expanduser("~/.pmlab")
OUT_FILE = os.path.join(OUT_DIR, "codex-captures.jsonl")
STATE_FILE = os.path.join(OUT_DIR, "codex-watcher-state.json")
LOG_FILE = os.path.join(OUT_DIR, "codex-watcher.log")

POLL_SECONDS = 2.5
# Cap how many historical days we scan on the very first run — without
# a cap we'd blast in months of old captures the first time the watcher
# starts. Set to 0 to backfill nothing (live only). 7 days is a sensible
# default for "recent work I might still review".
BACKFILL_DAYS = int(os.environ.get("PMLAB_CODEX_BACKFILL_DAYS", "7"))


def log(msg):
    line = f"[{time.strftime('%H:%M:%S')}] {msg}\n"
    sys.stderr.write(line)
    try:
        with open(LOG_FILE, "a", encoding="utf-8") as f:
            f.write(line)
    except Exception:
        pass


def load_state():
    if not os.path.exists(STATE_FILE):
        return {"files": {}, "first_run_at": None}
    try:
        with open(STATE_FILE, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {"files": {}, "first_run_at": None}


def save_state(state):
    try:
        tmp = STATE_FILE + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(state, f, indent=2)
        os.replace(tmp, STATE_FILE)
    except Exception as e:
        log(f"save_state error: {e}")


def parse_iso_ms(s):
    """Parse an ISO-8601 timestamp string (with optional Z) to ms since epoch."""
    if not s:
        return int(time.time() * 1000)
    try:
        # Python's fromisoformat handles +00:00 but not the trailing Z.
        if s.endswith("Z"):
            s = s[:-1] + "+00:00"
        dt = datetime.fromisoformat(s)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return int(dt.timestamp() * 1000)
    except Exception:
        return int(time.time() * 1000)


def estimate_tokens(text):
    if not text:
        return 0
    return max(1, (len(text.strip()) + 3) // 4)


def deep_find(d, keys, depth=0):
    """Best-effort search for the first non-empty string under any of `keys`."""
    if depth > 8 or d is None:
        return ""
    if isinstance(d, dict):
        for k in keys:
            v = d.get(k)
            if isinstance(v, str) and v.strip():
                return v.strip()
        for v in d.values():
            r = deep_find(v, keys, depth + 1)
            if r:
                return r
    elif isinstance(d, list):
        for v in d:
            r = deep_find(v, keys, depth + 1)
            if r:
                return r
    return ""


def list_rollouts(min_mtime=None):
    """Return all rollout files newer than min_mtime, oldest first."""
    pattern = os.path.join(CODEX_SESSIONS, "**", "rollout-*.jsonl")
    files = glob.glob(pattern, recursive=True)
    if min_mtime is not None:
        files = [p for p in files if os.path.getmtime(p) >= min_mtime]
    files.sort(key=lambda p: os.path.getmtime(p))
    return files


def make_capture_id(prompt, ts_ms, turn_id):
    base = f"{prompt[:200]}|{turn_id or ''}|{ts_ms // 1000}"
    return "codex_" + hashlib.sha1(base.encode("utf-8")).hexdigest()[:12]


def emit_capture(record, dedup_ids):
    """Append a capture record to OUT_FILE if its id isn't already on disk."""
    if record["id"] in dedup_ids:
        return False
    try:
        with open(OUT_FILE, "a", encoding="utf-8") as f:
            f.write(json.dumps(record, ensure_ascii=False) + "\n")
        dedup_ids.add(record["id"])
        return True
    except Exception as e:
        log(f"emit_capture error: {e}")
        return False


def load_existing_ids():
    """Pre-load already-written capture ids so a restarted watcher never
    re-emits historical captures even if state got corrupted."""
    ids = set()
    if not os.path.exists(OUT_FILE):
        return ids
    try:
        with open(OUT_FILE, "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                try:
                    d = json.loads(line)
                    if isinstance(d, dict) and d.get("id"):
                        ids.add(d["id"])
                except Exception:
                    continue
    except Exception as e:
        log(f"load_existing_ids: {e}")
    return ids


def process_file(path, file_state, dedup_ids):
    """Read NEW bytes from `path` (since file_state['position']) and emit any
    completed user/assistant turn pairs. Stateful turn tracking is kept inside
    file_state so streaming agent messages aren't double-emitted."""
    try:
        size = os.path.getsize(path)
    except OSError:
        return 0
    pos = int(file_state.get("position", 0))
    # If the file shrank (rotated / truncated), restart from the beginning.
    if pos > size:
        pos = 0
        file_state["pending_user"] = {}
        file_state["last_model"] = ""

    if size == pos:
        return 0

    pending = file_state.setdefault("pending_user", {})
    last_model = file_state.get("last_model", "")
    last_token_usage = file_state.get("last_token_usage")
    session_meta = file_state.get("session_meta", {})
    current_turn_id = file_state.get("current_turn_id")
    emitted = 0

    try:
        with open(path, "r", encoding="utf-8") as f:
            f.seek(pos)
            # Read remaining content. JSONL is one record per line, so we
            # process complete lines only and leave any partial trailing
            # bytes for the next poll.
            buf = f.read()
            new_pos = pos + len(buf.encode("utf-8")) if False else f.tell()
    except Exception as e:
        log(f"read {path}: {e}")
        return 0

    if not buf:
        return 0

    # Process line-by-line, but if the final line is incomplete (no trailing
    # newline) leave it for next poll.
    last_newline = buf.rfind("\n")
    if last_newline < 0:
        # No complete line yet — wait for more data.
        return 0
    parsable = buf[: last_newline + 1]
    leftover_bytes = len(buf[last_newline + 1 :].encode("utf-8"))
    consumed_pos = new_pos - leftover_bytes

    for raw_line in parsable.split("\n"):
        line = raw_line.strip()
        if not line:
            continue
        try:
            d = json.loads(line)
        except Exception:
            continue
        if not isinstance(d, dict):
            continue

        typ = d.get("type")
        payload = d.get("payload") if isinstance(d.get("payload"), dict) else {}
        ts_ms = parse_iso_ms(d.get("timestamp", ""))

        # Track the most-recently-seen model anywhere in the rollout.
        m = deep_find(d, ("model",))
        if m and 1 < len(m) < 80 and not m.startswith("{"):
            last_model = m

        if typ == "session_meta":
            session_meta = {
                "id": payload.get("id"),
                "cwd": payload.get("cwd"),
                "originator": payload.get("originator"),
                "cli_version": payload.get("cli_version"),
                "source": payload.get("source"),
                "model_provider": payload.get("model_provider"),
            }
        elif typ == "event_msg":
            ptyp = payload.get("type")
            if ptyp == "task_started":
                current_turn_id = payload.get("turn_id")
            elif ptyp == "user_message":
                tid = current_turn_id or f"auto_{ts_ms}"
                msg = payload.get("message", "") or ""
                if msg.strip():
                    pending[tid] = {"message": msg, "ts": ts_ms}
            elif ptyp == "token_count":
                last_token_usage = payload.get("info", {}).get("last_token_usage")
            elif ptyp == "task_complete":
                tid = payload.get("turn_id")
                user_rec = pending.pop(tid, None) if tid else None
                # If we didn't have a tid match, fall back to the most-recent
                # pending user message — small risk of mispairing but better
                # than dropping the response entirely.
                if not user_rec and pending:
                    last_tid = list(pending.keys())[-1]
                    user_rec = pending.pop(last_tid, None)
                agent_text = (payload.get("last_agent_message") or "").strip()
                if user_rec and agent_text:
                    prompt = user_rec["message"].strip()
                    in_tokens = (last_token_usage or {}).get("input_tokens") or estimate_tokens(prompt)
                    out_tokens = (last_token_usage or {}).get("output_tokens") or estimate_tokens(agent_text)
                    cap_id = make_capture_id(prompt, user_rec["ts"], tid)
                    record = {
                        "id": cap_id,
                        "source": "Codex",
                        "model": last_model or "gpt-unknown",
                        "prompt": prompt,
                        "response": agent_text,
                        "ts": user_rec["ts"],
                        "responseTs": ts_ms,
                        "inputTokens": int(in_tokens),
                        "outputTokens": int(out_tokens),
                        "via": "codex-watcher",
                        "workspace": (session_meta or {}).get("cwd"),
                        "conversationId": tid or (session_meta or {}).get("id"),
                        "originator": (session_meta or {}).get("originator"),
                        "rolloutFile": os.path.basename(path),
                    }
                    if emit_capture(record, dedup_ids):
                        emitted += 1
                # token_count is per-turn — clear it after consumption.
                last_token_usage = None

    # Persist state for the next poll.
    file_state["position"] = consumed_pos
    file_state["pending_user"] = pending
    file_state["last_model"] = last_model
    file_state["last_token_usage"] = last_token_usage
    file_state["session_meta"] = session_meta
    file_state["current_turn_id"] = current_turn_id
    return emitted


def initial_seed(state):
    """On very first run, seed file positions at end-of-file for older rollouts
    so we DON'T flood with weeks of historical captures, while still capturing
    anything from the last BACKFILL_DAYS days."""
    if state.get("first_run_at"):
        return
    now = time.time()
    cutoff = now - BACKFILL_DAYS * 86400
    seeded = 0
    for path in list_rollouts(min_mtime=None):
        if path in state["files"]:
            continue
        if BACKFILL_DAYS <= 0 or os.path.getmtime(path) < cutoff:
            # Mark as fully consumed (skip historical content entirely).
            try:
                state["files"][path] = {"position": os.path.getsize(path)}
                seeded += 1
            except Exception:
                pass
    state["first_run_at"] = int(now * 1000)
    log(f"initial seed: skipped {seeded} historical rollout(s) older than {BACKFILL_DAYS}d")


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    if not os.path.exists(OUT_FILE):
        open(OUT_FILE, "a").close()
    if not os.path.isdir(CODEX_SESSIONS):
        log(f"Codex sessions dir not found at {CODEX_SESSIONS} — exiting.")
        return

    state = load_state()
    initial_seed(state)
    dedup_ids = load_existing_ids()
    log(f"watching {CODEX_SESSIONS}, output → {OUT_FILE} (seen={len(dedup_ids)} captures)")

    while True:
        try:
            for path in list_rollouts():
                fs = state["files"].setdefault(path, {"position": 0})
                emitted = process_file(path, fs, dedup_ids)
                if emitted:
                    log(f"+{emitted} from {os.path.basename(path)}")
            save_state(state)
        except KeyboardInterrupt:
            log("shutdown")
            return
        except Exception as e:
            log(f"loop error: {e}")
        time.sleep(POLL_SECONDS)


if __name__ == "__main__":
    main()
