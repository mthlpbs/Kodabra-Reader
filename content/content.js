// kodabra Reader content script — dictionary/translate card from the context menu.
// The floating selection toolbar stays in the reader only, not on other websites.
(() => {
  if (window.__inkwellContent) return;
  window.__inkwellContent = true;
  let lastRect = null;

  const selRect = () => {
    const s = getSelection();
    if (!s || s.isCollapsed || !s.rangeCount) return null;
    const r = s.getRangeAt(0).getBoundingClientRect();
    return r.width || r.height ? r : null;
  };

  document.addEventListener('contextmenu', () => { lastRect = selRect() || lastRect; window.InkLookup.hideBubble(); }, true);

  chrome.runtime.onMessage.addListener((msg, _s, reply) => {
    if (msg?.target === 'offscreen-audio') return;
    if (msg.type === 'ink:showCard') {
      window.InkLookup.show({ mode: msg.mode, text: msg.text || getSelection().toString(), rect: selRect() || lastRect });
      reply({ ok: true });
    }
  });
})();
