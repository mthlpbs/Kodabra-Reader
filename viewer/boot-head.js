(() => {
  // A redirect substitution cannot URL-encode a capture. Normalize it before
  // reading any viewer options, including id, src, theme, and open.
  if (/^\?online=https?:\/\//i.test(location.search)) {
    history.replaceState(null, '', location.pathname + '?file=' + encodeURIComponent(location.search.slice(8)) + location.hash);
  }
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
  if (typeof window !== 'undefined' && window.top !== window) {
    if (THEMES.has(launchTheme)) theme = launchTheme;
    const launchPage = new URLSearchParams(location.search).get('pageTheme');
    if (PAGE_THEMES.has(launchPage)) pageChoice = launchPage;
  }

  const root = document.documentElement;
  const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches;
  root.dataset.theme = pageChoice === 'adaptive' ? (prefersDark ? 'dark' : 'light') : theme;
  root.dataset.pageChoice = pageChoice;
  root.dataset.page = pageChoice === 'adaptive' ? 'light' : pageChoice;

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

  // Paint the browser chrome from the reader theme before the viewer script loads.
  const themeChrome = { light: '#eceef3', sepia: '#ece2cd', parchment: '#ebe3d5', dark: '#2b2b2b', black: '#000000' };
  const themeWorkspace = { dark: '#323234', black: '#19191b' };
  const resolved = root.dataset.theme;
  const opening = root.dataset.openingDocument === 'true';
  const scheme = resolved === 'dark' || resolved === 'black' ? 'dark' : 'light';
  const color = opening && themeWorkspace[resolved]
    ? themeWorkspace[resolved]
    : resolved === 'black'
      ? '#24252a'
      : themeChrome[resolved] || themeChrome.light;
  const themeMeta = document.querySelector('meta[name="theme-color"]');
  const schemeMeta = document.querySelector('meta[name="color-scheme"]');
  if (themeMeta) themeMeta.content = color;
  if (schemeMeta) schemeMeta.content = 'only ' + scheme;
  document.title = docTitle ? `${docTitle} — Kodabra` : 'Kodabra Reader';

  const link = document.createElement('link');
  link.id = 'favicon';
  link.rel = 'icon';
  link.type = 'image/png';
  link.href = fmt ? `../icons/formats/${fmt}.png` : '../icons/icon128.png';
  document.head.appendChild(link);
})();
