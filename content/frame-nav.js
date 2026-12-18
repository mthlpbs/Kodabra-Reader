// Runs in the page so the web sheet can go back, forward, and refresh.
// A cross-origin parent cannot touch iframe history itself.
(() => {
  const parentOrigin = location.ancestorOrigins && location.ancestorOrigins[0];
  const extensionParent = !!(parentOrigin && parentOrigin.indexOf('chrome-extension://') === 0);
  if (!extensionParent && window.name !== 'kodabra-search') return;
  if (location.protocol === 'about:') return;
  const replyOrigin = parentOrigin || '*';

  const nav = globalThis.navigation;
  let lastIcon = '';
  function reportIcon() {
    if (location.protocol !== 'https:' || document.readyState === 'loading') return;
    const icon = [...document.querySelectorAll('link[rel~="icon" i]')]
      .find(link => link.href.startsWith(location.origin + '/'))?.href || location.origin + '/favicon.ico';
    if (lastIcon === icon) return;
    lastIcon = icon;
    // Some sites serve their icons only to same-origin documents.
    const image = new Image();
    image.onload = () => {
      if (lastIcon !== icon) return;
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 48;
      try {
        canvas.getContext('2d').drawImage(image, 0, 0, 48, 48);
        parent.postMessage({ source: 'kodabra-frame', type: 'icon', png: canvas.toDataURL() }, replyOrigin);
      } catch { /* Redirects across origins can prevent canvas export. */ }
    };
    image.src = icon;
  }
  addEventListener('DOMContentLoaded', reportIcon, { once: true });
  const report = () => {
    reportIcon();
    let back = false;
    let forward = false;
    try {
      if (nav) {
        back = !!nav.canGoBack;
        forward = !!nav.canGoForward;
      }
    } catch { /* the buttons stay disabled */ }
    const icon = document.querySelector('link[rel~="icon" i]')?.href;
    parent.postMessage({ source: 'kodabra-frame', type: 'nav', back, forward, icon }, replyOrigin);
  };
  const go = (dir) => {
    // history works after the click has crossed into this frame. navigation.back()
    // rejects unless the gesture happened in this document.
    if (dir === 'back') history.back();
    else history.forward();
  };

  addEventListener('message', (e) => {
    if (e.source !== parent) return;
    if (parentOrigin && e.origin !== parentOrigin) return;
    const data = e.data;
    if (!data || data.source !== 'kodabra-sheet') return;
    if (data.type === 'back') go('back');
    else if (data.type === 'forward') go('forward');
    else if (data.type === 'reload') location.reload();
    else if (data.type === 'query') report();
  });
  nav?.addEventListener?.('currententrychange', report);
  addEventListener('pageshow', report);
  addEventListener('pagehide', () => {
    parent.postMessage({ source: 'kodabra-frame', type: 'loading' }, replyOrigin);
  });
  report();
})();
