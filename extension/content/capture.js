/* PromptForge — capture content script (v1.4.4).
   Watches the chat DOM for new turns and writes captures DIRECTLY to
   chrome.storage.local (bypassing the SW message bus so MV3 throttling can't
   drop captures). Re-attaches its MutationObserver on SPA route changes and
   runs a periodic safety-net rescan in case a vendor refactors selectors.

   Exposes:
     window.__PMLAB_DIAG__()    -> snapshot of what the extension currently sees
     window.__PMLAB_FORCE__()   -> scan the page and capture every visible turn pair
*/
(function () {
  const cfg = window.__PMLAB_CFG__;
  if (!cfg) {
    window.__PMLAB_DIAG__ = () => ({ ok: false, reason: 'no config for ' + location.hostname });
    return;
  }

  const SETTLE_MS = 1500;
  const SAFETY_NET_MS = 5000; // periodic rescan interval
  const seen = new Set();
  let pendingUser = null;
  const pendingAssistants = new Map();
  let lastCaptureTs = 0;
  let lastError = null;
  let captureCount = 0;
  let autoDiscoveryUsed = false;
  let lastModelDetect = { model: '', raw: '', via: '' };
  let activeObserver = null;
  let observerRoot = null;
  let lastUrl = location.href;
  let safetyNetTimer = null;
  // Most recent model identifier captured by net-probe.js from the actual
  // API response (ground truth — survives any vendor UI refactor).
  let lastNetModel = { slug: '', defaultSlug: '', via: '', url: '', ts: 0 };
  // Set true when net-probe.js (page world) posts an 'installed' handshake.
  // Content scripts can't see page-world globals, so we use postMessage.
  let netProbeInstalled = false;

  /* ───── small on-page indicator ─────────────────────────────────────── */

  let pill = null;
  function ensurePill() {
    if (pill || document.querySelector('#__pmlab_pill__')) return;
    pill = document.createElement('div');
    pill.id = '__pmlab_pill__';
    pill.textContent = 'PMLAB · loading';
    Object.assign(pill.style, {
      position: 'fixed', bottom: '14px', right: '14px', zIndex: 2147483647,
      background: 'rgba(15,15,28,.92)', color: '#e7e9ff',
      font: '600 11px/1 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif',
      padding: '7px 10px', borderRadius: '999px',
      border: '1px solid rgba(124,92,255,.45)',
      boxShadow: '0 6px 18px rgba(0,0,0,.35)',
      letterSpacing: '.02em', cursor: 'pointer', userSelect: 'none',
      transition: 'opacity .2s ease, transform .2s ease',
      opacity: '0.92',
    });
    pill.title = 'PromptForge capture is active on this page.\nClick to dismiss for this tab.';
    pill.onclick = () => { pill.remove(); pill = null; };
    const attach = () => (document.body || document.documentElement).appendChild(pill);
    if (document.body) attach(); else document.addEventListener('DOMContentLoaded', attach, { once: true });
    setPill('ready');
  }

  function setPill(state, extra) {
    if (!pill) return;
    const text = state === 'ready' ? `PMLAB · watching ${cfg.source}` :
                 state === 'flash' ? `PMLAB · captured · ${captureCount}` :
                 state === 'force' ? `PMLAB · force scan · ${extra}` :
                 `PMLAB · ${state}`;
    pill.textContent = text;
    pill.style.borderColor = state === 'flash' ? 'rgba(52,211,153,.7)' : 'rgba(124,92,255,.45)';
    if (state === 'flash') {
      pill.style.transform = 'scale(1.04)';
      setTimeout(() => { if (pill) pill.style.transform = 'scale(1)'; }, 220);
      setTimeout(() => { if (pill) setPill('ready'); }, 2200);
    }
  }

  /* ───── network model probe ────────────────────────────────────────── */
  /* Inject net-probe.js into the PAGE world (content scripts can't wrap
     window.fetch in the page world from the isolated world). The probe
     posts back the model_slug from the vendor's actual API response —
     the only source of truth that doesn't drift when the UI changes. */
  function injectNetProbe() {
    try {
      if (document.getElementById('__pmlab_net_probe__')) return;
      if (!chrome || !chrome.runtime || !chrome.runtime.getURL) return;
      const s = document.createElement('script');
      s.id = '__pmlab_net_probe__';
      s.src = chrome.runtime.getURL('content/net-probe.js');
      s.async = false;
      s.onload = () => { try { s.remove(); } catch (_) {} };
      (document.head || document.documentElement).appendChild(s);
    } catch (e) {
      lastError = 'inject net-probe: ' + (e && e.message || e);
    }
  }

  /* Listen for the probe's findings. We accept the FIRST model_slug per
     network request and remember the most recent one — capture.js uses
     this as the highest-priority signal in safeDetectModel(). */
  window.addEventListener('message', (e) => {
    try {
      const d = e && e.data;
      if (!d || d.source !== 'PMLAB_NET_PROBE') return;
      if (e.source !== window) return; // only same-window messages
      if (d.kind === 'installed') { netProbeInstalled = true; return; }
      if (!d.model_slug) return;
      netProbeInstalled = true; // implicit ack
      lastNetModel = {
        slug: String(d.model_slug).toLowerCase(),
        defaultSlug: String(d.default_model_slug || '').toLowerCase(),
        via: d.via || 'net',
        url: d.url || '',
        ts: d.ts || Date.now(),
      };
      // Expose for site-config detectModel() to read on next detection.
      window.__PMLAB_NET_MODEL__ = lastNetModel;
    } catch (_) {}
  }, false);

  /* ───── core helpers ───────────────────────────────────────────────── */

  function estTokens(s) { if (!s) return 0; return Math.max(1, Math.ceil(s.trim().length / 4)); }

  /* Skip accessibility / screen-reader / hidden elements. These typically
     contain a duplicate of the message text with prefixes like "You said:"
     and would otherwise be classified as a separate turn.
     IMPORTANT: an element with an *explicit* role attribute
     (data-message-author-role / data-message-role / data-role) is always a
     real turn, even if computed style says hidden — vendors sometimes
     toggle visibility briefly during streaming or virtualization. */
  function isHiddenOrA11y(el) {
    try {
      if (!el || el.nodeType !== 1) return false;
      const hasExplicitRole =
        (el.getAttribute && (el.getAttribute('data-message-author-role') ||
                              el.getAttribute('data-message-role') ||
                              el.getAttribute('data-role')));
      if (hasExplicitRole) return false; // never skip explicit-role nodes
      if (el.getAttribute && el.getAttribute('aria-hidden') === 'true') return true;
      const cls = (typeof el.className === 'string' ? el.className : '').toLowerCase();
      if (/\bsr-only\b|\bvisually-hidden\b|\bscreen-reader-only\b|\bsr-text\b|\b_a11y\b/.test(cls)) return true;
      // Only catch the classic a11y-only patterns. Don't reject on plain
      // visibility:hidden / display:none — those legitimately apply to real
      // turns during animation, virtualization, or pre-render layout.
      const cs = window.getComputedStyle(el);
      if (cs && cs.clip === 'rect(0px, 0px, 0px, 0px)') return true;
      if (cs && cs.position === 'absolute' && (cs.width === '1px' || cs.height === '1px')) return true;
    } catch (_) {}
    return false;
  }

  /* Strip common screen-reader prefixes Claude/others embed near messages. */
  function sanitizeTurnText(text) {
    if (!text) return '';
    let t = text;
    t = t.replace(/^\s*(you said:|user said:|human said:)\s*/i, '');
    return t.trim();
  }

  /* Reject a captured pair if the "response" is really just the prompt
     echoed back — narrow rules to avoid false positives on legitimate
     short replies or assistant restatements of the question.
     Specifically blocks ONLY:
       - response equals prompt
       - response starts with a screen-reader prefix
     Everything else is allowed through. */
  function looksLikePromptEcho(prompt, response) {
    if (!prompt || !response) return false;
    const p = prompt.trim();
    const r = response.trim();
    if (!r) return true;
    if (r === p) return true;
    if (/^(you said:|user said:|human said:)/i.test(r)) return true;
    return false;
  }

  function safeDetectModel() {
    try {
      const r = typeof cfg.detectModel === 'function' ? cfg.detectModel() : null;
      // Back-compat: older configs returned a plain string. Newer return {model, raw, via}.
      if (typeof r === 'string') { lastModelDetect = { model: r || cfg.defaultModel, raw: '', via: 'string-return' }; return lastModelDetect.model; }
      if (r && typeof r === 'object') {
        lastModelDetect = { model: r.model || cfg.defaultModel, raw: r.raw || '', via: r.via || '' };
        return lastModelDetect.model;
      }
      lastModelDetect = { model: cfg.defaultModel, raw: '', via: 'default' };
      return lastModelDetect.model;
    } catch (e) {
      lastError = 'detectModel: ' + (e && e.message || e);
      lastModelDetect = { model: cfg.defaultModel, raw: '', via: 'error' };
      return cfg.defaultModel;
    }
  }

  function getRole(el) {
    try {
      if (cfg.roleAttr) {
        const v = el.getAttribute(cfg.roleAttr);
        if (v === 'user' || v === 'assistant') return v;
      }
      if (typeof cfg.detectRole === 'function') {
        const r = cfg.detectRole(el);
        if (r) return r;
      }
    } catch (e) { lastError = 'getRole: ' + (e && e.message || e); }
    return null;
  }

  function turnId(text, role) {
    const base = role + '|' + (text || '').slice(0, 200);
    let h = 0;
    for (let i = 0; i < base.length; i++) {
      h = (h << 5) - h + base.charCodeAt(i);
      h |= 0;
    }
    return cfg.source.toLowerCase() + '_' + Math.abs(h).toString(36);
  }

  /* ───── persist directly to chrome.storage.local ───────────────────── */

  function pushCaptureToStorage(cap) {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get('captures', (data) => {
          if (chrome.runtime.lastError) {
            lastError = 'storage.get: ' + chrome.runtime.lastError.message;
            return resolve(false);
          }
          const caps = Array.isArray(data && data.captures) ? data.captures : [];
          if (caps.find((c) => c.id === cap.id)) return resolve(false);
          caps.push(cap);
          if (caps.length > 2000) caps.splice(0, caps.length - 2000);
          chrome.storage.local.set({ captures: caps }, () => {
            if (chrome.runtime.lastError) {
              lastError = 'storage.set: ' + chrome.runtime.lastError.message;
              return resolve(false);
            }
            try { chrome.runtime.sendMessage({ type: 'NEW_CAPTURE_BROADCAST', capture: cap }, () => void chrome.runtime.lastError); } catch (_) {}
            resolve(true);
          });
        });
      } catch (e) {
        lastError = 'storage exception: ' + (e && e.message || e);
        resolve(false);
      }
    });
  }

  async function captureTurn(promptRaw, responseRaw, modelGuess) {
    const prompt = sanitizeTurnText(promptRaw);
    const response = sanitizeTurnText(responseRaw);
    if (!prompt || !response) return false;
    // Reject obvious echoes (e.g. screen-reader copy of the user message
    // being misclassified as assistant output).
    if (looksLikePromptEcho(prompt, response)) {
      lastError = 'rejected: response looks like prompt echo';
      return false;
    }
    const id = turnId(prompt + '||' + response.slice(0, 80), 'pair');
    if (seen.has(id)) return false;
    seen.add(id);

    const inT = estTokens(prompt);
    const outT = estTokens(response);
    const model = modelGuess || safeDetectModel();

    const capture = {
      id, source: cfg.source, model, prompt, response,
      url: location.href, conversationId: location.pathname,
      inputTokens: inT, outputTokens: outT, ts: Date.now(),
      via: 'browser-extension',
      modelDetect: { ...lastModelDetect },
    };
    lastCaptureTs = capture.ts;

    const added = await pushCaptureToStorage(capture);
    if (added) {
      captureCount += 1;
      setPill('flash');
    }
    return added;
  }

  /* ───── live observer (auto-capture) ───────────────────────────────── */

  function watchAssistant(el) {
    if (pendingAssistants.has(el)) return;
    if (isHiddenOrA11y(el)) return;
    const tick = () => {
      const txt = sanitizeTurnText((cfg.messageText(el) || '').trim());
      const prev = pendingAssistants.get(el);
      if (prev && prev.lastText === txt && txt.length > 0) {
        if (pendingUser && pendingUser.text) {
          captureTurn(pendingUser.text, txt);
          pendingUser = null;
        }
        pendingAssistants.delete(el);
        return;
      }
      pendingAssistants.set(el, { lastText: txt, timer: setTimeout(tick, SETTLE_MS) });
    };
    pendingAssistants.set(el, { lastText: '', timer: setTimeout(tick, SETTLE_MS) });
  }

  function onTurnElement(el) {
    if (!el || el.nodeType !== 1) return;
    if (isHiddenOrA11y(el)) return;
    const role = getRole(el);
    if (!role) return;
    const text = sanitizeTurnText((cfg.messageText(el) || '').trim());
    if (!text) {
      if (role === 'assistant') return watchAssistant(el);
      return setTimeout(() => onTurnElement(el), 400);
    }
    if (role === 'user') { pendingUser = { el, text, ts: Date.now() }; return; }
    if (role === 'assistant') watchAssistant(el);
  }

  function listTurns() {
    try {
      const root = cfg.chatRoot();
      if (!root) return [];
      const out = [];
      const seenEls = new Set();
      let matches;
      try { matches = root.querySelectorAll(cfg.turnSelector); } catch (_) { matches = []; }
      matches.forEach((el) => {
        if (seenEls.has(el)) return;
        seenEls.add(el);
        if (isHiddenOrA11y(el)) return;
        const role = getRole(el);
        const text = sanitizeTurnText((cfg.messageText(el) || '').trim());
        if (role && text) out.push({ role, text, _el: el });
      });
      if (out.length === 0) {
        const fallback = autoDiscoverTurns(root);
        if (fallback.length) {
          autoDiscoveryUsed = true;
          return fallback;
        }
      }
      autoDiscoveryUsed = false;
      return out;
    } catch (e) {
      lastError = 'listTurns: ' + (e && e.message || e);
      return [];
    }
  }

  // Look for any node that looks like a chat turn even if the configured
  // selectors miss it. Conservative: skip a11y / hidden, require a strong
  // role signal, never default to "assistant" for ambiguous elements.
  function autoDiscoverTurns(root) {
    const candidates = [];
    let all;
    try { all = root.querySelectorAll('*'); } catch (_) { return []; }
    for (const el of all) {
      if (!el || el.nodeType !== 1) continue;
      if (isHiddenOrA11y(el)) continue;
      const tid = (el.getAttribute && (el.getAttribute('data-testid') || '')).toLowerCase();
      const cls = (typeof el.className === 'string' ? el.className : '').toLowerCase();
      const looksLikeMessage = /message|turn|response|prompt|userMessage|assistant/i.test(tid)
        || /message|user-message|assistant-message|claude-message|turn-/i.test(cls);
      if (!looksLikeMessage) continue;
      const text = sanitizeTurnText((el.innerText || el.textContent || '').trim());
      if (text.length < 12) continue;
      if (el.querySelector && el.querySelector('[data-testid*="message" i],[class*="message" i]')) continue;
      let role = null;
      if (tid.includes('user') || /user-message|userMessage/i.test(cls)) role = 'user';
      else if (tid.includes('assistant') || tid.includes('claude') || /assistant-message|claude-message|assistantMessage|claudeMessage/i.test(cls)) role = 'assistant';
      // Be conservative: only fall back to position-based "user" detection
      // (right-aligned bubbles). NEVER default to "assistant" — that's how
      // screen-reader spans of the user message previously got misclassified.
      if (!role) {
        try {
          const cs = window.getComputedStyle(el);
          if (cs && (cs.textAlign === 'right' || cs.alignSelf === 'flex-end' || cs.justifyContent === 'flex-end' || cs.marginLeft === 'auto')) role = 'user';
        } catch (_) {}
      }
      if (!role) continue;
      candidates.push({ role, text, _el: el });
    }
    return candidates;
  }

  async function reconcileVisible() {
    const turns = listTurns();
    let pendingU = null;
    let captured = 0;
    for (const t of turns) {
      if (t.role === 'user') pendingU = t;
      else if (t.role === 'assistant' && pendingU) {
        if (await captureTurn(pendingU.text, t.text)) captured += 1;
        pendingU = null;
      }
    }
    if (pendingU) pendingUser = pendingU;
    return captured;
  }

  /* ───── observer with SPA-route resilience ─────────────────────────── */

  function attachObserver() {
    if (activeObserver) { try { activeObserver.disconnect(); } catch (_) {} activeObserver = null; }
    const root = cfg.chatRoot() || document.body;
    observerRoot = root;
    const handler = (muts) => {
      for (const m of muts) {
        try {
          m.addedNodes.forEach((n) => {
            if (n.nodeType !== 1) return;
            try { if (n.matches && n.matches(cfg.turnSelector)) onTurnElement(n); } catch (_) {}
            try { if (n.querySelectorAll) n.querySelectorAll(cfg.turnSelector).forEach(onTurnElement); } catch (_) {}
          });
          if (m.type === 'characterData' || m.type === 'childList') {
            let p = m.target;
            while (p && p !== root) {
              try {
                if (p.nodeType === 1 && p.matches && p.matches(cfg.turnSelector) && getRole(p) === 'assistant') {
                  const state = pendingAssistants.get(p);
                  if (state) {
                    clearTimeout(state.timer);
                    state.lastText = (cfg.messageText(p) || '').trim();
                    state.timer = setTimeout(() => {
                      const txt = (cfg.messageText(p) || '').trim();
                      if (txt && state.lastText === txt) {
                        if (pendingUser && pendingUser.text) {
                          captureTurn(pendingUser.text, txt);
                          pendingUser = null;
                        }
                        pendingAssistants.delete(p);
                      } else { state.lastText = txt; }
                    }, SETTLE_MS);
                  } else { watchAssistant(p); }
                  break;
                }
              } catch (_) {}
              p = p.parentNode;
            }
          }
        } catch (e) { lastError = 'observer: ' + (e && e.message || e); }
      }
    };
    activeObserver = new MutationObserver(handler);
    activeObserver.observe(root, { childList: true, subtree: true, characterData: true });
    // Defense-in-depth: also observe document.body for SPAs (Claude/ChatGPT)
    // that replace the chat container wholesale on conversation switch. The
    // duplicate observation is cheap and ensures we still catch turns when the
    // primary root gets detached.
    if (root !== document.body && document.body) {
      try {
        const bodyObs = new MutationObserver(handler);
        bodyObs.observe(document.body, { childList: true, subtree: true });
        activeObserver._secondary = bodyObs;
      } catch (_) {}
    }
  }

  function startSafetyNet() {
    if (safetyNetTimer) clearInterval(safetyNetTimer);
    safetyNetTimer = setInterval(() => {
      // Re-attach if our root was detached (Claude replaces it on chat switch).
      try {
        if (!observerRoot || !document.contains(observerRoot)) attachObserver();
      } catch (_) {}
      // Detect SPA route changes (pushState/replaceState aren't observable
      // directly without monkey-patching; comparing URLs is the cheap path).
      if (location.href !== lastUrl) {
        lastUrl = location.href;
        seen.clear();
        pendingUser = null;
        pendingAssistants.clear();
        attachObserver();
      }
      // Periodic rescan as a last resort.
      reconcileVisible().catch(() => {});
    }, SAFETY_NET_MS);
  }

  function startObserving() {
    const root = cfg.chatRoot();
    if (!root && document.readyState !== 'complete') { setTimeout(startObserving, 500); return; }
    // Inject the network probe ASAP — it must be in place BEFORE the user
    // sends their next message so we catch the streaming response.
    injectNetProbe();
    ensurePill();
    reconcileVisible();
    attachObserver();
    startSafetyNet();
  }

  /* ───── diagnostics + force capture ─────────────────────────────────── */

  // Count how many elements each individual selector in cfg.turnSelector
  // actually matches *right now* — invaluable for remote debugging.
  function selectorHitCounts() {
    const sels = (cfg.turnSelector || '').split(',').map((s) => s.trim()).filter(Boolean);
    const result = [];
    for (const sel of sels) {
      try { result.push({ sel, n: document.querySelectorAll(sel).length }); }
      catch (e) { result.push({ sel, n: -1, err: String(e && e.message || e) }); }
    }
    return result;
  }

  // Distribution of role-attribute values present on the page right now,
  // mapped through detectRole so we can spot vendor role-name changes (e.g.
  // ChatGPT emitting "tool" or "model" instead of "assistant").
  function roleDistribution() {
    const counts = {};
    const mapped = { user: 0, assistant: 0, null: 0 };
    try {
      document.querySelectorAll('[data-message-author-role], [data-message-role], [data-role]').forEach((el) => {
        const raw =
          (el.getAttribute('data-message-author-role') || '') ||
          (el.getAttribute('data-message-role') || '') ||
          (el.getAttribute('data-role') || '');
        const k = raw || '(empty)';
        counts[k] = (counts[k] || 0) + 1;
        const r = getRole(el);
        mapped[r || 'null'] = (mapped[r || 'null'] || 0) + 1;
      });
    } catch (_) {}
    return { rawCounts: counts, mappedCounts: mapped };
  }

  function diagnose() {
    const turns = listTurns();
    const userTurns = turns.filter((t) => t.role === 'user');
    const asstTurns = turns.filter((t) => t.role === 'assistant');
    // Re-run model detection so the panel shows live state, not cached state.
    safeDetectModel();
    return {
      ok: true,
      buildVersion: 'capture/1.4.4',
      source: cfg.source,
      host: location.hostname,
      url: location.href,
      model: lastModelDetect.model || cfg.defaultModel,
      modelRaw: lastModelDetect.raw || '',
      modelVia: lastModelDetect.via || '',
      netModel: lastNetModel.slug ? {
        slug: lastNetModel.slug,
        pickerDefault: lastNetModel.defaultSlug,
        via: lastNetModel.via,
        ageSec: lastNetModel.ts ? Math.round((Date.now() - lastNetModel.ts) / 1000) : null,
      } : null,
      // Probe is "installed" if EITHER the postMessage handshake fired
      // (we caught it live) OR the DOM-attribute handshake is present
      // (the message may have fired before our listener attached).
      netProbeInstalled: netProbeInstalled || !!(document.documentElement && document.documentElement.getAttribute('data-pmlab-net-probe')),
      chatRootFound: !!cfg.chatRoot(),
      observerAttached: !!activeObserver,
      observerRootInDom: !!(observerRoot && document.contains(observerRoot)),
      turnsFound: turns.length,
      userTurns: userTurns.length,
      assistantTurns: asstTurns.length,
      autoDiscoveryUsed,
      selectorHits: selectorHitCounts(),
      roles: roleDistribution(),
      lastUser: userTurns.length ? userTurns[userTurns.length - 1].text.slice(0, 160) : null,
      lastAssistant: asstTurns.length ? asstTurns[asstTurns.length - 1].text.slice(0, 160) : null,
      seenInSession: seen.size,
      capturedThisSession: captureCount,
      lastCaptureTs,
      lastError,
      selectors: { turn: cfg.turnSelector },
    };
  }

  async function forceCapture() {
    const turns = listTurns();
    let captured = 0;
    let pendingU = null;
    for (const t of turns) {
      if (t.role === 'user') pendingU = t;
      else if (t.role === 'assistant' && pendingU) {
        if (await captureTurn(pendingU.text, t.text)) captured++;
        pendingU = null;
      }
    }
    setPill('force', captured + '/' + turns.length);
    setTimeout(() => setPill('ready'), 1800);
    return { ok: true, scanned: turns.length, captured, source: cfg.source };
  }

  window.__PMLAB_DIAG__ = diagnose;
  window.__PMLAB_FORCE__ = forceCapture;
  window.__PMLAB_VERSION__ = 'capture/1.4.4';

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg) return;
    try {
      if (msg.type === 'PMLAB_DIAGNOSE') { sendResponse(diagnose()); return false; }
      if (msg.type === 'PMLAB_FORCE_CAPTURE') {
        forceCapture().then(sendResponse).catch((e) => sendResponse({ ok: false, error: String(e) }));
        return true;
      }
    } catch (e) { sendResponse({ ok: false, error: String(e) }); }
    return false;
  });

  startObserving();
})();
