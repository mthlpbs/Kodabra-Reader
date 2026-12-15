// Covers a PDF or local TXT document with kodabra while leaving the tab address as the file/document URL.
// Chrome's Chat button is shown for that address and hidden on extension pages.
(() => {
  if (window.top !== window) return;
  const href = location.href.split('#')[0];
  if (/^(chrome|chrome-extension|devtools|about|edge):/i.test(location.protocol)) return;
  const isPdf = document.contentType === 'application/pdf' ||
    (document.contentType !== 'text/html' && /\.pdf$/i.test(location.pathname));
  const webText = /^https?:$/.test(location.protocol) && /^text\/(plain|markdown|x-markdown)$/i.test(document.contentType);
  const isTxt = (location.protocol === 'file:' || webText) && /\.txt$/i.test(location.pathname);
  const isMarkdown = webText && /\.(?:md|markdown|mdown|mkd|mkdn)$/i.test(location.pathname);
  if (!isPdf && !isTxt && !isMarkdown) return;

  const formatExt = isPdf ? 'pdf' : isMarkdown ? 'md' : 'txt';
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
  // Hide the native document before the settings request or iframe load can paint it.
  const cover = document.createElement('style');
  cover.textContent = 'body,embed,object,pre{visibility:hidden!important}';
  const mountCover = () => {
    if (!document.documentElement) return false;
    document.documentElement.append(cover);
    return true;
  };
  const observer = mountCover() ? null : new MutationObserver(() => {
    if (mountCover()) observer.disconnect();
  });
  observer?.observe(document, { childList: true });
  const revealNative = () => {
    observer?.disconnect();
    cover.remove();
  };

  let frame = null;
  const backgrounds = {
    light: '#eceef3', sepia: '#ece2cd', parchment: '#ebe3d5', dark: '#323234', black: '#19191b',
  };
  window.addEventListener('message', (event) => {
    if (!frame || event.source !== frame.contentWindow || event.origin !== new URL(readerUrl).origin) return;
    const data = event.data;
    if (data?.type !== 'kodabra:pageColor' || !/^#[0-9a-f]{6}$/i.test(data.color)) return;
    let meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) {
      meta = document.createElement('meta');
      meta.name = 'theme-color';
      (document.head || document.documentElement).append(meta);
    }
    meta.content = data.color;
    if (data.scheme === 'light' || data.scheme === 'dark') {
      document.documentElement.style.colorScheme = 'only ' + data.scheme;
      document.documentElement.style.setProperty('background', data.color, 'important');
    }
    frame.style.backgroundColor = data.color;
  });
  const show = (theme, id, pageTheme) => {
    if (frame) return;
    showFormatIcon();
    frame = document.createElement('iframe');
    frame.id = 'kodabra-reader-frame';
    frame.title = 'kodabra Reader';
    frame.allow = 'local-fonts; fullscreen; clipboard-read; clipboard-write';
    const safeTheme = Object.hasOwn(backgrounds, theme) ? theme : 'light';
    const backdrop = backgrounds[safeTheme];
    const scheme = safeTheme === 'dark' || safeTheme === 'black' ? 'dark' : 'light';
    frame.src = readerUrl + '&theme=' + safeTheme + '&pageTheme=' + encodeURIComponent(pageTheme || 'adaptive') + (id ? '&id=' + encodeURIComponent(id) : '');
    cover.textContent += `html{color-scheme:only ${scheme};background:${backdrop}!important}`;
    frame.style.cssText = `position:fixed;inset:0;width:100%;height:100%;border:0;color-scheme:light dark;z-index:2147483647;background:${backdrop}`;
    document.documentElement.append(frame);
    let opened = false;
    const fallback = () => {
      if (opened || location.href.split('#')[0] !== href) return;
      location.assign(frame.src);
    };
    frame.addEventListener('load', () => {
      opened = true;
      showFormatIcon();
      setTimeout(showFormatIcon, 400);
    });
    frame.addEventListener('error', fallback);
    setTimeout(fallback, 4000);
  };

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg?.type !== 'kodabra:showReader') return;
    show(msg.theme, msg.id, msg.pageTheme);
    reply({ ok: true });
  });

  (async () => {
    try {
      const answer = await chrome.runtime.sendMessage({ type: 'kodabra:shouldOpenPdf', url: href });
      if (answer?.show) show(answer.theme, answer.id, answer.pageTheme);
      else if (!frame) revealNative();
    } catch {
      revealNative();
    }
  })();
})();
