// Covers a PDF or local TXT document with kodabra while leaving the tab address as the file/document URL.
// Chrome's Chat button is shown for that address and hidden on extension pages.
(() => {
  if (window.top !== window) return;
  const href = location.href.split('#')[0];
  if (/^(chrome|chrome-extension|devtools|about|edge):/i.test(location.protocol)) return;
  const isPdf = document.contentType === 'application/pdf' || /\.pdf($|[?#])/i.test(location.pathname + location.search);
  const isTxt = !isPdf && location.protocol === 'file:' && /\.txt($|[?#])/i.test(location.pathname);
  if (!isPdf && !isTxt) return;

  const formatExt = isPdf ? 'pdf' : 'txt';
  const readerUrl = chrome.runtime.getURL('viewer/viewer.html') + '?file=' + encodeURIComponent(href);
  const docIcon = chrome.runtime.getURL(`icons/formats/${formatExt}.png`);
  // The tab icon comes from this page, not from the reader frame.
  const showFormatIcon = () => {
    const parent = document.head || document.documentElement;
    if (!parent) return;
    let link = document.getElementById('kodabra-favicon');
    if (!link) {
      link = document.createElement('link');
      link.id = 'kodabra-favicon';
      link.rel = 'icon';
      link.type = 'image/png';
      parent.append(link);
    }
    link.href = docIcon;
  };
  let frame = null;
  const show = () => {
    if (frame) return;
    showFormatIcon();
    frame = document.createElement('iframe');
    frame.id = 'kodabra-reader-frame';
    frame.title = 'kodabra Reader';
    frame.allow = 'fullscreen; clipboard-read; clipboard-write';
    frame.src = readerUrl;
    frame.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;border:0;z-index:2147483647;background:#1c1c1e';
    document.documentElement.append(frame);
    let opened = false;
    const fallback = () => {
      if (opened || location.href.split('#')[0] !== href) return;
      location.assign(readerUrl);
    };
    frame.addEventListener('load', () => {
      opened = true;
      showFormatIcon();
      setTimeout(showFormatIcon, 400);
      const cover = document.createElement('style');
      cover.textContent = 'html{background:#1c1c1e!important}embed,object,pre{visibility:hidden!important}';
      document.documentElement.append(cover);
    });
    frame.addEventListener('error', fallback);
    setTimeout(fallback, 4000);
  };

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg?.type !== 'kodabra:showReader') return;
    show();
    reply({ ok: true });
  });

  (async () => {
    try {
      const answer = await chrome.runtime.sendMessage({ type: 'kodabra:shouldOpenPdf', url: href });
      if (answer?.show) show();
    } catch {
      location.assign(readerUrl);
    }
  })();
})();
