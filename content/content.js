// kodabra Reader content script — lookup card, optional selection toolbar, and Google Lens.
// The website toolbar never includes Highlight. That action stays inside the reader.
(() => {
  if (window.__inkwellContent) return;
  window.__inkwellContent = true;
  let lastRect = null;
  let showToolbar = false;

  const selRect = () => {
    const s = getSelection();
    if (!s || s.isCollapsed || !s.rangeCount) return null;
    const r = s.getRangeAt(0).getBoundingClientRect();
    return r.width || r.height ? r : null;
  };

  try {
    chrome.storage.local.get('settings', (v) => { showToolbar = !!v?.settings?.showSelectionToolbar; });
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || !changes.settings) return;
      showToolbar = !!changes.settings.newValue?.showSelectionToolbar;
      if (!showToolbar) window.InkLookup?.hideBubble();
    });
  } catch { /* storage is unavailable on this page */ }

  document.addEventListener('contextmenu', () => { lastRect = selRect() || lastRect; window.InkLookup.hideBubble(); }, true);

  document.addEventListener('mouseup', (e) => {
    if (!showToolbar || e.button !== 0) return;
    const host = e.target?.closest?.('inkwell-lookup, kodabra-lens');
    if (host) return;
    setTimeout(() => {
      if (!showToolbar) return;
      const text = getSelection()?.toString().trim();
      const rect = selRect();
      if (!text || !rect) return;
      window.InkLookup.showBubble(text, rect, [], { iconsOnly: true });
    }, 0);
  }, true);

  function imageFrom(src) {
    for (const img of document.images) {
      if (img.currentSrc === src || img.src === src) return img;
    }
    return null;
  }

  async function shotFromPage(src) {
    const img = imageFrom(src);
    if (!img || !img.naturalWidth) return null;
    const scale = Math.min(1, 1280 / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    try { canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height); } catch { return null; }
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.82));
    if (!blob) return null;
    return { blob, w: canvas.width, h: canvas.height };
  }

  chrome.runtime.onMessage.addListener((msg, _s, reply) => {
    if (msg?.target === 'offscreen-audio') return;
    if (msg.type === 'ink:showCard') {
      window.InkLookup.show({ mode: msg.mode, text: msg.text || getSelection().toString(), rect: selRect() || lastRect });
      reply({ ok: true });
      return;
    }
    if (msg.type === 'ink:lensImage') {
      if (msg.bytes) {
        window.KodabraLens?.open({ blob: new Blob([msg.bytes], { type: msg.mime || 'image/jpeg' }), w: msg.w, h: msg.h });
        reply({ ok: true });
        return;
      }
      window.KodabraLens?.prepare();
      shotFromPage(msg.srcUrl).then((shot) => {
        if (!shot) { reply({ ok: false }); return; }
        window.KodabraLens.open(shot);
        reply({ ok: true });
      }).catch(() => reply({ ok: false }));
      return true;
    }
  });
})();
