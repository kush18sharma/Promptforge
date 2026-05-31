# PromptForge

> Forge, run, and price every prompt — PromptOps + LLM tokenomics for product teams.

A local-first PromptOps and LLM-tokenomics workspace for PMs who use LLMs daily.

It captures every prompt you run — across **ChatGPT, Claude, Gemini, Perplexity, Cursor, and Mac apps** — then turns that stream into a measurement, library, and decision-support system:

- **Auto-builds your prompt library** from real usage (versioned, tagged, searchable).
- **Tracks tokens and cost** per prompt, per model, per use case.
- **Compares prompts and models** with real metrics — not gut feel.
- **Auto-suggests Golden examples** for regression testing.
- **Generates stakeholder-ready impact reports** with hours saved, value, and ROI.

Everything runs in your browser. Captures live in `localStorage` and `chrome.storage.local`. Nothing leaves your machine.

---

## Capture sources at a glance

| Source | Mechanism | Capture quality |
|---|---|---|
| ChatGPT web (`chatgpt.com`) | Browser extension (DOM observer) | Automatic, full prompt + response, **live model picker** |
| Claude web (`claude.ai`) | Browser extension | Automatic, full prompt + response, **live model picker** |
| Gemini web (`gemini.google.com`) | Browser extension | Automatic, full prompt + response, **live model picker** |
| Perplexity web | Browser extension | Automatic, prompt + answer |
| Cursor chat | Cursor hooks + local capture server | **Automatic, real-time** — prompts + responses + actual model |
| ChatGPT / Claude / Gemini **Mac apps** | Quick Capture (⌘⇧L hotkey via macOS Shortcuts) | One-keystroke, paste-driven |
| API / CLI / Codex | Quick Capture | One-keystroke |

> **Why no automatic Mac-app capture?** Native AI apps are sandboxed and use TLS-pinned APIs. Reliable capture would need a system-wide proxy with cert injection or the macOS Accessibility API — both are invasive and fragile. The Quick Capture hotkey is the pragmatic middle ground: one keystroke per turn, works everywhere including the terminal.

> **Model fidelity.** The Lab now records whatever model your picker says is active (GPT-5.5, Claude Sonnet 4.5, Gemini 2.5 Pro, etc.) by reading the live label in the UI and slugifying it. Cursor's hooks pass the model through their payload, so we use it directly. If a future model isn't in the catalog yet, the Lab falls back to a family-level placeholder so cost math still works.

---

## Setup

### 1. Open the Lab

Double-click `index.html`. The Lab opens in your default browser at a `file://` URL. Pin the tab.

### 2. Install the browser extension (for web AI tools)

This makes every prompt in ChatGPT / Claude / Gemini / Perplexity flow into the Lab automatically.

1. Open `chrome://extensions` (also works in Edge, Brave, Arc — anything Chromium).
2. Enable **Developer mode** (top right).
3. Click **Load unpacked** and select the `promptforge/extension/` folder.
4. Click **Details** on the new extension and turn on **Allow access to file URLs** (needed so the extension can pipe captures into your local `index.html`).
5. Open ChatGPT / Claude / Gemini and send a prompt. The extension badge will show a count.
6. Open the Lab. New captures land in the **Captures** view in real time.

### 3. Install Cursor hooks (for Cursor chat capture)

```bash
cd promptforge/cursor-hooks
./install.sh
```

This single command does **three** things:

1. Installs two hooks into `~/.cursor/hooks/`:
   - `beforeSubmitPrompt` → captures every prompt you submit
   - `afterAgentResponse` → captures every agent response
   It merges entries into `~/.cursor/hooks.json` (existing hooks preserved).
2. Loads a **launchd agent** (`com.pmlab.server`) that runs a tiny Python HTTP server on `127.0.0.1:8765` exposing the JSONL file. The agent auto-restarts on crash and re-starts at every login.
3. Touches `~/.pmlab/cursor-captures.jsonl` so it exists from the start.

After install:

- Restart Cursor (or **Reload Hooks** in Cursor settings).
- Reload the browser extension at `chrome://extensions` so it picks up the new `127.0.0.1:8765` host permission.
- That's it. Every prompt you send in Cursor now flows into the Lab **automatically** — within ~30 s in the background, or instantly when the Captures view is focused (it triggers an immediate poll on view-open + has a **Sync now** button + a green **Cursor live sync: on · last poll Xs ago** chip).

**No clipboard. No file picker. No `sync-now.sh`.** Those manual options still exist in the Captures view as a fallback if you ever need them.

Other useful commands:

```bash
~/Cursor/promptforge/cursor-hooks/status-server.sh   # is the server running? how many captures?
~/Cursor/promptforge/cursor-hooks/stop-server.sh     # uninstall the launchd agent
~/Cursor/promptforge/cursor-hooks/start-server.sh    # (re)install + start the agent
tail -f ~/.pmlab/server.out.log                    # server logs
cat ~/.pmlab/cursor-hook-debug-last.json           # raw payload of the most recent hook call (helpful if model detection looks wrong)
```

### 4. Set up the Quick Capture hotkey (for Mac apps and anything else)

This binds **⌘⇧L** globally so you can capture a prompt + response from any app in one shortcut.

1. Open **Shortcuts.app** on macOS.
2. Click **+** to create a new shortcut. Name it `PromptForge — Quick Capture`.
3. Add the action **Run Shell Script** (search in the right sidebar). Paste:
   ```bash
   open -a "Google Chrome" "file:///Users/<you>/Cursor/promptforge/quick-capture.html"
   ```
   (Swap `Google Chrome` for `Brave Browser`, `Microsoft Edge`, or `Arc` if that's where your extension is installed. Drop the `-a "..."` to use your default browser.)
4. In the shortcut details pane (right side), set **Run with** to **⌘⇧L**.
5. Press **⌘⇧L** from anywhere. The Quick Capture window opens, the clipboard is auto-pasted into the prompt field, you paste the response, and hit **Save**.

> **Don't use the "Open URLs" action with a `file://` path** — Shortcuts is sandboxed and you'll get `OSStatus error -54` (permission denied). Either use **Run Shell Script** as above, or use **Open File** and pick `quick-capture.html` through the file picker, which grants the shortcut access to it.

Quick Capture writes through the browser extension if it's installed (instant sync). If not, it queues into `localStorage` and drains into the Lab the next time you open `index.html`.

> Tip: in **Claude desktop**, **ChatGPT Mac**, etc., select the prompt and response, copy, then hit ⌘⇧L. The Quick Capture window pastes for you.

---

## Using the Lab

| View | What it's for |
|---|---|
| **Dashboard** | KPIs (runs, tokens, cost, quality), time saved, top use cases, recent activity. |
| **Captures** | Stream of auto-captured prompts. Filter by source/model/use case. Promote to Library or Golden dataset in one click. |
| **Playground** | Test prompts without code. Built-in Prompt Improver suggests how to upgrade weak prompts. Compare models side-by-side. |
| **Prompt Library** | Versioned, tagged prompts. Forking creates new versions. |
| **Experiments** | Run a base prompt across 2+ models. The Lab picks a winner by cost/quality ratio. |
| **Golden Datasets** | Best and worst examples. One-click regression test against current models. |
| **Skills Hub** | **49 skills** from [Dean Peters' Product Manager Skills](https://github.com/deanpeters/Product-Manager-Skills) (CC BY-NC-SA 4.0) — 21 components, 22 interactive advisors, 6 multi-week workflows — plus the Lab's own built-in templates. Filter by source/type/category, click *Use in Playground* to paste the full SKILL.md, or run `./skills-catalog/sync.sh` to refresh from upstream. |
| **Analytics** | Cost vs accuracy bubble chart, cost over time, quality by model, model recommendations per use case. |
| **Stakeholder Report** | One-click hours-saved / value / ROI report — copy as Markdown or print to PDF. |

---

## How auto-suggestions work

When a capture arrives, the Lab:

1. Estimates input/output tokens (chars / 4 heuristic — relative, not billing-grade).
2. Infers the **use case** from prompt keywords (PRD, user story, OKR, etc.).
3. Computes a **quality score** based on prompt structure (format hints, audience, constraints) and response shape.
4. Captures with quality ≥ 4.2 get flagged as **suggested Golden examples**.
5. Captures that look like reusable templates can be **promoted to the Library** (manually, or in bulk via the toolbar).

Use cases that show up repeatedly with high quality become **default recommendations per task** in Analytics → "Model recommendations by use case".

---

## File structure

```
promptforge/
├── index.html              ← the Lab (open this)
├── quick-capture.html      ← Quick Capture window (bound to ⌘⇧L)
├── README.md
├── extension/              ← browser extension (load unpacked)
│   ├── manifest.json
│   ├── background.js
│   ├── popup.html / popup.js / popup.css
│   ├── open-lab.html
│   └── content/
│       ├── site-config.js
│       ├── capture.js
│       └── lab-bridge.js
└── cursor-hooks/
    ├── hooks.json           ← reference; install.sh writes the real one
    ├── pmlab-capture.sh     ← beforeSubmitPrompt hook
    ├── pmlab-response.sh    ← afterAgentResponse hook
    ├── pmlab-server.py      ← localhost capture server
    ├── start-server.sh      ← install + start launchd agent
    ├── stop-server.sh       ← uninstall launchd agent
    ├── status-server.sh     ← quick health check
    ├── sync-now.sh          ← legacy manual import (fallback)
    └── install.sh           ← one-command setup: hooks + server
```

---

## Privacy & security

- **Local-first.** Captures live in `chrome.storage.local` (extension), `~/.pmlab/cursor-captures.jsonl` (Cursor), and `localStorage` (Lab). Nothing is sent to any server.
- **No keys, no APIs.** The Lab does not call any LLM API. Captures are exactly what you sent and received in your existing AI tools.
- **You can wipe everything**: extension popup → Clear; Lab → Settings → Reset all data; `rm -rf ~/.pmlab`.
- **The browser extension only runs** on the AI sites declared in `manifest.json` (ChatGPT / Claude / Gemini / Perplexity) and on the Lab pages. Inspect the source — every line is in this folder.

---

## Troubleshooting

**Captures aren't appearing in the Lab.**
- The extension needs **Allow access to file URLs** enabled (`chrome://extensions` → Details).
- Check the extension popup — if you see captures there but not in the Lab, refresh the Lab tab.
- Open DevTools on the Lab tab and look for `[PromptForge bridge]` warnings.

**The extension captured nothing on ChatGPT/Claude/Gemini.**
- Vendor DOM selectors occasionally change. Open `promptforge/extension/content/site-config.js` and update the selectors for the affected site, then reload the extension at `chrome://extensions`.

**Cursor hook isn't firing.**
- In Cursor: Settings → Hooks → check that `beforeSubmitPrompt: ./hooks/pmlab-capture.sh` and `afterAgentResponse: ./hooks/pmlab-response.sh` are listed and loaded.
- Verify the scripts are executable: `ls -l ~/.cursor/hooks/`.
- Tail the output: `tail -f ~/.pmlab/cursor-captures.jsonl` and send a Cursor prompt.

**Cursor live sync chip says "off".**
- Run `~/Cursor/promptforge/cursor-hooks/status-server.sh` to see if the launchd agent is loaded and the server responds.
- If not, run `~/Cursor/promptforge/cursor-hooks/start-server.sh`.
- Reload the extension at `chrome://extensions` so it has permission to call `127.0.0.1:8765`.

**Wrong model is captured (e.g. GPT-5.5 showing as GPT-5).**
- For web chats: open DevTools on the chat page, run `window.__PMLAB_PROBE_MODEL__()` — that shows what the extension is reading from the model picker. If it returns nothing, vendor changed the DOM; update the selectors in `extension/content/site-config.js` and reload the extension.
- For Cursor: open `~/.pmlab/cursor-hook-debug-last.json` after sending a prompt. That file is the raw hook payload — find the field name Cursor uses for model, then add it to the `MODEL_KEYS` tuple in `pmlab-capture.sh` and `pmlab-response.sh` and re-run `install.sh`.

**Quick Capture says "No extension — using local fallback".**
- That's fine. Captures queue in `localStorage` and import automatically when you open the Lab. Install the extension if you want instant sync.

---

## Credits & attribution

The **Skills Hub** is powered by **[Dean Peters' Product Manager Skills](https://github.com/deanpeters/Product-Manager-Skills)** repo (49 battle-tested PM skills + 6 multi-skill workflows, version-pinned to v0.79). Dean is Principal Consultant & Trainer at Productside and the author of the [Vibe-PM Substack](https://deanpeters.substack.com/).

The catalog is licensed **[CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/)** — non-commercial use with attribution and share-alike. PromptForge mirrors the catalog locally for offline use; if you ship anything based on these skills, you must credit Dean Peters and link the upstream repo.

A snapshot of catalog metadata is bundled in [`skills-catalog/pm-skills-catalog.json`](skills-catalog/pm-skills-catalog.json). Full SKILL.md bodies are pulled into [`skills-catalog/skills/`](skills-catalog/skills) on demand via `./skills-catalog/sync.sh`. See [`skills-catalog/README.md`](skills-catalog/README.md) for details.

---

## What to upgrade next

- **Real API integration** behind a "BYO key" toggle so token counts are exact (tokenizer-based) and you can run prompts in the Playground against live models (would replace the deterministic mock in `mockGenerate()`).
- **Native macOS menu-bar app** that owns the ⌘⇧L hotkey, replaces the Shortcuts setup step, and can talk directly to the capture server.
- **Team mode**: opt-in cloud sync so a PM team shares the same captures, library, and golden datasets.
- **Slack / Notion export** for the Stakeholder Report.

Just tell me which to build next.
