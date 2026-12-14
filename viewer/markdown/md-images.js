// Online & offline Markdown image classification, URL rewriting, MIME inference, and hydration helpers.

const EXT_MIME = {
  svg: 'image/svg+xml',
  svgz: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  jfif: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  heic: 'image/heic',
  heif: 'image/heif',
  jxl: 'image/jxl',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
};

const GENERIC_CONTENT_TYPES = new Set(['', 'text/plain', 'application/octet-stream', 'binary/octet-stream']);

export function classifyImageSource(rawSrc) {
  const s = String(rawSrc ?? '').trim();
  if (!s || s === '#') return 'empty';
  if (/^data:/i.test(s)) return 'data';
  if (/^blob:/i.test(s)) return 'blob';
  if (/^https?:\/\//i.test(s)) return 'http';
  if (/^file:/i.test(s) || /^[A-Za-z]:[\\/]/.test(s)) return 'file';
  return 'relative';
}

export function rewriteOnlineImageUrl(url) {
  const s = String(url ?? '').trim();
  if (!s) return s;
  try {
    const u = new URL(s);
    if (u.hostname.toLowerCase() === 'github.com') {
      const m = /^\/([^/]+)\/([^/]+)\/blob\/(.+)$/.exec(u.pathname);
      if (m) {
        u.searchParams.delete('plain');
        if (u.searchParams.get('raw') === 'true' || u.searchParams.get('raw') === '1') {
          u.searchParams.delete('raw');
        }
        const search = u.searchParams.toString();
        return `https://raw.githubusercontent.com/${m[1]}/${m[2]}/${m[3]}${search ? '?' + search : ''}${u.hash}`;
      }
    }
  } catch {
    // Keep invalid URLs untouched
  }
  return s;
}

export function mimeTypeForImagePath(urlOrPath, contentType = '', bytes = null) {
  const ct = String(contentType ?? '').split(';')[0].trim().toLowerCase();
  const cleanPath = String(urlOrPath ?? '').split(/[?#]/)[0];
  const extMatch = /\.([A-Za-z0-9]+)$/.exec(cleanPath);
  const extType = extMatch ? (EXT_MIME[extMatch[1].toLowerCase()] || '') : '';

  if (bytes && bytes.byteLength) {
    const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const headLen = Math.min(view.length, 512);
    let head = '';
    for (let i = 0; i < headLen; i++) head += String.fromCharCode(view[i]);
    if (/^\s*(?:<\?xml\b[\s\S]*?)?<svg[\s>]/i.test(head)) {
      return 'image/svg+xml';
    }
  }

  if (extType === 'image/svg+xml' && (!ct || GENERIC_CONTENT_TYPES.has(ct) || ct === 'text/xml' || ct === 'application/xml')) {
    return 'image/svg+xml';
  }
  if (ct && !GENERIC_CONTENT_TYPES.has(ct)) return ct;
  if (extType) return extType;
  return ct || 'application/octet-stream';
}

export function normalizeRelativeAssetPath(rawPath, baseSegs = []) {
  let s = String(rawPath ?? '').trim().split(/[?#]/)[0];
  if (!s) return null;
  const rooted = /^[\\/]/.test(s);
  try {
    s = decodeURIComponent(s);
  } catch {
    // Keep raw string when percent-encoding is partial
  }
  s = s.replace(/\\/g, '/');
  const rawParts = s.split('/');
  const parts = rooted ? [] : [...(baseSegs || [])];
  for (const seg of rawParts) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (!parts.length) return null;
      parts.pop();
      continue;
    }
    parts.push(seg);
  }
  return parts.length ? parts : null;
}

export function inferRepoRawBaseUrls(markdownSource) {
  const src = String(markdownSource ?? '');
  if (!src) return [];
  const counts = new Map();
  const record = (owner, repo, ref = '') => {
    const cleanOwner = String(owner || '').trim();
    const cleanRepo = String(repo || '').trim().replace(/\.git$/i, '');
    if (!cleanOwner || !cleanRepo) return;
    const key = `${cleanOwner}/${cleanRepo}`;
    let entry = counts.get(key);
    if (!entry) {
      entry = { count: 0, refs: new Set() };
      counts.set(key, entry);
    }
    entry.count++;
    const cleanRef = String(ref || '').trim();
    if (cleanRef && cleanRef.toUpperCase() !== 'HEAD') entry.refs.add(cleanRef);
  };

  const patterns = [
    [/https?:\/\/img\.shields\.io\/github\/(?:v\/release|v\/tag|package-json\/v|license|stars|forks|issues|actions\/workflow\/status|downloads|last-commit|commit-activity|release-date)\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/gi, false],
    [/https?:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/(?:releases|issues|discussions|pulls|actions|wiki|commits|compare)\b/gi, false],
    [/https?:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/(?:blob|tree|raw)\/([^/\s)#"'?]+)/gi, true],
    [/https?:\/\/raw\.githubusercontent\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/([^/\s)#"'?]+)\//gi, true],
    [/git\s+clone\s+(?:https?:\/\/github\.com\/|git@github\.com:)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?(?=$|[\s`"'])/gi, false],
  ];

  for (const [re, hasRef] of patterns) {
    let m;
    while ((m = re.exec(src))) {
      record(m[1], m[2], hasRef ? m[3] : '');
    }
  }

  let bestKey = '';
  let bestEntry = null;
  for (const [key, entry] of counts) {
    if (!bestEntry || entry.count > bestEntry.count) {
      bestKey = key;
      bestEntry = entry;
    }
  }
  if (!bestKey || !bestEntry) return [];

  const bases = new Set();
  for (const ref of bestEntry.refs) {
    bases.add(`https://raw.githubusercontent.com/${bestKey}/${ref}/`);
  }
  bases.add(`https://raw.githubusercontent.com/${bestKey}/HEAD/`);
  return [...bases];
}

export function ensureSvgNamespace(buf, type) {
  if (type !== 'image/svg+xml') return buf;
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const head = new TextDecoder().decode(bytes.subarray(0, Math.min(bytes.length, 512)));
  const m = /<svg\b([^>]*)>/i.exec(head);
  if (!m || /\bxmlns\s*=/i.test(m[1])) return buf;
  const full = new TextDecoder().decode(bytes);
  const patched = full.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  return new TextEncoder().encode(patched);
}

export async function fetchImageBlobUrl(url, { fetchImpl = globalThis.fetch } = {}) {
  const isFile = /^file:/i.test(url);
  const res = isFile
    ? await fetchImpl(url)
    : await fetchImpl(url, { credentials: 'omit', referrerPolicy: 'no-referrer' });
  if (!res || (!res.ok && !(isFile && res.status === 0))) {
    throw new Error(`HTTP ${res?.status ?? 0}`);
  }
  const buf = await res.arrayBuffer();
  const bytes = new Uint8Array(buf);
  const rawCt = res.headers?.get?.('content-type') || '';
  const cleanCt = rawCt.split(';')[0].trim().toLowerCase();
  const type = mimeTypeForImagePath(url, rawCt, bytes);
  if (cleanCt === 'text/html' && type !== 'image/svg+xml') {
    throw new Error('Unexpected HTML response for image');
  }
  const payload = ensureSvgNamespace(buf, type);
  return URL.createObjectURL(new Blob([payload], { type }));
}

export async function readImageFromDirHandle(dirHandle, rawPath, baseSegs = []) {
  const parts = normalizeRelativeAssetPath(rawPath, baseSegs);
  if (!dirHandle || !parts?.length) {
    throw new Error('Invalid local image path');
  }
  let cur = dirHandle;
  for (let i = 0; i < parts.length - 1; i++) {
    cur = await cur.getDirectoryHandle(parts[i]);
  }
  const fh = await cur.getFileHandle(parts[parts.length - 1]);
  const file = await fh.getFile();
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  const type = mimeTypeForImagePath(parts[parts.length - 1], file.type || '', bytes);
  const payload = ensureSvgNamespace(buf, type);
  return URL.createObjectURL(new Blob([payload], { type }));
}
