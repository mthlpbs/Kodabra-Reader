// Hides ads in pages framed by the reader. Other sites are left alone.
(() => {
  const parentOrigin = location.ancestorOrigins && location.ancestorOrigins[0];
  if (!parentOrigin || parentOrigin.indexOf('chrome-extension://') !== 0) return;
  if (location.protocol === 'about:') return;

  const QUICK = [
    '#tads', '#tadsb', '#bottomads', '#tvcap', '#atvcap', '#taw',
    '.commercial-unit-desktop-top', '.commercial-unit-desktop-bottom',
    '[data-text-ad]', '.ads-ad', 'ins.adsbygoogle', 'iframe[id^="google_ads"]',
    '[id^="div-gpt-ad"]', '[aria-label="Ads"]', '[aria-label="Advertisement"]',
  ].join(',') + '{display:none!important}';

  const root = () => document.head || document.documentElement;
  const style = (id) => {
    let el = document.getElementById(id);
    if (el) return el;
    el = document.createElement('style');
    el.id = id;
    root()?.append(el);
    return el;
  };
  const paint = () => {
    const el = style('kodabra-shield-quick');
    if (el) el.textContent = QUICK;
  };
  paint();
  document.addEventListener('readystatechange', paint);

  const ask = (type, extra) => new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage({ type, url: location.href, ...extra }, (res) => {
        if (chrome.runtime.lastError) resolve(null);
        else resolve(res || null);
      });
    } catch { resolve(null); }
  });

  const applyEngine = async () => {
    const res = await ask('shield:cosmetics');
    const el = style('kodabra-shield');
    if (el && res?.css) el.textContent = res.css;
  };

  const tokens = () => {
    const classes = new Set();
    const ids = new Set();
    for (const el of document.querySelectorAll('[class],[id]')) {
      if (el.id && ids.size < 1500) ids.add(el.id);
      if (classes.size < 1500) for (const name of el.classList) classes.add(name);
    }
    return { classes: [...classes].join('\n'), ids: [...ids].join('\n') };
  };

  let genericTimer = 0;
  const applyGeneric = () => {
    clearTimeout(genericTimer);
    genericTimer = setTimeout(async () => {
      const res = await ask('shield:generic', tokens());
      const el = style('kodabra-shield-generic');
      if (el && res?.css) el.textContent = res.css;
    }, 180);
  };

  const kindOf = (el) => {
    const tag = el.localName;
    if (tag === 'img') return 'image';
    if (tag === 'script') return 'script';
    if (tag === 'iframe') return 'subdocument';
    if (tag === 'link') return 'stylesheet';
    if (tag === 'video' || tag === 'audio' || tag === 'source') return 'media';
    return 'other';
  };

  let urlTimer = 0;
  const stripBlocked = () => {
    clearTimeout(urlTimer);
    urlTimer = setTimeout(async () => {
      const lines = [];
      const nodes = document.querySelectorAll('script[src],img[src],iframe[src],video[src],audio[src],source[src],link[rel="stylesheet"][href]');
      for (const el of nodes) {
        if (lines.length >= 250) break;
        const url = el.src || el.href;
        if (!url || !/^https?:/i.test(url)) continue;
        lines.push(kindOf(el) + ' ' + url);
      }
      if (!lines.length) return;
      const res = await ask('shield:filter', { lines: lines.join('\n') });
      if (!res?.blocked) return;
      const blocked = new Set(res.blocked.split('\n'));
      for (const el of nodes) {
        const url = el.src || el.href;
        if (url && blocked.has(url)) el.remove();
      }
    }, 120);
  };

  applyEngine();
  applyGeneric();
  stripBlocked();
  addEventListener('DOMContentLoaded', () => { applyEngine(); applyGeneric(); stripBlocked(); });
  const watch = new MutationObserver(() => { applyGeneric(); stripBlocked(); });
  const arm = () => {
    const host = document.documentElement;
    if (!host) return;
    watch.observe(host, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'id', 'src', 'href'] });
  };
  if (document.documentElement) arm();
  else document.addEventListener('readystatechange', arm, { once: true });
})();
