export function thumbCacheKey({ format, name, size, lastModified } = {}) {
  return `${format || ''}|${name || ''}|${Number(size) || 0}|${Number(lastModified) || 0}`;
}

export function isLandscapeDimensions(width, height) {
  const w = Number(width);
  const h = Number(height);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return false;
  return w > h * 1.05;
}

const IMAGE_EXT_RE = /\.(?:jpe?g|png|webp|gif|bmp)$/i;

export function pickComicCoverName(entryNames) {
  const images = [];
  for (const raw of entryNames || []) {
    const name = String(raw || '');
    if (!name || name.endsWith('/')) continue;
    if (/^__MACOSX\//i.test(name)) continue;
    const base = name.split('/').pop() || '';
    if (!base || base.startsWith('.')) continue;
    if (IMAGE_EXT_RE.test(base)) images.push(name);
  }
  if (!images.length) return '';
  images.sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
  return images[0];
}

function parseTagAttrs(tag) {
  const attrs = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(tag)) !== null) {
    attrs[m[1].toLowerCase()] = m[2] != null ? m[2] : (m[3] || '');
  }
  return attrs;
}

function resolveZipHref(baseDir, rel) {
  if (!rel) return '';
  const cleanRel = String(rel).split(/[?#]/)[0].trim();
  if (!cleanRel) return '';
  try {
    return decodeURIComponent(new URL(cleanRel, 'http://e/' + baseDir).pathname.slice(1));
  } catch {
    return (baseDir + cleanRel).replace(/^\.\//, '');
  }
}

export function pickEpubCoverHref(opfText, opfPath = '') {
  const text = String(opfText || '');
  if (!text) return '';
  const opfStr = String(opfPath || '');
  const slash = opfStr.lastIndexOf('/');
  const baseDir = slash >= 0 ? opfStr.slice(0, slash + 1) : '';

  const items = [];
  const itemRe = /<(?:[a-zA-Z0-9_]+:)?item\b([^>]*?)\/?\s*>/gi;
  let m;
  while ((m = itemRe.exec(text)) !== null) {
    items.push(parseTagAttrs(m[1]));
  }

  // 1. EPUB 3: properties="cover-image"
  for (const it of items) {
    const props = String(it.properties || '').toLowerCase().split(/\s+/).filter(Boolean);
    if (props.includes('cover-image') && it.href) {
      return resolveZipHref(baseDir, it.href);
    }
  }

  // 2. EPUB 2: <meta name="cover" content="ID">
  const metaRe = /<(?:[a-zA-Z0-9_]+:)?meta\b([^>]*?)\/?\s*>/gi;
  while ((m = metaRe.exec(text)) !== null) {
    const meta = parseTagAttrs(m[1]);
    if (String(meta.name || '').toLowerCase() === 'cover' && meta.content) {
      const target = items.find((it) => it.id === meta.content);
      if (target?.href) return resolveZipHref(baseDir, target.href);
    }
  }

  // 3. Manifest item with image/* media-type and "cover" in id or href
  for (const it of items) {
    const mt = String(it['media-type'] || '').toLowerCase();
    if (!mt.startsWith('image/') || !it.href) continue;
    if (/cover/i.test(it.id || '') || /cover/i.test(it.href)) {
      return resolveZipHref(baseDir, it.href);
    }
  }

  return '';
}
