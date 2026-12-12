(() => {
  const THEMES = new Set(['light', 'sepia', 'parchment', 'dark', 'black']);
  const PAGE_THEMES = new Set(['adaptive', 'light', 'sepia', 'parchment', 'dark', 'black']);
  const EXT_MAP = {
    pdf: 'pdf',
    epub: 'epub',
    mobi: 'mobi',
    prc: 'mobi',
    azw: 'mobi',
    fb2: 'fb2',
    fbz: 'fb2',
    cbz: 'cbz',
    cbr: 'cbr',
    cb7: 'cbr',
    md: 'md',
    markdown: 'md',
    mdown: 'md',
    mkd: 'md',
    mkdn: 'md',
    txt: 'txt',
  };
  const FORMATS = new Set(['pdf', 'epub', 'mobi', 'fb2', 'cbz', 'cbr', 'md', 'txt']);

  const safeDecode = (s) => {
    try { return decodeURIComponent(s); }
    catch { return s; }
  };

  const extractFormat = (raw) => {
    if (!raw) return '';
    const clean = safeDecode(String(raw).trim().split(/[?#]/)[0]).toLowerCase();
    if (clean.endsWith('.fb2.zip')) return 'fb2';
    const m = clean.match(/\.([a-z0-9]+)$/);
    return (m && EXT_MAP[m[1]]) || '';
  };

  const extractFilename = (raw) => {
    if (!raw) return '';
    const clean = String(raw).trim().split(/[?#]/)[0].replace(/[\\/]+$/, '');
    if (!clean) return '';
    const seg = clean.split(/[\\/]/).pop() || '';
    return seg ? safeDecode(seg) : '';
  };

  let theme = 'light';
  let pageChoice = 'adaptive';
  try {
    const savedTheme = localStorage.getItem('kodabra:theme');
    if (savedTheme && THEMES.has(savedTheme)) theme = savedTheme;
    const savedPage = localStorage.getItem('kodabra:pageTheme');
    if (savedPage && PAGE_THEMES.has(savedPage)) pageChoice = savedPage;
  } catch {}

  // Embedded readers can have partitioned localStorage. The host passes the current theme.
  const launchTheme = new URLSearchParams(location.search).get('theme');
  if (THEMES.has(launchTheme) && typeof window !== 'undefined' && window.top !== window) theme = launchTheme;

  const root = document.documentElement;
  root.dataset.theme = theme;
  root.dataset.pageChoice = pageChoice;
  const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches;
  const adaptive = theme === 'black' ? 'black' : (prefersDark || theme === 'dark' ? 'dark' : 'light');
  root.dataset.page = pageChoice === 'adaptive' ? adaptive : pageChoice;

  let fmt = '';
  let docTitle = '';
  try {
    const params = new URLSearchParams(location.search);
    const fileParam = params.get('file') || '';
    const srcParam = params.get('src') || '';
    const pathParam = params.get('path') || '';
    const id = params.get('id') || '';
    if (fileParam || id) root.dataset.openingDocument = 'true';

    fmt = extractFormat(fileParam) || extractFormat(srcParam) || extractFormat(pathParam);
    if (!fmt && id) {
      const cachedFmt = localStorage.getItem('kodabra:fmt:' + id);
      if (cachedFmt && FORMATS.has(cachedFmt)) fmt = cachedFmt;
    }

    if (id) {
      docTitle = localStorage.getItem('kodabra:title:' + id) || '';
    }
    if (!docTitle) {
      docTitle = extractFilename(srcParam) || extractFilename(fileParam) || extractFilename(pathParam);
    }
  } catch {}

  if (root.dataset.openingDocument && fmt !== 'pdf' && document.querySelector) {
    document.querySelector('meta[name="theme-color"]').content = prefersDark ? '#1a1a1e' : '#fbfbfd';
    document.querySelector('meta[name="color-scheme"]').content = prefersDark ? 'only dark' : 'only light';
  }
  document.title = docTitle ? `${docTitle} — Kodabra` : 'Kodabra Reader';

  const link = document.createElement('link');
  link.id = 'favicon';
  link.rel = 'icon';
  link.type = 'image/png';
  link.href = fmt ? `../icons/formats/${fmt}.png` : '../icons/icon128.png';
  document.head.appendChild(link);
})();
