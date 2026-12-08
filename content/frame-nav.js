// Runs in the page so the web sheet can go back, forward, and refresh.
// A cross-origin parent cannot touch iframe history itself.
(() => {
  const parentOrigin = location.ancestorOrigins && location.ancestorOrigins[0];
  if (!parentOrigin || parentOrigin.indexOf('chrome-extension://') !== 0) return;
  if (location.protocol === 'about:') return;

  const nav = globalThis.navigation;
  const report = () => {
    let back = false;
    let forward = false;
    try {
      if (nav) {
        back = !!nav.canGoBack;
        forward = !!nav.canGoForward;
      }
    } catch { /* the buttons stay disabled */ }
    parent.postMessage({ source: 'kodabra-frame', type: 'nav', back, forward }, parentOrigin);
  };
  const go = (dir) => {
    // history works after the click has crossed into this frame. navigation.back()
    // rejects unless the gesture happened in this document.
    if (dir === 'back') history.back();
    else history.forward();
  };

  addEventListener('message', (e) => {
    if (e.source !== parent || e.origin !== parentOrigin) return;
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
    parent.postMessage({ source: 'kodabra-frame', type: 'loading' }, parentOrigin);
  });
  report();
})();
