/* PromptForge — bridge content script.
   Runs on the lab pages (index.html / quick-capture.html) and pipes captures
   from chrome.storage to the page via window.postMessage. Also triggers
   on-demand polling of the local Cursor capture server. */
(function () {
  function push(payload) {
    window.postMessage({ source: 'pmlab-extension', ...payload }, '*');
  }

  async function sendAll() {
    try {
      const { captures = [] } = await chrome.storage.local.get('captures');
      push({ type: 'captures', captures });
    } catch (e) {
      console.warn('[PromptForge bridge] failed to load captures:', e);
    }
  }

  async function sendCursorStatus() {
    try {
      const resp = await chrome.runtime.sendMessage({ type: 'GET_CURSOR_STATUS' });
      if (resp && resp.status) push({ type: 'cursor-status', status: resp.status });
    } catch (_) {}
  }

  async function pollNow(reason) {
    try {
      const r = await chrome.runtime.sendMessage({ type: 'POLL_CURSOR_NOW', reason });
      if (r) push({ type: 'cursor-poll-result', result: r });
    } catch (_) {}
  }

  // 1) On load, send everything + ask for status + trigger a fresh poll.
  function onReady() {
    sendAll();
    sendCursorStatus();
    pollNow('lab-load');
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', onReady, { once: true });
  } else {
    onReady();
  }

  // 2) Forward background events into the page.
  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg) return;
    if (msg.type === 'NEW_CAPTURE') {
      push({ type: 'capture', capture: msg.capture });
    } else if (msg.type === 'CURSOR_SERVER_STATUS') {
      push({ type: 'cursor-status', status: msg.status });
    }
  });

  // 3) Let the page request a refresh, save a manual capture, clear all,
  //    poll Cursor server now, or ask for the latest status.
  window.addEventListener('message', async (ev) => {
    const d = ev.data;
    if (!d || d.source !== 'pmlab-page') return;
    if (d.type === 'PMLAB_REQUEST_CAPTURES') {
      await sendAll();
    } else if (d.type === 'PMLAB_CLEAR_CAPTURES') {
      try { await chrome.runtime.sendMessage({ type: 'CLEAR_CAPTURES' }); } catch (_) {}
    } else if (d.type === 'PMLAB_SAVE_CAPTURE' && d.capture) {
      try {
        await chrome.runtime.sendMessage({ type: 'MANUAL_CAPTURE', capture: d.capture });
        push({ type: 'capture', capture: d.capture });
      } catch (e) { console.warn('[PromptForge bridge] save failed:', e); }
    } else if (d.type === 'PMLAB_POLL_CURSOR_NOW') {
      pollNow(d.reason || 'page-request');
    } else if (d.type === 'PMLAB_GET_CURSOR_STATUS') {
      sendCursorStatus();
    } else if (d.type === 'PMLAB_RESET_CURSOR') {
      try { await chrome.runtime.sendMessage({ type: 'RESET_CURSOR_CURSOR' }); } catch (_) {}
      pollNow('reset');
    } else if (d.type === 'PMLAB_SKIP_CURSOR_HISTORY') {
      try { await chrome.runtime.sendMessage({ type: 'SKIP_CURSOR_HISTORY' }); } catch (_) {}
    }
  });

  // 4) Surface a tiny marker so the lab can detect the extension.
  push({ type: 'hello', version: '1.1.0', cursorSync: true });
})();
