export const SUPPORTED_EXT_MAP = {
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

export function detectSupportedFormat(filename) {
  const clean = String(filename || '').trim().toLowerCase();
  if (!clean) return '';
  if (clean.endsWith('.fb2.zip')) return 'fb2';
  const m = clean.match(/\.([a-z0-9]+)$/);
  return (m && SUPPORTED_EXT_MAP[m[1]]) || '';
}

export function isSupportedDocumentName(filename) {
  return Boolean(detectSupportedFormat(filename));
}

export function filterAndSortDirEntries(entries, { query = '', sortBy = 'name' } = {}) {
  const q = String(query || '').trim().toLowerCase();
  const out = [];
  for (const entry of entries || []) {
    if (!entry || !entry.name || entry.name.startsWith('.')) continue;
    if (entry.kind === 'directory') {
      if (q && !entry.name.toLowerCase().includes(q)) continue;
      out.push({ ...entry });
      continue;
    }
    if (entry.kind === 'file') {
      const format = entry.format || detectSupportedFormat(entry.name);
      if (!format) continue;
      if (q && !entry.name.toLowerCase().includes(q) && !format.toLowerCase().includes(q)) continue;
      out.push({ ...entry, format });
    }
  }

  const cmpName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  out.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1;
    if (a.kind === 'directory') return cmpName(a, b);
    if (sortBy === 'format') {
      const fd = String(a.format || '').localeCompare(String(b.format || ''));
      if (fd !== 0) return fd;
      return cmpName(a, b);
    }
    if (sortBy === 'size') {
      const sd = (Number(b.size) || 0) - (Number(a.size) || 0);
      if (sd !== 0) return sd;
      return cmpName(a, b);
    }
    if (sortBy === 'recent' || sortBy === 'modified') {
      const md = (Number(b.lastModified) || 0) - (Number(a.lastModified) || 0);
      if (md !== 0) return md;
      return cmpName(a, b);
    }
    return cmpName(a, b);
  });

  return out;
}

export function groupHistoryEntries(items, nowMs = Date.now()) {
  const list = [...(items || [])].sort(
    (a, b) => (Number(b.openedAt ?? b.opened) || 0) - (Number(a.openedAt ?? a.opened) || 0),
  );
  const now = new Date(nowMs);
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const DAY = 86400000;
  const startOfYesterday = startOfToday - DAY;
  const startOfWeek = startOfToday - 6 * DAY;

  const buckets = [
    { label: 'Today', items: [] },
    { label: 'Yesterday', items: [] },
    { label: 'Earlier this week', items: [] },
    { label: 'Earlier', items: [] },
  ];

  for (const item of list) {
    const ts = Number(item.openedAt ?? item.opened) || 0;
    if (ts >= startOfToday) buckets[0].items.push(item);
    else if (ts >= startOfYesterday) buckets[1].items.push(item);
    else if (ts >= startOfWeek) buckets[2].items.push(item);
    else buckets[3].items.push(item);
  }

  return buckets.filter((b) => b.items.length > 0);
}

const safeDecodeSeg = (s) => {
  try { return decodeURIComponent(s); }
  catch { return s; }
};

const encodeFileUrlSegs = (prefix, segs) => {
  const encoded = segs.map((seg, i) => (i === 0 && /^[A-Za-z]:$/.test(seg) ? seg : encodeURIComponent(seg)));
  return prefix + encoded.join('/');
};

function parseFileUrlSegments(rawUrl) {
  let val = String(rawUrl || '').trim();
  for (let i = 0; i < 3 && /%25[0-9A-Fa-f]{2}/.test(val); i++) {
    try {
      const dec = decodeURI(val);
      if (dec === val) break;
      val = dec;
    } catch { break; }
  }
  val = val.replace(/\\/g, '/').replace(/\/+$/, '');
  if (/^file:\/\/\//i.test(val)) {
    const rest = val.slice(8);
    const segs = rest.split('/').filter(Boolean).map(safeDecodeSeg);
    return { prefix: 'file:///', segments: segs };
  }
  if (/^file:\/\//i.test(val)) {
    const rest = val.slice(7);
    const segs = rest.split('/').filter(Boolean).map(safeDecodeSeg);
    return { prefix: 'file://', segments: segs };
  }
  return { prefix: '', segments: [] };
}

export function normalizeFolderRootUrl(raw) {
  let val = String(raw || '').trim();
  if (val.length >= 2 && ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")))) {
    val = val.slice(1, -1).trim();
  }
  if (!val) return '';

  if (/^file:\/\//i.test(val)) {
    const { prefix, segments } = parseFileUrlSegments(val);
    if (!prefix) return '';
    return encodeFileUrlSegs(prefix, segments);
  }
  if (/^[A-Za-z]:(?:[\\/]|$)/.test(val)) {
    const drive = val.slice(0, 2);
    const rest = val.slice(2).replace(/\\/g, '/');
    const segs = rest.split('/').filter(Boolean);
    return encodeFileUrlSegs('file:///', [drive, ...segs]);
  }
  if (/^\\\\[^\\]/.test(val)) {
    const segs = val.slice(2).split(/[\\/]+/).filter(Boolean);
    return segs.length ? encodeFileUrlSegs('file://', segs) : '';
  }
  if (val.startsWith('/')) {
    const segs = val.split('/').filter(Boolean);
    return encodeFileUrlSegs('file:///', segs);
  }
  return '';
}

export function buildFolderFileUrl(rootUrl, subSegments) {
  const base = String(rootUrl || '').replace(/\/+$/, '');
  if (!base) return '';
  const tail = (subSegments || [])
    .map((s) => String(s || '').trim())
    .filter(Boolean)
    .map((s) => encodeURIComponent(s));
  return tail.length ? `${base}/${tail.join('/')}` : base;
}

export function inferFolderRootUrl(folderStackNames, candidates, knownItems) {
  const stack = (folderStackNames || []).map((s) => String(s || '').trim()).filter(Boolean);
  if (!stack.length || !candidates?.length || !knownItems?.length) return '';

  for (const known of knownItems) {
    const src = String(known?.source || '');
    if (!/^file:\/\//i.test(src)) continue;
    const { prefix, segments } = parseFileUrlSegments(src);
    if (!prefix || !segments.length) continue;

    const knownFileName = segments[segments.length - 1].toLowerCase();
    const knownSize = Number(known?.size) || 0;

    for (const cand of candidates) {
      const candName = String(cand?.name || '').trim();
      if (!candName || candName.toLowerCase() !== knownFileName) continue;
      const candSize = Number(cand?.size) || 0;
      if (candSize > 0 && knownSize > 0 && candSize !== knownSize) continue;

      const expectedTail = [...stack, candName];
      if (segments.length < expectedTail.length) continue;
      const offset = segments.length - expectedTail.length;
      let match = true;
      for (let i = 0; i < expectedTail.length; i++) {
        if (segments[offset + i].toLowerCase() !== expectedTail[i].toLowerCase()) {
          match = false;
          break;
        }
      }
      if (!match) continue;
      return encodeFileUrlSegs(prefix, segments.slice(0, offset + 1));
    }
  }
  return '';
}

export function candidateRootUrlsForFolderName(folderName, knownItems) {
  const target = String(folderName || '').trim().toLowerCase();
  if (!target || !knownItems?.length) return [];
  const seen = new Set();
  const out = [];
  for (const known of knownItems) {
    const src = String(known?.source || '');
    if (!/^file:\/\//i.test(src)) continue;
    const { prefix, segments } = parseFileUrlSegments(src);
    if (!prefix || segments.length < 2) continue;
    for (let i = 0; i < segments.length - 1; i++) {
      if (segments[i].toLowerCase() === target) {
        const cand = encodeFileUrlSegs(prefix, segments.slice(0, i + 1));
        const key = cand.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          out.push(cand);
        }
      }
    }
  }
  return out;
}

export function parseChromiumDirListing(html, dirUrl) {
  const text = String(html || '');
  const isListing = /addRow\s*\(|<script>\s*start\s*\(/i.test(text);
  const entries = [];
  if (!isListing) return { isListing: false, entries };

  const base = String(dirUrl || '').replace(/\/+$/, '');
  const re = /<script>\s*addRow\(([\s\S]*?)\);\s*<\/script>/gi;
  let m;
  while ((m = re.exec(text)) !== null) {
    let args;
    try {
      args = JSON.parse('[' + m[1] + ']');
    } catch {
      continue;
    }
    if (!Array.isArray(args) || args.length < 3) continue;
    const name = String(args[0] || '').replace(/\/+$/, '');
    if (!name || name === '.' || name === '..' || name.startsWith('.')) continue;

    const relRaw = String(args[1] || '').replace(/^\/+|\/+$/g, '');
    const rel = relRaw || encodeURIComponent(name);
    const fileUrl = base ? `${base}/${rel}` : rel;
    const isDir = Boolean(args[2]);

    if (isDir) {
      entries.push({ name, kind: 'directory', fileUrl, handle: null });
      continue;
    }

    const format = detectSupportedFormat(name);
    if (!format) continue;

    const size = Math.max(0, Number(args[3]) || 0);
    const rawMtime = Number(args[5]) || 0;
    const lastModified = rawMtime > 0 && rawMtime < 1e12 ? rawMtime * 1000 : rawMtime;
    entries.push({ name, kind: 'file', format, size, lastModified, fileUrl, handle: null });
  }

  return { isListing: true, entries };
}


