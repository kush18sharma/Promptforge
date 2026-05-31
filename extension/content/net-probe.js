/* PromptForge — network-level model probe (page-context script).

   Runs in the PAGE's JS world (not the isolated content-script world) so it
   can wrap window.fetch and XMLHttpRequest. When the page calls a known LLM
   backend (ChatGPT / Claude / Gemini), we tee the streaming response, scan
   for the model identifier the server actually used, and postMessage it
   back to the content script.

   This is the *only* reliable way to know what model handled a turn:
     - The UI picker can show "Auto" and route to gpt-5-thinking.
     - Vendor DOM selectors change every few weeks.
     - The API response is the ground truth.

   Posts:
     window.postMessage({ source: 'PMLAB_NET_PROBE',
                          host: location.host,
                          model_slug: '<slug>',
                          default_model_slug: '<picker default>',
                          via: 'fetch'|'xhr',
                          url: '<endpoint>',
                          ts: <ms> }, '*')
*/
(function () {
  if (window.__PMLAB_NET_PROBE_INSTALLED__) return;
  window.__PMLAB_NET_PROBE_INSTALLED__ = true;

  // DOM attribute is the only cross-world handshake that's *synchronous* and
  // *missed-message-proof*: by the time capture.js attaches its postMessage
  // listener at document_idle, the install message may already have fired.
  // The attribute can simply be read on demand.
  try {
    (document.documentElement || document.head || document.body)
      .setAttribute('data-pmlab-net-probe', '1');
  } catch (_) {}

  // Also post a message in case anyone is listening early enough.
  try {
    window.postMessage({ source: 'PMLAB_NET_PROBE', kind: 'installed', ts: Date.now() }, '*');
  } catch (_) {}

  // Endpoint patterns we know carry the model in the response body.
  // Add more entries (e.g. Gemini) here without touching capture.js.
  const ENDPOINTS = [
    /\/backend-api\/(?:f\/)?conversation/,                       // ChatGPT
    /\/api\/organizations\/[^/]+\/chat_conversations\/[^/]+\/(?:completion|retry_completion)/, // Claude
  ];

  // Patterns we'll search for in the streaming response.
  // Order matters — we take the FIRST match per request, so we put the
  // most specific (actual model used) ahead of the picker default.
  const MODEL_PATTERNS = [
    { key: 'model_slug',         re: /"model_slug"\s*:\s*"([^"]+)"/ },         // ChatGPT primary
    { key: 'model',              re: /"model"\s*:\s*"([a-zA-Z0-9._\-]+)"/ },   // Claude / generic
    { key: 'default_model_slug', re: /"default_model_slug"\s*:\s*"([^"]+)"/ }, // ChatGPT picker default
  ];

  function urlMatches(url) {
    if (!url || typeof url !== 'string') return false;
    return ENDPOINTS.some((re) => re.test(url));
  }

  function postFinding(via, url, body) {
    if (!body) return;
    const found = {};
    for (const { key, re } of MODEL_PATTERNS) {
      const m = body.match(re);
      if (m && m[1] && !found[key]) found[key] = m[1];
    }
    const slug = found.model_slug || found.model;
    if (!slug) return;
    // Filter out obviously-bogus matches (these patterns match a lot of
    // JSON-shaped strings; cap length and require a model-y character set).
    if (slug.length > 80 || !/^[a-zA-Z0-9._\-:]+$/.test(slug)) return;
    try {
      window.postMessage({
        source: 'PMLAB_NET_PROBE',
        host: location.host,
        model_slug: slug,
        default_model_slug: found.default_model_slug || '',
        via,
        url: url.slice(0, 400),
        ts: Date.now(),
      }, '*');
    } catch (_) {}
  }

  /* ───── fetch wrapper ────────────────────────────────────────────────── */
  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function (input, init) {
      const url =
        typeof input === 'string'
          ? input
          : input && typeof input.url === 'string'
          ? input.url
          : '';
      if (!urlMatches(url)) return origFetch.apply(this, arguments);

      const p = origFetch.apply(this, arguments);
      p.then((resp) => {
        try {
          if (!resp || !resp.body || typeof resp.clone !== 'function') return;
          // Tee the response so the page still gets a fully readable stream.
          const clone = resp.clone();
          (async () => {
            try {
              const reader = clone.body.getReader();
              const decoder = new TextDecoder('utf-8');
              let buf = '';
              let chunks = 0;
              const start = Date.now();
              // Read up to ~64 KB / 50 chunks / 8s — the model identifier
              // appears in the very first SSE event, so we never need more.
              while (chunks < 50 && buf.length < 65536 && Date.now() - start < 8000) {
                const { value, done } = await reader.read();
                if (done) break;
                buf += decoder.decode(value, { stream: true });
                chunks += 1;
                // Try to extract early; bail as soon as we find something.
                if (/"model(?:_slug)?"\s*:\s*"/.test(buf)) {
                  postFinding('fetch', url, buf);
                  break;
                }
              }
              try { reader.cancel(); } catch (_) {}
            } catch (_) {}
          })();
        } catch (_) {}
      }).catch(() => {});
      return p;
    };
  }

  /* ───── XHR wrapper (fallback for non-fetch code paths) ─────────────── */
  try {
    const origOpen = XMLHttpRequest.prototype.open;
    const origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (method, url) {
      try { this.__pmlab_url__ = url; } catch (_) {}
      return origOpen.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function () {
      try {
        const url = this.__pmlab_url__ || '';
        if (urlMatches(url)) {
          let posted = false;
          this.addEventListener('readystatechange', () => {
            try {
              if (posted) return;
              if (this.readyState >= 3) {
                // For SSE responses, responseText holds the cumulative stream.
                const body = (this.responseText || '').slice(0, 65536);
                if (/"model(?:_slug)?"\s*:\s*"/.test(body)) {
                  postFinding('xhr', url, body);
                  posted = true;
                }
              }
            } catch (_) {}
          });
        }
      } catch (_) {}
      return origSend.apply(this, arguments);
    };
  } catch (_) {}
})();
