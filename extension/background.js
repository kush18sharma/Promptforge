/* PromptForge — background service worker.
   Stores captures, updates the action badge, ferries messages to the lab,
   AND polls the local capture server (http://127.0.0.1:8765) so Cursor
   prompts/responses flow into the Lab in real time. */

const KEY = 'captures';
const CURSOR_TS_KEY = 'cursor_last_ts';
const CURSOR_STATUS_KEY = 'cursor_server_status';
const SERVER_URL = 'http://127.0.0.1:8765';
const POLL_ALARM = 'pmlab-cursor-poll';

async function getCaptures() {
  const { [KEY]: caps = [] } = await chrome.storage.local.get(KEY);
  return caps;
}
async function setCaptures(caps) {
  await chrome.storage.local.set({ [KEY]: caps });
  updateBadge(caps.length);
}
function updateBadge(n) {
  chrome.action.setBadgeBackgroundColor({ color: '#7c5cff' });
  chrome.action.setBadgeText({ text: n > 0 ? String(n > 999 ? '999+' : n) : '' });
}

async function broadcastToLabTabs(payload) {
  try {
    const tabs = await chrome.tabs.query({
      url: ['file:///*/promptforge/*', 'https://*/promptforge/*'],
    });
    tabs.forEach((t) => {
      chrome.tabs.sendMessage(t.id, payload).catch(() => {});
    });
  } catch (_) {}
}

async function addCapture(cap) {
  const caps = await getCaptures();
  if (caps.find((c) => c.id === cap.id)) return false;
  caps.push(cap);
  if (caps.length > 2000) caps.splice(0, caps.length - 2000);
  await setCaptures(caps);
  await broadcastToLabTabs({ type: 'NEW_CAPTURE', capture: cap });
  return true;
}

/* Content scripts now write captures directly to chrome.storage.local — listen
   to those changes and broadcast any new captures to open Lab tabs and update
   the action badge. This works even if the SW was asleep at write time. */
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes[KEY]) return;
  const oldCaps = Array.isArray(changes[KEY].oldValue) ? changes[KEY].oldValue : [];
  const newCaps = Array.isArray(changes[KEY].newValue) ? changes[KEY].newValue : [];
  if (newCaps.length === 0) return;
  updateBadge(newCaps.length);
  const oldIds = new Set(oldCaps.map((c) => c && c.id));
  const fresh = newCaps.filter((c) => c && !oldIds.has(c.id));
  fresh.forEach((cap) => {
    broadcastToLabTabs({ type: 'NEW_CAPTURE', capture: cap });
  });
});

/* ───── Cursor live sync — poll the local server ─────────────────────── */

async function setCursorStatus(status) {
  // status: { ok, lastPollMs, lastError?, ingestedCount? }
  await chrome.storage.local.set({ [CURSOR_STATUS_KEY]: status });
  await broadcastToLabTabs({ type: 'CURSOR_SERVER_STATUS', status });
}

async function pollCursorServer({ reason = 'alarm' } = {}) {
  let lastTs = 0;
  try {
    const { [CURSOR_TS_KEY]: ts = 0 } = await chrome.storage.local.get(CURSOR_TS_KEY);
    lastTs = Number(ts) || 0;
  } catch (_) {}

  const url = `${SERVER_URL}/captures?since=${encodeURIComponent(lastTs)}`;
  let resp, data;
  try {
    resp = await fetch(url, { method: 'GET', cache: 'no-store' });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    data = await resp.json();
  } catch (e) {
    await setCursorStatus({
      ok: false,
      lastPollMs: Date.now(),
      lastError: String(e && e.message ? e.message : e),
      reason,
    });
    return { ok: false, error: e };
  }

  const list = Array.isArray(data?.captures) ? data.captures : [];
  let ingested = 0;
  let maxTs = lastTs;

  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const ts = Number(raw.ts) || Date.now();
    if (ts > maxTs) maxTs = ts;
    // Normalise into our capture shape. The Lab's ingestCapture handles
    // pairing prompt-only / response-only Cursor records by timestamp.
    const cap = {
      id: raw.id || `cursor_${ts}_${Math.random().toString(16).slice(2, 8)}`,
      source: raw.source || 'Cursor',
      model: raw.model || 'cursor-composer',
      prompt: raw.prompt || '',
      response: raw.response || '',
      ts,
      inputTokens: raw.inputTokens,
      outputTokens: raw.outputTokens,
      via: raw.via || 'cursor-hook',
      workspace: raw.workspace,
    };
    const added = await addCapture(cap);
    if (added) ingested += 1;
  }

  if (maxTs > lastTs) {
    await chrome.storage.local.set({ [CURSOR_TS_KEY]: maxTs });
  }

  await setCursorStatus({
    ok: true,
    lastPollMs: Date.now(),
    ingestedCount: ingested,
    serverTime: data?.serverTime,
    reason,
  });

  return { ok: true, ingested };
}

function ensurePollAlarm() {
  // 0.5 min ≈ 30s is the practical floor for MV3 alarms.
  chrome.alarms.get(POLL_ALARM, (existing) => {
    if (!existing) {
      chrome.alarms.create(POLL_ALARM, { periodInMinutes: 0.5, delayInMinutes: 0 });
    }
  });
}

chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === POLL_ALARM) pollCursorServer({ reason: 'alarm' });
});

/* ───── Lifecycle ────────────────────────────────────────────────────── */

chrome.runtime.onInstalled.addListener(async () => {
  const caps = await getCaptures();
  updateBadge(caps.length);
  ensurePollAlarm();
  pollCursorServer({ reason: 'install' });
});

chrome.runtime.onStartup.addListener(async () => {
  const caps = await getCaptures();
  updateBadge(caps.length);
  ensurePollAlarm();
  pollCursorServer({ reason: 'startup' });
});

/* ───── Message bus ──────────────────────────────────────────────────── */

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      if (!msg || typeof msg !== 'object') { sendResponse({ ok: false }); return; }
      if (msg.type === 'NEW_CAPTURE') {
        await addCapture(msg.capture);
        sendResponse({ ok: true });
      } else if (msg.type === 'NEW_CAPTURE_BROADCAST') {
        // Capture was already written to storage by the content script — just nudge open Lab tabs.
        if (msg.capture) await broadcastToLabTabs({ type: 'NEW_CAPTURE', capture: msg.capture });
        sendResponse({ ok: true });
      } else if (msg.type === 'GET_ALL_CAPTURES') {
        sendResponse({ captures: await getCaptures() });
      } else if (msg.type === 'CLEAR_CAPTURES') {
        await setCaptures([]);
        sendResponse({ ok: true });
      } else if (msg.type === 'OPEN_LAB') {
        const url = msg.url || 'https://github.com/kushagras/pm-ai-lab';
        chrome.tabs.create({ url });
        sendResponse({ ok: true });
      } else if (msg.type === 'MANUAL_CAPTURE') {
        await addCapture(msg.capture);
        sendResponse({ ok: true });
      } else if (msg.type === 'POLL_CURSOR_NOW') {
        const r = await pollCursorServer({ reason: msg.reason || 'manual' });
        sendResponse(r);
      } else if (msg.type === 'GET_CURSOR_STATUS') {
        const { [CURSOR_STATUS_KEY]: status = null } = await chrome.storage.local.get(
          CURSOR_STATUS_KEY,
        );
        sendResponse({ status });
      } else if (msg.type === 'RESET_CURSOR_CURSOR') {
        // Re-import every record on next poll.
        await chrome.storage.local.set({ [CURSOR_TS_KEY]: 0 });
        sendResponse({ ok: true });
      } else if (msg.type === 'SKIP_CURSOR_HISTORY') {
        // Bump the checkpoint to NOW so historical Cursor/Codex captures
        // sitting in ~/.pmlab/*.jsonl don't re-flow into a freshly-reset
        // Lab. Future captures (ts > now) still come through normally.
        await chrome.storage.local.set({ [CURSOR_TS_KEY]: Date.now() });
        sendResponse({ ok: true });
      }
    } catch (e) {
      sendResponse({ ok: false, error: String(e) });
    }
  })();
  return true; // keep channel open
});
