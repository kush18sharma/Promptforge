/* PromptForge — per-site capture configuration.
   Goal: capture whatever model the user is actually using right now, not a
   hardcoded default. We read the model-picker text, strip vendor cruft,
   slugify it, and use it verbatim — so new model versions (GPT-5.5, Sonnet 4.5,
   Gemini 2.5 etc.) get captured without us shipping a new extension. */
(function () {
  const host = location.hostname;

  /* ---------- shared model helpers ---------- */

  // Try a list of selectors and return the first non-empty short text we find,
  // *plus* enough debug info to surface in the diagnose() panel.
  function pickerText(selectors) {
    const hits = [];
    for (const sel of selectors) {
      let els;
      try { els = document.querySelectorAll(sel); } catch (_) { continue; }
      for (const el of els) {
        const t = (el.innerText || el.textContent || '').trim();
        if (!t || t.length >= 120) continue;
        hits.push({ sel, text: t });
      }
    }
    return hits;
  }

  function slugify(s) {
    return (s || '')
      .toLowerCase()
      .replace(/[\u2192\u2193\u25be\u25bc\u25bf\u2304]/g, '')
      .replace(/[\u201c\u201d\u2018\u2019"']/g, '')
      .replace(/[()[\]{}]/g, ' ')
      .replace(/[·•|,]/g, ' ')
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '');
  }

  function stripCruft(raw) {
    let s = (raw || '').trim();
    const brands = ['chatgpt', 'claude', 'gemini', 'perplexity', 'model:', 'model'];
    let changed = true;
    while (changed) {
      changed = false;
      for (const b of brands) {
        const re = new RegExp('^' + b + '\\s*[:\\-·]?\\s*', 'i');
        if (re.test(s)) { s = s.replace(re, ''); changed = true; }
      }
    }
    s = s.split('\n')[0].trim();
    s = s.replace(/\s+(model|selected|current)$/i, '');
    return s;
  }

  function ensureFamily(slug, family) {
    if (!slug) return '';
    if (slug.startsWith(family)) return slug;
    return family + '-' + slug;
  }

  /* A label only counts as a model name if it mentions the family explicitly
     (gpt|chatgpt|o\d|claude|sonnet|opus|haiku|gemini|flash|pro) OR contains a
     version digit (e.g. "5", "5.5", "4o-mini"). This blocks generic header
     buttons like "Share", "Settings", "New chat".

     NOTE: We deliberately reject "Auto"/"Default" — they are routing modes,
     not models. The network probe (net-probe.js) reads the real model_slug
     from the API response, so we should never label a capture "gpt-auto". */
  function looksLikeModelLabel(family, text) {
    if (!text) return false;
    const trimmed = text.trim();
    // Hard deny-list — common header buttons we never want to treat as the model name.
    if (/^\s*(share|settings|new chat|temporary|temporary chat|menu|user|profile|sign in|sign out|log in|log out|copy|edit|regenerate|download|export|model selector|tools|library|history|workspace|account|help|feedback|upgrade|invite|search|projects?|new project)\s*$/i.test(trimmed)) return false;
    // Reject routing modes — we want the *actual* model, captured via net-probe.
    if (/^\s*(auto|default|standard|smart|fast)\s*$/i.test(trimmed)) return false;
    const familyTokens = {
      gpt: /\b(gpt|chatgpt|o\d)\b|\d/,
      claude: /\b(claude|sonnet|opus|haiku)\b|\d/,
      gemini: /\b(gemini|bard|flash|pro|nano|ultra)\b|\d/,
      perplexity: /\b(sonar|llama|claude|gpt|opus|sonnet|haiku|gemini|pro)\b|\d/,
    };
    const re = familyTokens[family];
    if (!re) return false;
    return re.test(trimmed.toLowerCase());
  }

  /* Highest-priority signal: the network probe captured the model_slug from
     the actual API response. Returns null if we don't have a recent enough
     reading (5 minutes is generous — covers idle tabs without going stale
     across distinct conversations). */
  function modelFromNetProbe(maxAgeMs = 5 * 60 * 1000) {
    const net = window.__PMLAB_NET_MODEL__;
    if (!net || !net.slug) return null;
    if (Date.now() - (net.ts || 0) > maxAgeMs) return null;
    return {
      model: net.slug.toLowerCase(),
      raw: net.slug + (net.defaultSlug && net.defaultSlug !== net.slug ? ` (picker:${net.defaultSlug})` : ''),
      via: 'net-probe:' + (net.via || 'fetch'),
    };
  }

  function detectFromButtons(selectors, family) {
    const hits = pickerText(selectors);
    // Return the *first* hit whose text validates as a model label.
    for (const h of hits) {
      const cleaned = stripCruft(h.text);
      if (!looksLikeModelLabel(family, cleaned) && !looksLikeModelLabel(family, h.text)) continue;
      const slug = slugify(cleaned);
      if (!slug) continue;
      return { model: ensureFamily(slug, family), raw: h.text, via: 'selector:' + h.sel };
    }
    return { model: '', raw: '', via: '' };
  }

  /* ---------- per-site model fallbacks via page state ---------- */

  // ChatGPT embeds a __NEXT_DATA__ JSON blob; the current `defaultModelSlug`
  // shows up there for the active conversation. As a backup we also scan
  // the page text for any inline `model: "..."` style references.
  function detectFromChatGPTState() {
    try {
      const next = document.getElementById('__NEXT_DATA__');
      if (next && next.textContent) {
        const m = next.textContent.match(/"defaultModelSlug"\s*:\s*"([^"]+)"/);
        if (m && m[1]) {
          const slug = m[1].toLowerCase();
          if (/^(gpt|o\d|chatgpt)/.test(slug)) return { model: slug.startsWith('gpt') || slug.startsWith('o') ? slug : 'gpt-' + slug, raw: m[1], via: '__NEXT_DATA__.defaultModelSlug' };
        }
      }
    } catch (_) {}
    // Also try a "model_slug" / "model" hint embedded anywhere in inline scripts.
    try {
      const scripts = document.querySelectorAll('script');
      for (const s of scripts) {
        const txt = s.textContent || '';
        if (!txt || txt.length > 800000) continue;
        const m = txt.match(/"model_slug"\s*:\s*"([^"]+)"/);
        if (m && m[1]) return { model: m[1].toLowerCase(), raw: m[1], via: 'inline-script:model_slug' };
      }
    } catch (_) {}
    return { model: '', raw: '', via: '' };
  }

  // Claude exposes some configuration on window; try a few well-known paths.
  function detectFromClaudeState() {
    try {
      const meta = document.querySelector('meta[name="claude-model"], meta[property="claude:model"]');
      if (meta && meta.content) return { model: slugify(meta.content), raw: meta.content, via: 'meta-tag' };
    } catch (_) {}
    return { model: '', raw: '', via: '' };
  }

  /* ---------- per-site configs ---------- */

  const configs = {
    'chatgpt.com': {
      source: 'ChatGPT',
      defaultModel: 'gpt-unknown',
      chatRoot: () =>
        document.querySelector('main') ||
        document.querySelector('[role="presentation"]') ||
        document.body,
      // Primary signal — every turn (user, assistant, tool, model) has this.
      turnSelector: '[data-message-author-role]',
      // No strict roleAttr — detectRole below is more permissive so we don't
      // miss assistant turns when ChatGPT uses role="tool" / "model" for
      // reasoning steps or agentic / tool-call responses.
      detectRole: (el) => {
        try {
          const raw = (el.getAttribute && el.getAttribute('data-message-author-role')) || '';
          const v = raw.toLowerCase().trim();
          if (v === 'user' || v === 'human') return 'user';
          if (v === 'system') return null; // skip system prompts entirely
          if (v) return 'assistant'; // assistant, model, tool, ai, anything else
          // Fallback: testid-based hints when the role attribute isn't on this node.
          const tid = ((el.getAttribute && el.getAttribute('data-testid')) || '').toLowerCase();
          if (tid.includes('user')) return 'user';
          if (tid.includes('assistant') || tid.includes('model') || tid.includes('message')) {
            // Walk up a few ancestors to look for an explicit role on a wrapper.
            let p = el; let depth = 0;
            while (p && depth < 5) {
              const pr = (p.getAttribute && p.getAttribute('data-message-author-role') || '').toLowerCase();
              if (pr === 'user' || pr === 'human') return 'user';
              if (pr === 'system') return null;
              if (pr) return 'assistant';
              p = p.parentElement; depth += 1;
            }
            return 'assistant';
          }
        } catch (_) {}
        return null;
      },
      messageText: (el) => el.innerText || el.textContent || '',
      detectModel: () => {
        // 0) Ground truth: the model_slug ChatGPT itself returned in the
        //    streaming response of the most recent /backend-api/conversation
        //    call. Survives any UI / DOM refactor.
        const fromNet = modelFromNetProbe();
        if (fromNet) return fromNet;
        // 1) Tight model-picker selectors with a label validator.
        const fromBtn = detectFromButtons(
          [
            '[data-testid="model-switcher-dropdown-button"]',
            '[data-testid="model-switcher-button"]',
            'button[data-testid*="model" i]',
            'button[aria-label*="Model selector" i]',
            'button[aria-label*="Current model" i]',
            'button[aria-label*="Switch model" i]',
            'button[aria-label*="Model" i][aria-haspopup]',
            // Last resort: a small button that contains the literal text "GPT"
            // or starts with a digit. Validated by looksLikeModelLabel.
            'main header button[aria-haspopup="menu"]',
          ],
          'gpt',
        );
        if (fromBtn.model) return fromBtn;
        // 2) Page-state fallback.
        const fromState = detectFromChatGPTState();
        if (fromState.model) return fromState;
        return { model: '', raw: '', via: '' };
      },
      // Tag we surface in capture.model when no other signal is found.
      defaultModelDetect: () => ({ model: 'gpt-unknown', raw: '', via: 'default' }),
    },
    'chat.openai.com': null,

    'claude.ai': {
      source: 'Claude',
      defaultModel: 'claude-unknown',
      chatRoot: () =>
        document.querySelector('main [class*="conversation" i]') ||
        document.querySelector('[data-testid*="conversation" i]') ||
        document.querySelector('main') ||
        document.body,
      turnSelector: [
        '[data-testid*="user-message" i]',
        '[data-testid*="assistant-message" i]',
        '[data-testid*="claude-message" i]',
        '[data-testid*="message" i]',
        '[data-message-role]',
        '[data-role]',
        '[data-block-role]',
        '.font-user-message',
        '.font-claude-message',
        '[data-test-render-count]',
        'div[class*="user-message" i]',
        'div[class*="claude-message" i]',
        'div[class*="assistant-message" i]',
        'div[class*="userMessage" i]',
        'div[class*="claudeMessage" i]',
        'div[class*="assistantMessage" i]',
        // Newer Anthropic markup uses these wrappers:
        'div[class*="ProseMirror"][contenteditable="false"]',
        'div.group\\/turn-messages',
        'article[class*="message"]',
      ].join(', '),
      detectRole: (el) => {
        try {
          const tid = ((el.getAttribute && el.getAttribute('data-testid')) || '').toLowerCase();
          if (tid.includes('user')) return 'user';
          if (tid.includes('assistant') || tid.includes('claude')) return 'assistant';
          const dr = ((el.getAttribute && (el.getAttribute('data-message-role') || el.getAttribute('data-role') || el.getAttribute('data-block-role'))) || '').toLowerCase();
          if (dr === 'user' || dr === 'human') return 'user';
          if (dr === 'assistant' || dr === 'claude') return 'assistant';
          const cls = (typeof el.className === 'string' ? el.className : '').toLowerCase();
          if (/font-user-message|user-?message/.test(cls)) return 'user';
          if (/font-claude-message|claude-?message|assistant-?message/.test(cls)) return 'assistant';
          if (el.hasAttribute && el.hasAttribute('data-test-render-count')) return 'assistant';
          // Walk ancestors a few levels — Claude sometimes wraps the
          // role-bearing class on a parent of the text node we matched.
          let p = el.parentElement, depth = 0;
          while (p && depth < 4) {
            const pcls = (typeof p.className === 'string' ? p.className : '').toLowerCase();
            const ptid = ((p.getAttribute && p.getAttribute('data-testid')) || '').toLowerCase();
            if (ptid.includes('user') || /font-user-message|user-?message/.test(pcls)) return 'user';
            if (ptid.includes('assistant') || ptid.includes('claude') || /font-claude-message|claude-?message|assistant-?message/.test(pcls)) return 'assistant';
            p = p.parentElement; depth += 1;
          }
        } catch (_) {}
        return null;
      },
      messageText: (el) => {
        const clone = el.cloneNode(true);
        clone.querySelectorAll('button, [role="button"], [data-testid*="action" i], [aria-label*="copy" i], [aria-label*="edit" i], [aria-label*="regenerate" i]').forEach((n) => n.remove());
        return clone.innerText || clone.textContent || '';
      },
      detectModel: () => {
        // 0) Ground truth: the model returned by Claude's own completion API
        //    (captured by net-probe.js wrapping window.fetch). Bulletproof
        //    against Anthropic's frequent UI churn.
        const fromNet = modelFromNetProbe();
        if (fromNet) return fromNet;
        const fromBtn = detectFromButtons(
          [
            '[data-testid="model-selector-dropdown"]',
            '[data-testid*="model-selector" i]',
            '[data-testid*="model" i] button',
            'button[aria-label*="model" i]',
            'button[data-testid*="model" i]',
            'button[aria-haspopup="menu"][data-testid*="model" i]',
            // Header buttons that contain a span — Anthropic renders the
            // current model name inside the leftmost dropdown button.
            'header button[aria-haspopup="menu"] span',
            'header button[aria-haspopup="listbox"] span',
            'header button[aria-haspopup="menu"]',
            'nav button[aria-haspopup="menu"]',
          ],
          'claude',
        );
        if (fromBtn.model) return fromBtn;
        const fromState = detectFromClaudeState();
        if (fromState.model) return fromState;
        return { model: '', raw: '', via: '' };
      },
    },

    'gemini.google.com': {
      source: 'Gemini',
      defaultModel: 'gemini-unknown',
      chatRoot: () => document.querySelector('chat-window, main') || document.body,
      turnSelector:
        '.user-query-bubble-container, .model-response-text, .conversation-container .user-query, .conversation-container .response-container',
      detectRole: (el) => {
        const cls = el.className || '';
        if (cls.includes('user-query')) return 'user';
        if (cls.includes('response') || cls.includes('model-response')) return 'assistant';
        return null;
      },
      messageText: (el) => el.innerText || el.textContent || '',
      detectModel: () =>
        detectFromButtons(
          [
            'bard-mode-switcher button',
            'bard-mode-switcher',
            'button[aria-label*="model" i]',
            'button[aria-haspopup="menu"]',
            'header button',
          ],
          'gemini',
        ),
    },

    'www.perplexity.ai': {
      source: 'Perplexity',
      defaultModel: 'perplexity-unknown',
      chatRoot: () => document.querySelector('main') || document.body,
      turnSelector: '[class*="QueryBlock"], [class*="AnswerBlock"], .prose',
      detectRole: (el) => {
        const cls = el.className || '';
        if (/query/i.test(cls)) return 'user';
        if (/answer|prose/i.test(cls)) return 'assistant';
        return null;
      },
      messageText: (el) => el.innerText || el.textContent || '',
      detectModel: () =>
        detectFromButtons(
          [
            'button[aria-label*="model" i]',
            'button[aria-haspopup="menu"]',
            '[data-testid*="model" i]',
          ],
          'perplexity',
        ),
    },
  };

  configs['chat.openai.com'] = configs['chatgpt.com'];
  configs['perplexity.ai'] = configs['www.perplexity.ai'];

  window.__PMLAB_CFG__ = configs[host] || null;

  // Devtools helper: `window.__PMLAB_PROBE_MODEL__()`
  window.__PMLAB_PROBE_MODEL__ = function () {
    const cfg = window.__PMLAB_CFG__;
    if (!cfg) return { error: 'no config for ' + host };
    let m = null;
    try { m = typeof cfg.detectModel === 'function' ? cfg.detectModel() : null; } catch (e) { m = { error: String(e) }; }
    return { source: cfg.source, detected: m, default: cfg.defaultModel };
  };
})();
