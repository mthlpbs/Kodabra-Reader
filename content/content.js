// kodabra Reader content script — selection bubble + card on regular web pages.
(() => {
  if (window.__inkwellContent) return;
  window.__inkwellContent = true;
  let lastRect = null;
  let enabled = true;

  chrome.storage.local.get('settings').then(({ settings }) => { enabled = settings?.showSelectionBubble !== false; });
  chrome.storage.onChanged.addListener((c) => { if (c.settings) enabled = c.settings.newValue?.showSelectionBubble !== false; });

  const selRect = () => {
    const s = getSelection();
    if (!s || s.isCollapsed || !s.rangeCount) return null;
    const r = s.getRangeAt(0).getBoundingClientRect();
    return r.width || r.height ? r : null;
  };

  document.addEventListener('mouseup', (e) => {
    if (e.button !== 0 || !enabled) return;
    if (e.composedPath().some((n) => n.tagName === 'INKWELL-LOOKUP')) return;
    setTimeout(() => {
      const text = getSelection().toString().trim();
      const rect = selRect();
      if (!text || !rect || text.length > 5000) return;
      if (document.activeElement && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName)) return;
      lastRect = rect;
      window.InkLookup.showBubble(text, rect);
    }, 10);
  });
  document.addEventListener('contextmenu', () => { lastRect = selRect() || lastRect; window.InkLookup.hideBubble(); }, true);

  chrome.runtime.onMessage.addListener((msg, _s, reply) => {
    if (msg?.target === 'offscreen-audio') return;
    if (msg.type === 'ink:showCard') {
      window.InkLookup.show({ mode: msg.mode, text: msg.text || getSelection().toString(), rect: selRect() || lastRect });
      reply({ ok: true });
    }
  });
})();
