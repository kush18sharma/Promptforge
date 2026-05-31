/* PromptForge — popup script */

// Pricing per 1M tokens (USD), May 2026.
// Mirror of the central catalog in promptforge/index.html → MODELS.
const MODELS = {
  // OpenAI
  'gpt-5.5':            { in:5.00,  out:30.00 },
  'gpt-5.4':            { in:2.50,  out:15.00 },
  'gpt-5':              { in:1.25,  out:10.00 },
  'gpt-5-mini':         { in:0.25,  out:2.00  },
  'o3':                 { in:2.00,  out:8.00  },
  // Anthropic
  'claude-opus-4.7':    { in:5.00,  out:25.00 },
  'claude-sonnet-4.6':  { in:3.00,  out:15.00 },
  'claude-sonnet-4.5':  { in:3.00,  out:15.00 },
  'claude-haiku-4.5':   { in:1.00,  out:5.00  },
  // Google
  'gemini-3-pro':       { in:2.00,  out:12.00 },
  'gemini-3-flash':     { in:0.50,  out:3.00  },
  'gemini-2.5-pro':     { in:1.25,  out:10.00 },
  'gemini-2.5-flash':   { in:0.30,  out:2.50  },
};

const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));

function estTokens(s) { return s ? Math.max(1, Math.ceil(s.trim().length/4)) : 0; }
function cost(model, inT, outT) { const m = MODELS[model] || MODELS['gpt-5']; return (inT*m.in + outT*m.out) / 1_000_000; }
function fmtMoney(n){ const r = Math.round(n*10000)/10000; return '$' + (r<0.005 ? r.toFixed(4) : r.toFixed(2)); }
function fmtInt(n){ return n.toLocaleString() }
function shortDate(ts){ const d=new Date(ts); return d.toLocaleDateString(undefined,{month:'short',day:'numeric'}) + ' ' + d.toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'}) }

async function getAll() {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: 'GET_ALL_CAPTURES' }, (resp) => resolve((resp && resp.captures) || []));
  });
}

function srcClass(src) {
  const s = (src || '').toLowerCase();
  if (s.includes('chatgpt')) return 'chatgpt';
  if (s.includes('claude')) return 'claude';
  if (s.includes('gemini')) return 'gemini';
  if (s.includes('perplex')) return 'perplexity';
  if (s.includes('cursor')) return 'cursor';
  return 'manual';
}

function escapeHtml(s) {
  return (s || '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

async function render() {
  const caps = (await getAll()).slice().sort((a,b)=>b.ts-a.ts);
  $('#s-total').textContent = fmtInt(caps.length);
  const today = caps.filter(c => Date.now()-c.ts < 86400000).length;
  $('#s-today').textContent = fmtInt(today);
  const totT = caps.reduce((s,c)=>s+(c.inputTokens||0)+(c.outputTokens||0),0);
  $('#s-tok').textContent = fmtInt(totT);
  const totCost = caps.reduce((s,c)=>s+cost(c.model,c.inputTokens||0,c.outputTokens||0),0);
  $('#s-cost').textContent = fmtMoney(totCost);

  $('#caps').innerHTML = caps.slice(0, 50).map(c => {
    const cls = srcClass(c.source);
    const c$ = cost(c.model, c.inputTokens||0, c.outputTokens||0);
    return `<div class="cap">
      <div class="top">
        <span class="src ${cls}">${escapeHtml(c.source || 'manual')}</span>
        <span style="font-family:'JetBrains Mono',ui-monospace,monospace">${escapeHtml(c.model || '')}</span>
        <span class="ts">${shortDate(c.ts)}</span>
      </div>
      <div class="body">${escapeHtml((c.prompt||'').slice(0,200))}</div>
      <div class="meta">
        <span><b>${fmtInt(c.inputTokens||0)}</b>in</span>
        <span><b>${fmtInt(c.outputTokens||0)}</b>out</span>
        <span><b>${fmtMoney(c$)}</b></span>
      </div>
    </div>`;
  }).join('') || `<div class="hint">No captures yet. Open ChatGPT, Claude or Gemini in your browser and send a prompt — it will appear here automatically.</div>`;
}

// Tabs
$$('.tab').forEach(t => t.onclick = () => {
  $$('.tab').forEach(x => x.classList.toggle('active', x===t));
  $$('.pane').forEach(p => p.classList.toggle('active', p.id === 'tab-' + t.dataset.tab));
  if (t.dataset.tab === 'diag') renderDiagnostics();
});

/* ───── Diagnostics for the active tab ──────────────────────────────── */

const CAPTURE_HOSTS = ['chatgpt.com', 'chat.openai.com', 'claude.ai', 'gemini.google.com', 'www.perplexity.ai', 'perplexity.ai'];

async function getActiveTab() {
  const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
  return t || null;
}

function isCaptureHost(url) {
  try { return CAPTURE_HOSTS.some((h) => new URL(url).hostname === h); } catch (_) { return false; }
}

async function probeTab(tab, message) {
  try {
    return await new Promise((resolve) => {
      chrome.tabs.sendMessage(tab.id, message, (resp) => {
        const err = chrome.runtime.lastError;
        if (err) resolve({ ok: false, error: err.message });
        else resolve(resp || { ok: false, error: 'no response' });
      });
    });
  } catch (e) { return { ok: false, error: String(e) }; }
}

async function renderDiagnostics() {
  const out = $('#diag-out');
  if (!out) return;
  out.innerHTML = 'Probing active tab…';
  const tab = await getActiveTab();
  if (!tab) { out.innerHTML = '<div class="hint">No active tab.</div>'; return; }

  const host = (() => { try { return new URL(tab.url).hostname; } catch (_) { return ''; } })();
  if (!isCaptureHost(tab.url)) {
    out.innerHTML = `
      <div class="diag-card warn">
        <div><strong>This tab isn't a capture target.</strong></div>
        <div class="hint" style="margin-top:4px">Active URL: <code>${escapeHtml(tab.url || '(none)')}</code></div>
        <div class="hint" style="margin-top:6px">Open one of: ${CAPTURE_HOSTS.map((h)=>`<code>${h}</code>`).join(', ')}</div>
      </div>`;
    return;
  }

  const r = await probeTab(tab, { type: 'PMLAB_DIAGNOSE' });
  if (!r.ok) {
    out.innerHTML = `
      <div class="diag-card bad">
        <div><strong>Content script didn't respond.</strong></div>
        <div class="hint" style="margin-top:4px">Reason: ${escapeHtml(r.error || 'unknown')}</div>
        <div class="hint" style="margin-top:6px">Reload the page (⌘R) so the content script attaches, then click <em>Refresh</em>.</div>
      </div>`;
    return;
  }

  const cls = r.turnsFound > 0 ? 'good' : 'warn';
  const hitsHtml = (r.selectorHits || [])
    .map((h) => `<div class="kv"><span style="font-family:'JetBrains Mono',ui-monospace,monospace;font-size:10.5px">${escapeHtml(h.sel)}</span><b>${h.n}${h.err ? ' <span class="hint bad">(err)</span>' : ''}</b></div>`)
    .join('');
  const roles = r.roles || { rawCounts: {}, mappedCounts: {} };
  const rawRoleKeys = Object.keys(roles.rawCounts || {});
  const rolesHtml = rawRoleKeys.length
    ? rawRoleKeys.sort().map((k) => `<div class="kv"><span style="font-family:'JetBrains Mono',ui-monospace,monospace;font-size:10.5px">role="${escapeHtml(k)}"</span><b>${roles.rawCounts[k]}</b></div>`).join('')
      + `<div class="kv"><span>→ mapped</span><b>user ${roles.mappedCounts.user || 0} · assistant ${roles.mappedCounts.assistant || 0}${roles.mappedCounts.null ? ' · <span class="hint warn">unmapped ' + roles.mappedCounts.null + '</span>' : ''}</b></div>`
    : '';
  const modelLine = r.modelRaw
    ? `<div class="hint" style="margin-top:4px">Raw text matched: <code>${escapeHtml(r.modelRaw)}</code> · via <code>${escapeHtml(r.modelVia || '?')}</code></div>`
    : `<div class="hint warn" style="margin-top:4px">No model picker text matched — falling back to <code>${escapeHtml(r.model)}</code>.</div>`;
  // Network probe: ground-truth signal read from the vendor's actual API response.
  const netLine = r.netProbeInstalled
    ? (r.netModel
        ? `<div class="kv"><span>Network probe</span><b style="font-family:'JetBrains Mono',ui-monospace,monospace;color:#a7f3d0">${escapeHtml(r.netModel.slug)}</b></div>
           <div class="hint" style="margin-top:2px">Captured ${r.netModel.ageSec != null ? r.netModel.ageSec + 's' : '?'} ago · via <code>${escapeHtml(r.netModel.via || '?')}</code>${r.netModel.pickerDefault && r.netModel.pickerDefault !== r.netModel.slug ? ` · picker showed <code>${escapeHtml(r.netModel.pickerDefault)}</code>` : ''}</div>`
        : `<div class="kv"><span>Network probe</span><b class="hint warn">installed · no model yet</b></div>
           <div class="hint" style="margin-top:2px">Send a prompt in the page — the probe captures the model_slug from the streaming API response.</div>`)
    : `<div class="kv"><span>Network probe</span><b class="hint bad">not installed</b></div>
       <div class="hint warn" style="margin-top:2px">Reload the page so the document_start bootstrap can inject the probe.</div>`;
  out.innerHTML = `
    <div class="diag-card ${cls}">
      <div class="kv"><span>Site</span><b>${escapeHtml(r.source)} <span class="hint">(${escapeHtml(r.host)})</span></b></div>
      <div class="kv"><span>Build</span><b style="font-family:'JetBrains Mono',ui-monospace,monospace">${escapeHtml(r.buildVersion || '?')}</b></div>
      <div class="kv"><span>Chat root found</span><b>${r.chatRootFound ? 'yes' : 'no'}</b></div>
      <div class="kv"><span>Observer attached</span><b>${r.observerAttached ? 'yes' : 'no'}${r.observerRootInDom ? '' : ' <span class="hint warn">(root detached!)</span>'}</b></div>
      <div class="kv"><span>Turns visible</span><b>${r.turnsFound} (user ${r.userTurns} · assistant ${r.assistantTurns})${r.autoDiscoveryUsed ? ' <span class="hint">via autodiscovery</span>' : ''}</b></div>
      <div class="kv"><span>Detected model</span><b style="font-family:'JetBrains Mono',ui-monospace,monospace">${escapeHtml(r.model || '—')}</b></div>
      ${modelLine}
      ${netLine}
      <div class="kv"><span>Captured this session</span><b>${r.seenInSession}</b></div>
      <div class="kv"><span>Last capture</span><b>${r.lastCaptureTs ? shortDate(r.lastCaptureTs) : '—'}</b></div>
      ${hitsHtml ? `<div class="hint" style="margin-top:8px"><b>Selector hits:</b></div>${hitsHtml}` : ''}
      ${rolesHtml ? `<div class="hint" style="margin-top:8px"><b>Role attribute values present:</b></div>${rolesHtml}` : ''}
      ${r.lastUser ? `<div class="hint" style="margin-top:8px"><b>Last user:</b> ${escapeHtml(r.lastUser)}…</div>` : ''}
      ${r.lastAssistant ? `<div class="hint" style="margin-top:4px"><b>Last assistant:</b> ${escapeHtml(r.lastAssistant)}…</div>` : ''}
      ${r.lastError ? `<div class="hint bad" style="margin-top:6px"><b>Last error:</b> ${escapeHtml(r.lastError)}</div>` : ''}
    </div>`;
}

$('#diag-refresh').onclick = renderDiagnostics;
$('#diag-force').onclick = async () => {
  const tab = await getActiveTab();
  if (!tab || !isCaptureHost(tab.url)) { alert('Open a chat page (ChatGPT, Claude, Gemini, Perplexity) first.'); return; }
  const r = await probeTab(tab, { type: 'PMLAB_FORCE_CAPTURE' });
  if (!r.ok) { alert('Force capture failed: ' + (r.error || 'no response — reload the page first')); return; }
  alert(`Force capture: scanned ${r.scanned} turn(s), captured ${r.captured} new pair(s).`);
  render();
  renderDiagnostics();
};

// Open lab — opens local file. User must update path in promptforge/README.md if different.
$('#open-lab').onclick = async () => {
  // Try to find an open lab tab first
  const tabs = await chrome.tabs.query({ url: ['file:///*/promptforge/*', 'https://*/promptforge/*'] });
  if (tabs.length) {
    await chrome.tabs.update(tabs[0].id, { active: true });
    await chrome.windows.update(tabs[0].windowId, { focused: true });
    return;
  }
  // Otherwise, open a how-to page (user opens index.html manually)
  chrome.tabs.create({ url: chrome.runtime.getURL('open-lab.html') });
};

$('#clear').onclick = async () => {
  if (!confirm('Clear ALL captures from extension storage? This does not affect data already inside the Lab.')) return;
  await new Promise(r => chrome.runtime.sendMessage({ type:'CLEAR_CAPTURES' }, r));
  render();
};

// Manual capture
$('#m-fill-clipboard').onclick = async () => {
  try {
    const txt = await navigator.clipboard.readText();
    if (!$('#m-prompt').value) $('#m-prompt').value = txt;
    else $('#m-resp').value = txt;
  } catch (e) {
    alert('Clipboard read failed: ' + e.message);
  }
};

$('#m-save').onclick = async () => {
  const prompt = $('#m-prompt').value.trim();
  const response = $('#m-resp').value.trim();
  const source = $('#m-source').value;
  const model = $('#m-model').value;
  if (!prompt) return alert('Paste the prompt first.');
  const inT = estTokens(prompt), outT = estTokens(response);
  const capture = {
    id: 'manual_' + Math.random().toString(36).slice(2,10),
    source, model, prompt, response, ts: Date.now(),
    inputTokens: inT, outputTokens: outT,
    via: 'manual',
  };
  await new Promise(r => chrome.runtime.sendMessage({ type:'MANUAL_CAPTURE', capture }, r));
  $('#m-prompt').value = ''; $('#m-resp').value = '';
  render();
};

// Show build version in the header so the user can verify they have the latest code.
try {
  const mf = chrome.runtime.getManifest();
  const el = document.getElementById('build-version');
  if (el) el.textContent = `Auto-capture · v${mf.version}`;
} catch (_) {}

render();
