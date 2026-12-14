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

export function isRasterImageBytes(u8) {
  if (!u8 || u8.length < 12) return false;
  if (u8[0] === 0xff && u8[1] === 0xd8 && u8[2] === 0xff) return true; // JPEG
  if (u8[0] === 0x89 && u8[1] === 0x50 && u8[2] === 0x4e && u8[3] === 0x47) return true; // PNG
  if (u8[0] === 0x47 && u8[1] === 0x49 && u8[2] === 0x46 && u8[3] === 0x38) return true; // GIF
  if (u8[0] === 0x52 && u8[1] === 0x49 && u8[2] === 0x46 && u8[3] === 0x46 &&
      u8[8] === 0x57 && u8[9] === 0x45 && u8[10] === 0x42 && u8[11] === 0x50) return true; // WebP
  return false;
}

export function extractMobiCoverBytes(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || 0);
  if (u8.length < 86) return null;
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const numRecords = dv.getUint16(76, false);
  if (!numRecords || 78 + numRecords * 8 > u8.length) return null;

  const offs = [];
  for (let i = 0; i < numRecords; i++) {
    offs.push(dv.getUint32(78 + i * 8, false));
  }
  const rec = (idx) => {
    if (idx < 0 || idx >= numRecords) return null;
    const start = offs[idx];
    const end = idx + 1 < numRecords ? offs[idx + 1] : u8.length;
    if (start >= u8.length || end <= start || end > u8.length) return null;
    return u8.subarray(start, end);
  };

  const r0 = rec(0);
  if (!r0 || r0.length < 0x84) return null;
  if (r0[16] !== 0x4d || r0[17] !== 0x4f || r0[18] !== 0x42 || r0[19] !== 0x49) return null; // 'MOBI'
  const d0 = new DataView(r0.buffer, r0.byteOffset, r0.byteLength);
  const mobiLen = d0.getUint32(20, false);
  const firstImage = d0.getUint32(0x6c, false);
  if (firstImage === 0xffffffff || firstImage >= numRecords) return null;

  let coverOff = -1;
  let thumbOff = -1;
  const exthFlags = d0.getUint32(0x80, false);
  if (exthFlags & 0x40) {
    const eo = 16 + mobiLen;
    if (eo + 12 <= r0.length && r0[eo] === 0x45 && r0[eo + 1] === 0x58 && r0[eo + 2] === 0x54 && r0[eo + 3] === 0x48) {
      const cnt = d0.getUint32(eo + 8, false);
      let p = eo + 12;
      for (let i = 0; i < cnt && p + 8 <= r0.length; i++) {
        const type = d0.getUint32(p, false);
        const len = d0.getUint32(p + 4, false);
        if (len < 8 || p + len > r0.length) break;
        if (type === 201 && len >= 12) coverOff = d0.getUint32(p + 8, false);
        else if (type === 202 && len >= 12 && thumbOff < 0) thumbOff = d0.getUint32(p + 8, false);
        p += len;
      }
    }
  }

  for (const off of [coverOff, thumbOff]) {
    if (off >= 0 && firstImage + off < numRecords) {
      const img = rec(firstImage + off);
      if (isRasterImageBytes(img)) return img;
    }
  }
  const limit = Math.min(numRecords, firstImage + 8);
  for (let i = firstImage; i < limit; i++) {
    const img = rec(i);
    if (isRasterImageBytes(img)) return img;
  }
  return null;
}

export function extractCbrStoredCoverBytes(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || 0);
  if (u8.length < 16) return null;

  const isRar5 = u8[0] === 0x52 && u8[1] === 0x61 && u8[2] === 0x72 && u8[3] === 0x21 &&
                 u8[4] === 0x1a && u8[5] === 0x07 && u8[6] === 0x01 && u8[7] === 0x00;
  const isRar4 = !isRar5 && u8[0] === 0x52 && u8[1] === 0x61 && u8[2] === 0x72 && u8[3] === 0x21 &&
                 u8[4] === 0x1a && u8[5] === 0x07 && u8[6] === 0x00;

  const images = new Map();
  const dec = new TextDecoder('utf-8', { fatal: false });

  if (isRar4) {
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    let pos = 7;
    while (pos + 7 <= u8.length) {
      const headType = u8[pos + 2];
      const flags = dv.getUint16(pos + 3, true);
      const headSize = dv.getUint16(pos + 5, true);
      if (headSize < 7 || pos + headSize > u8.length) break;
      let addSize = 0;
      if ((flags & 0x8000) || headType === 0x74) {
        if (pos + 11 > u8.length) break;
        addSize = dv.getUint32(pos + 7, true);
        if (headType === 0x74 && (flags & 0x0100) && pos + 36 <= u8.length) {
          const highPack = dv.getUint32(pos + 32, true);
          addSize += highPack * 0x100000000;
        }
      }
      if (headType === 0x7b) break; // end of archive
      if (headType === 0x74 && headSize >= 32 && pos + 32 <= u8.length) {
        const method = u8[pos + 25];
        const nameSize = dv.getUint16(pos + 26, true);
        const nameOff = pos + ((flags & 0x0100) ? 40 : 32);
        if (nameOff + nameSize <= pos + headSize) {
          const rawName = dec.decode(u8.subarray(nameOff, nameOff + nameSize)).split('\0')[0].replace(/\\/g, '/');
          const dataStart = pos + headSize;
          const dataEnd = dataStart + addSize;
          if (method === 0x30 && addSize > 0 && dataEnd <= u8.length && !(flags & 0x00e0 === 0x00e0)) {
            const slice = u8.subarray(dataStart, dataEnd);
            if (!images.has(rawName) && isRasterImageBytes(slice)) images.set(rawName, slice);
          }
        }
      }
      pos += headSize + addSize;
    }
  } else if (isRar5) {
    const readVint = (p) => {
      let val = 0n;
      let shift = 0n;
      let cur = p;
      while (cur < u8.length && cur - p < 10) {
        const b = u8[cur++];
        val |= BigInt(b & 0x7f) << shift;
        if (!(b & 0x80)) return { val: Number(val), next: cur };
        shift += 7n;
      }
      return null;
    };
    let pos = 8;
    while (pos + 7 <= u8.length) {
      let cur = pos + 4; // skip CRC32
      const hsz = readVint(cur);
      if (!hsz || hsz.val <= 0) break;
      const bodyStart = hsz.next;
      const headEnd = bodyStart + hsz.val;
      if (headEnd > u8.length) break;
      cur = bodyStart;
      const htype = readVint(cur); if (!htype) break; cur = htype.next;
      const hflags = readVint(cur); if (!hflags) break; cur = hflags.next;
      let extraSize = 0;
      if (hflags.val & 0x01) {
        const ex = readVint(cur); if (!ex) break; cur = ex.next; extraSize = ex.val;
      }
      let dataSize = 0;
      if (hflags.val & 0x02) {
        const ds = readVint(cur); if (!ds) break; cur = ds.next; dataSize = ds.val;
      }
      if (htype.val === 5) break; // ENDARC
      if (htype.val === 2 && dataSize > 0 && headEnd + dataSize <= u8.length) {
        const fflags = readVint(cur); if (fflags) {
          cur = fflags.next;
          const unp = readVint(cur); if (unp) {
            cur = unp.next;
            const attrs = readVint(cur); if (attrs) {
              cur = attrs.next;
              if (fflags.val & 0x02) cur += 4;
              if (fflags.val & 0x04) cur += 4;
              const comp = readVint(cur); if (comp) {
                cur = comp.next;
                const hostOs = readVint(cur); if (hostOs) {
                  cur = hostOs.next;
                  const nameLen = readVint(cur);
                  if (nameLen && nameLen.next + nameLen.val <= headEnd - extraSize) {
                    const name = dec.decode(u8.subarray(nameLen.next, nameLen.next + nameLen.val)).replace(/\\/g, '/');
                    const method = (comp.val >> 7) & 0x07;
                    if (method === 0 && !(fflags.val & 0x01)) {
                      const slice = u8.subarray(headEnd, headEnd + dataSize);
                      if (!images.has(name) && isRasterImageBytes(slice)) images.set(name, slice);
                    }
                  }
                }
              }
            }
          }
        }
      }
      pos = headEnd + dataSize;
    }
  }

  if (!images.size) return null;
  const pick = pickComicCoverName([...images.keys()]);
  return pick ? images.get(pick) : null;
}
