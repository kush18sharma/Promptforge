/* PromptForge — runs at document_start to inject the page-context network
   probe BEFORE the vendor's bundle has a chance to cache window.fetch.
   This is what makes per-turn model detection actually reliable: the probe
   is in place before the first /backend-api/conversation call. */
(function () {
  try {
    if (document.getElementById('__pmlab_net_probe__')) return;
    const s = document.createElement('script');
    s.id = '__pmlab_net_probe__';
    s.src = chrome.runtime.getURL('content/net-probe.js');
    s.async = false;
    s.onload = () => { try { s.remove(); } catch (_) {} };
    (document.documentElement || document.head || document.body).appendChild(s);
  } catch (_) {}
})();
