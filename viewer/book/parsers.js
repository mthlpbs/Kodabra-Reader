// eBook parsers → common model
// Book = { title, author, lang, cover, chapters:[{title, node:HTMLElement, text}], toc:[{title, ch, anchor, level}], urls:[] }
import { esc } from '../util.js';
import { readerStyleValue } from './book-style.js';
export { readerStyleValue };

const KEEP_CSS = new Set(['text-align', 'font-style', 'font-weight', 'font-variant', 'text-indent', 'text-transform', 'vertical-align',
  'margin-left', 'margin-right', 'margin-top', 'margin-bottom', 'padding-left', 'padding-right', 'float', 'clear', 'width', 'max-width',
  'list-style-type', 'border-top', 'border-bottom', 'font-size']);
const SVG_KEEP_CSS = new Set(['fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity',
  'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray', 'stroke-dashoffset', 'stroke-miterlimit',
  'opacity', 'color', 'stop-color', 'stop-opacity', 'font-family', 'font-size', 'font-weight', 'font-style',
  'text-anchor', 'dominant-baseline', 'display', 'visibility', 'transform', 'transform-origin',
  'vector-effect', 'paint-order', 'mix-blend-mode']);
const DROP_TAGS = 'script,style,link,meta,iframe,object,embed,form,input,button,textarea,select,base,noscript,title,head';

function safeSvgStyleValue(value) {
  if (!value) return '';
  if (/expression\s*\(/i.test(value)) return '';
  if (/url\s*\(\s*["']?\s*(?:https?:|javascript:)/i.test(value)) return '';
  return value;
}

function cleanNode(root) {
  root.querySelectorAll(DROP_TAGS).forEach((e) => e.remove());
  for (const el of root.querySelectorAll('*')) {
    for (const a of [...el.attributes]) {
      const n = a.name.toLowerCase();
      if (n.startsWith('on') || n === 'srcdoc' || n === 'formaction') el.removeAttribute(a.name);
      else if ((n === 'href' || n === 'src' || n === 'xlink:href') && /^\s*javascript:/i.test(a.value)) el.removeAttribute(a.name);
    }
    if (el.hasAttribute('style')) {
      const inSvg = !!el.closest('svg');
      const keep = [];
      for (const p of [...el.style]) {
        if (!KEEP_CSS.has(p) && !(inSvg && SVG_KEEP_CSS.has(p))) continue;
        const raw = el.style.getPropertyValue(p);
        const value = inSvg ? safeSvgStyleValue(raw) : readerStyleValue(p, raw);
        if (value) keep.push(`${p}:${value}`);
      }
      keep.length ? el.setAttribute('style', keep.join(';')) : el.removeAttribute('style');
    }
  }
  return root;
}
function scopeCss(cssText, scope) {
  let sheet; try { sheet = new CSSStyleSheet(); sheet.replaceSync(cssText.replace(/@import[^;]+;/g, '')); } catch { return ''; }
  let out = '';
  const walk = (rules) => {
    for (const r of rules) {
      if (r instanceof CSSStyleRule) {
        const decl = [];
        const declNoSize = [];
        for (const p of [...r.style]) {
          if (!KEEP_CSS.has(p)) continue;
          const value = readerStyleValue(p, r.style.getPropertyValue(p));
          if (!value) continue;
          const item = `${p}:${value}`;
          decl.push(item);
          if (p !== 'font-size') declNoSize.push(item);
        }
        if (!decl.length) continue;
        const rootSels = [];
        const childSels = [];
        for (const raw of r.selectorText.split(',')) {
          const rest = raw.trim().replace(/^(?:html|body)\b\s*/i, '');
          if (!rest) rootSels.push(scope);
          else childSels.push(`${scope} ${rest}`);
        }
        if (rootSels.length && declNoSize.length) out += `${rootSels.join(',')}{${declNoSize.join(';')}}\n`;
        if (childSels.length) out += `${childSels.join(',')}{${decl.join(';')}}\n`;
      } else if (r.cssRules && /media/i.test(r.constructor.name) && /screen|all/.test(r.conditionText || 'all')) walk(r.cssRules);
    }
  };
  walk(sheet.cssRules);
  return out;
}
const imgType = (b) => b[0] === 0xff && b[1] === 0xd8 ? 'image/jpeg' : b[0] === 0x89 && b[1] === 0x50 ? 'image/png' : b[0] === 0x47 && b[1] === 0x49 ? 'image/gif' : b[0] === 0x42 && b[1] === 0x4d ? 'image/bmp' : (b[0] === 0x3c || b[0] === 0xef) ? 'image/svg+xml' : 'image/webp';

/* ======================= EPUB ======================= */
export async function parseEpub(buf) {
  const zip = await JSZip.loadAsync(buf);
  const urls = [];
  const fileOf = (p) => zip.file(p) || zip.file(decodeURIComponent(p)) || zip.file(Object.keys(zip.files).find((k) => k.toLowerCase() === p.toLowerCase()) || '\0');
  const text = async (p) => { const f = fileOf(p); if (!f) throw new Error('Missing file in EPUB: ' + p); return f.async('string'); };
  const xml = (s, type = 'application/xml') => new DOMParser().parseFromString(s, type);
  const resolve = (base, rel) => { try { return decodeURIComponent(new URL(rel, 'http://e/' + base).pathname.slice(1)); } catch { return rel; } };
  const dir = (p) => p.includes('/') ? p.slice(0, p.lastIndexOf('/') + 1) : '';

  if (zip.file('META-INF/encryption.xml')) {
    const enc = await zip.file('META-INF/encryption.xml').async('string');
    const uris = [...enc.matchAll(/CipherReference[^>]*URI=["']([^"']+)["']/g)].map((m) => m[1]);
    if (uris.some((u) => !/\.(ttf|otf|woff2?)$/i.test(u))) throw new Error('This EPUB is DRM-protected and cannot be opened.');
  }
  const container = xml(await text('META-INF/container.xml'));
  const opfPath = container.querySelector('rootfile')?.getAttribute('full-path');
  if (!opfPath) throw new Error('Invalid EPUB (no package file)');
  const opf = xml(await text(opfPath)); const base = dir(opfPath);
  const q = (sel) => opf.getElementsByTagNameNS('*', sel);
  const title = q('title')[0]?.textContent?.trim() || '';
  const author = [...q('creator')].map((e) => e.textContent.trim()).filter(Boolean).join(', ');
  const lang = q('language')[0]?.textContent?.trim() || '';
  const manifest = new Map(); const byHref = new Map();
  for (const it of q('item')) {
    const m = { id: it.getAttribute('id'), href: resolve(base, it.getAttribute('href')), type: it.getAttribute('media-type') || '', props: it.getAttribute('properties') || '' };
    manifest.set(m.id, m); byHref.set(m.href, m);
  }
  const metas = [...q('meta')];
  const pkgLayout = metas.find((m) => m.getAttribute('property') === 'rendition:layout')?.textContent?.trim()?.toLowerCase();
  const legacyFixed = metas.find((m) => m.getAttribute('name') === 'fixed-layout')?.getAttribute('content')?.trim()?.toLowerCase() === 'true';
  const defaultFixedLayout = pkgLayout === 'pre-paginated' || legacyFixed;

  const spine = [...q('itemref')].map((r) => {
    const item = manifest.get(r.getAttribute('idref'));
    if (!item) return null;
    const refProps = (r.getAttribute('properties') || '').toLowerCase();
    const isFixed = refProps.includes('rendition:layout-pre-paginated')
      ? true
      : refProps.includes('rendition:layout-reflowable')
        ? false
        : defaultFixedLayout;
    return { ...item, fixedLayout: isFixed };
  }).filter(Boolean)
    .filter((m) => /html|xml/.test(m.type) && !/ncx/.test(m.type));
  const spineIdx = new Map(spine.map((m, i) => [m.href, i]));

  const blobCache = new Map();
  const blobUrl = async (path) => {
    if (blobCache.has(path)) return blobCache.get(path);
    const f = fileOf(path); if (!f) return '';
    const bytes = await f.async('uint8array');
    const u = URL.createObjectURL(new Blob([bytes], { type: byHref.get(path)?.type || imgType(bytes) }));
    urls.push(u); blobCache.set(path, u); return u;
  };

  // cover
  let coverItem = [...manifest.values()].find((m) => /cover-image/.test(m.props));
  if (!coverItem) { const id = [...q('meta')].find((m) => m.getAttribute('name') === 'cover')?.getAttribute('content'); coverItem = manifest.get(id); }
  if (!coverItem) coverItem = [...manifest.values()].find((m) => /^image\//.test(m.type) && /cover/i.test(m.href + m.id));
  const cover = coverItem && /^image\//.test(coverItem.type) ? await blobUrl(coverItem.href) : null;

  // chapters
  const css = new Map();
  const chapters = [];
  for (let i = 0; i < spine.length; i++) {
    const item = spine[i]; const cbase = dir(item.href);
    let src; try { src = await text(item.href); } catch { continue; }
    let doc = xml(src, 'application/xhtml+xml');
    if (doc.querySelector('parsererror')) doc = xml(src, 'text/html');
    let viewport = null;
    const vpContent = doc.querySelector('meta[name="viewport"]')?.getAttribute('content') || '';
    if (vpContent) {
      const wM = /width\s*=\s*(\d+(?:\.\d+)?)/i.exec(vpContent);
      const hM = /height\s*=\s*(\d+(?:\.\d+)?)/i.exec(vpContent);
      if (wM && hM) viewport = { width: parseFloat(wM[1]), height: parseFloat(hM[1]) };
    }
    const chFixed = Boolean(item.fixedLayout || (defaultFixedLayout && viewport));
    // publisher CSS (scoped)
    let chCss = '';
    for (const l of doc.querySelectorAll('link[rel~=stylesheet][href]')) {
      const p = resolve(cbase, l.getAttribute('href'));
      if (!css.has(p)) { try { css.set(p, scopeCss(await text(p), '.bk-content.pub')); } catch { css.set(p, ''); } }
      chCss += css.get(p);
    }
    for (const s of doc.querySelectorAll('style')) chCss += scopeCss(s.textContent, '.bk-content.pub');
    const body = doc.body || doc.querySelector('body') || doc.documentElement;
    // images
    for (const img of body.querySelectorAll('img[src]')) img.setAttribute('src', await blobUrl(resolve(cbase, img.getAttribute('src'))));
    for (const im of body.querySelectorAll('image')) {
      const hr = im.getAttributeNS('http://www.w3.org/1999/xlink', 'href') || im.getAttribute('href');
      if (hr) { const u = await blobUrl(resolve(cbase, hr)); im.setAttributeNS('http://www.w3.org/1999/xlink', 'href', u); im.setAttribute('href', u); }
    }
    // ids & links
    for (const el of body.querySelectorAll('[id]')) el.setAttribute('id', `c${i}-${el.getAttribute('id')}`);
    for (const a of body.querySelectorAll('a[href]')) {
      const href = a.getAttribute('href');
      if (/^[a-z]+:/i.test(href)) { a.setAttribute('target', '_blank'); a.setAttribute('rel', 'noopener'); continue; }
      const [p, frag] = href.split('#');
      const target = p ? spineIdx.get(resolve(cbase, p)) : i;
      if (target != null) { a.setAttribute('data-ch', target); if (frag) a.setAttribute('data-anchor', `c${target}-${frag}`); }
      a.setAttribute('href', '#');
    }
    const node = document.createElement('div');
    for (const c of [...body.childNodes]) node.append(document.importNode(c, true));
    cleanNode(node);
    const t = doc.querySelector('h1,h2,h3,title')?.textContent?.trim();
    chapters.push({ title: t || `Section ${i + 1}`, node, css: chCss, text: node.textContent, href: item.href, fixedLayout: chFixed, viewport });
  }
  if (!chapters.length) throw new Error('This EPUB has no readable chapters.');

  // TOC (EPUB3 nav, then NCX)
  const toc = [];
  const tocTarget = (fromBase, href) => {
    const [p, frag] = href.split('#');
    const ch = spineIdx.get(resolve(fromBase, p));
    return ch == null ? null : { ch, anchor: frag ? `c${ch}-${frag}` : null };
  };
  const navItem = [...manifest.values()].find((m) => /\bnav\b/.test(m.props));
  if (navItem) {
    try {
      const nav = xml(await text(navItem.href), 'application/xhtml+xml');
      const navEl = [...nav.getElementsByTagNameNS('*', 'nav')].find((n) => /toc/.test(n.getAttribute('epub:type') || n.getAttributeNS('http://www.idpf.org/2007/ops', 'type') || '')) || nav.getElementsByTagNameNS('*', 'nav')[0];
      const walk = (ol, level) => {
        for (const li of [...ol.children].filter((c) => c.localName === 'li')) {
          const a = [...li.children].find((c) => c.localName === 'a' || c.localName === 'span');
          const tgt = a?.getAttribute('href') ? tocTarget(dir(navItem.href), a.getAttribute('href')) : null;
          if (a && tgt) toc.push({ title: a.textContent.trim().replace(/\s+/g, ' '), level, ...tgt });
          const sub = [...li.children].find((c) => c.localName === 'ol'); if (sub) walk(sub, level + 1);
        }
      };
      const ol = navEl && [...navEl.getElementsByTagNameNS('*', 'ol')][0]; if (ol) walk(ol, 0);
    } catch (e) { console.warn('nav parse', e); }
  }
  if (!toc.length) {
    const ncxId = opf.getElementsByTagNameNS('*', 'spine')[0]?.getAttribute('toc');
    const ncx = manifest.get(ncxId) || [...manifest.values()].find((m) => /ncx/.test(m.type));
    if (ncx) {
      try {
        const d = xml(await text(ncx.href));
        const walk = (parent, level) => {
          for (const np of [...parent.children].filter((c) => c.localName === 'navPoint')) {
            const label = np.getElementsByTagNameNS('*', 'text')[0]?.textContent?.trim();
            const src = np.getElementsByTagNameNS('*', 'content')[0]?.getAttribute('src');
            const tgt = src && tocTarget(dir(ncx.href), src);
            if (label && tgt) toc.push({ title: label, level, ...tgt });
            walk(np, level + 1);
          }
        };
        const map = d.getElementsByTagNameNS('*', 'navMap')[0]; if (map) walk(map, 0);
      } catch (e) { console.warn('ncx parse', e); }
    }
  }
  for (const t of toc) if (t.anchor == null && chapters[t.ch] && /^Section \d+$/.test(chapters[t.ch].title)) chapters[t.ch].title = t.title;
  if (!toc.length) chapters.forEach((c, i) => toc.push({ title: c.title, ch: i, anchor: null, level: 0 }));
  const fixedLayout = defaultFixedLayout || chapters.every((c) => c.fixedLayout);
  return { title, author, lang, cover, chapters, toc, urls, hasPublisherCss: chapters.some((c) => c.css), fixedLayout };
}

/* ======================= MOBI / PRC / AZW (MOBI6) ======================= */
export async function parseMobi(buf) {
  const u8 = new Uint8Array(buf), dv = new DataView(buf);
  const n = dv.getUint16(76);
  const offs = Array.from({ length: n }, (_, i) => dv.getUint32(78 + i * 8));
  const rec = (i) => u8.subarray(offs[i], i + 1 < n ? offs[i + 1] : u8.length);
  const r0 = rec(0), d0 = new DataView(r0.buffer, r0.byteOffset, r0.byteLength);
  const compression = d0.getUint16(0), textRecords = d0.getUint16(8), encryption = d0.getUint16(12);
  if (encryption) throw new Error('This MOBI file is DRM-protected and cannot be opened.');
  if (compression === 17480) throw new Error('This MOBI uses HUFF/CDIC compression, which isn’t supported. Convert it to EPUB with Calibre.');
  const isMobi = String.fromCharCode(...r0.subarray(16, 20)) === 'MOBI';
  let encoding = 1252, firstImage = 0xffffffff, extraFlags = 0, title = '', author = '', coverOffset = -1, mobiLen = 0;
  if (isMobi) {
    mobiLen = d0.getUint32(20); encoding = d0.getUint32(28);
    const nameOff = d0.getUint32(0x54), nameLen = d0.getUint32(0x58);
    firstImage = d0.getUint32(0x6C);
    if (mobiLen >= 0xE4) extraFlags = d0.getUint16(0xF2);
    title = new TextDecoder(encoding === 65001 ? 'utf-8' : 'windows-1252').decode(r0.subarray(nameOff, nameOff + nameLen));
    const exthFlags = d0.getUint32(0x80);
    if (exthFlags & 0x40) {
      const eo = 16 + mobiLen;
      if (String.fromCharCode(...r0.subarray(eo, eo + 4)) === 'EXTH') {
        const cnt = d0.getUint32(eo + 8); let p = eo + 12;
        const dec = new TextDecoder(encoding === 65001 ? 'utf-8' : 'windows-1252');
        for (let i = 0; i < cnt && p + 8 <= r0.length; i++) {
          const type = d0.getUint32(p), len = d0.getUint32(p + 4), data = r0.subarray(p + 8, p + len);
          if (type === 100) author = author ? author + ', ' + dec.decode(data) : dec.decode(data);
          else if (type === 503) title = dec.decode(data);
          else if (type === 201 && len >= 12) coverOffset = new DataView(data.buffer, data.byteOffset).getUint32(0);
          p += len;
        }
      }
    }
  } else title = new TextDecoder('latin1').decode(u8.subarray(0, 32)).replace(/\0.*$/, '');

  const trailing = (data) => {
    let num = 0, size = data.length, flags = extraFlags >> 1;
    while (flags) {
      if (flags & 1) {
        let bitpos = 0, result = 0, ps = size - num;
        while (true) { const v = data[ps - 1]; result |= (v & 0x7f) << bitpos; bitpos += 7; ps--; if ((v & 0x80) || bitpos >= 28 || ps === 0) break; }
        num += result;
      }
      flags >>= 1;
    }
    if (extraFlags & 1) num += (data[size - num - 1] & 0x3) + 1;
    return num;
  };
  const palmdoc = (src) => {
    const out = []; let i = 0;
    while (i < src.length) {
      const c = src[i++];
      if (c >= 1 && c <= 8) { for (let k = 0; k < c && i < src.length; k++) out.push(src[i++]); }
      else if (c < 0x80) out.push(c);
      else if (c >= 0xc0) out.push(32, c ^ 0x80);
      else { const nx = src[i++]; const pair = (c << 8) | nx; const dist = (pair >> 3) & 0x7ff, len = (pair & 7) + 3; const st = out.length - dist; for (let k = 0; k < len; k++) out.push(out[st + k]); }
    }
    return out;
  };
  const parts = []; let total = 0;
  for (let i = 1; i <= textRecords && i < n; i++) {
    let r = rec(i); if (extraFlags) r = r.subarray(0, r.length - trailing(r));
    const t = compression === 2 ? Uint8Array.from(palmdoc(r)) : r;
    parts.push(t); total += t.length;
  }
  let bytes = new Uint8Array(total); let o = 0; for (const p of parts) { bytes.set(p, o); o += p.length; }

  // insert anchors for filepos links
  const latin = new TextDecoder('latin1').decode(bytes);
  const fps = [...new Set([...latin.matchAll(/filepos=["']?0*(\d+)/gi)].map((m) => +m[1]))].filter((x) => x < bytes.length).sort((a, b) => a - b);
  if (fps.length) {
    const enc = new TextEncoder(); const chunks = []; let last = 0;
    for (const fp of fps) { chunks.push(bytes.subarray(last, fp), enc.encode(`<a id="filepos${fp}"></a>`)); last = fp; }
    chunks.push(bytes.subarray(last));
    const len = chunks.reduce((s, c) => s + c.length, 0); const nb = new Uint8Array(len); let k = 0; for (const c of chunks) { nb.set(c, k); k += c.length; }
    bytes = nb;
  }
  let html = new TextDecoder(encoding === 65001 ? 'utf-8' : 'windows-1252').decode(bytes);

  // images
  const urls = []; const imgUrl = new Map();
  const imageAt = (idx) => {
    if (imgUrl.has(idx)) return imgUrl.get(idx);
    const ri = firstImage + idx; if (firstImage === 0xffffffff || ri >= n) return '';
    const data = rec(ri); const u = URL.createObjectURL(new Blob([data], { type: imgType(data) })); urls.push(u); imgUrl.set(idx, u); return u;
  };
  html = html.replace(/<img([^>]*?)recindex=["']?(\d+)["']?([^>]*)>/gi, (_, a, idx, b) => `<img${a}src="${imageAt(+idx - 1)}"${b}>`)
    .replace(/<a([^>]*?)filepos=["']?0*(\d+)["']?([^>]*)>/gi, (_, a, fp, b) => `<a${a}href="#" data-anchor-raw="filepos${fp}"${b}>`);
  const cover = coverOffset >= 0 ? imageAt(coverOffset) : null;

  const pieces = html.split(/<mbp:pagebreak[^>]*\/?>/i).filter((p) => p.replace(/<[^>]+>/g, '').trim() || /<img/i.test(p));
  const chapters = pieces.map((p, i) => {
    const doc = new DOMParser().parseFromString(p, 'text/html');
    const node = document.createElement('div');
    for (const c of [...doc.body.childNodes]) node.append(document.importNode(c, true));
    cleanNode(node);
    node.querySelectorAll('[id]').forEach((e) => e.id = `c${i}-${e.id}`);
    const t = node.querySelector('h1,h2,h3,h4')?.textContent?.trim().replace(/\s+/g, ' ');
    return { title: t && t.length < 120 ? t : `Section ${i + 1}`, node, text: node.textContent };
  });
  // map filepos anchors to chapters
  const where = new Map(); chapters.forEach((c, i) => c.node.querySelectorAll('[id^="c' + i + '-filepos"]').forEach((e) => where.set(e.id.slice(String(i).length + 2), i)));
  chapters.forEach((c) => c.node.querySelectorAll('a[data-anchor-raw]').forEach((a) => {
    const raw = a.getAttribute('data-anchor-raw'); const ch = where.get(raw);
    if (ch != null) { a.setAttribute('data-ch', ch); a.setAttribute('data-anchor', `c${ch}-${raw}`); }
    a.removeAttribute('data-anchor-raw');
  }));
  const toc = [];
  chapters.forEach((c, i) => {
    const hs = [...c.node.querySelectorAll('h1,h2,h3')].filter((x) => x.textContent.trim());
    if (!hs.length) toc.push({ title: c.title, ch: i, anchor: null, level: 0 });
    hs.slice(0, 6).forEach((hd, j) => { if (!hd.id) hd.id = `c${i}-h${j}`; toc.push({ title: hd.textContent.trim().replace(/\s+/g, ' ').slice(0, 120), ch: i, anchor: hd.id, level: hd.tagName === 'H1' ? 0 : 1 }); });
  });
  return { title: title.trim(), author: author.trim(), lang: '', cover, chapters, toc, urls };
}

/* ======================= FB2 ======================= */
export async function parseFb2(buf) {
  let u8 = new Uint8Array(buf);
  if (u8[0] === 0x50 && u8[1] === 0x4b) {
    const zip = await JSZip.loadAsync(buf);
    const f = Object.values(zip.files).find((x) => /\.fb2$/i.test(x.name)); if (!f) throw new Error('No .fb2 inside archive');
    u8 = await f.async('uint8array');
  }
  const head = new TextDecoder('latin1').decode(u8.subarray(0, 300));
  const enc = (/encoding=["']([\w-]+)["']/i.exec(head)?.[1] || 'utf-8').toLowerCase();
  let src; try { src = new TextDecoder(enc).decode(u8); } catch { src = new TextDecoder('utf-8').decode(u8); }
  const doc = new DOMParser().parseFromString(src, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('This FB2 file is not valid XML.');
  const X = (el, name) => [...el.children].filter((c) => c.localName === name);
  const first = (el, name) => el && el.getElementsByTagNameNS('*', name)[0];
  const hrefOf = (el) => el.getAttributeNS('http://www.w3.org/1999/xlink', 'href') || el.getAttribute('l:href') || el.getAttribute('xlink:href') || el.getAttribute('href') || '';
  const urls = []; const bins = new Map();
  for (const b of doc.getElementsByTagNameNS('*', 'binary')) {
    try {
      const bytes = Uint8Array.from(atob(b.textContent.replace(/\s+/g, '')), (c) => c.charCodeAt(0));
      const u = URL.createObjectURL(new Blob([bytes], { type: b.getAttribute('content-type') || imgType(bytes) })); urls.push(u); bins.set(b.getAttribute('id'), u);
    } catch { /* bad base64 */ }
  }
  const ti = first(doc, 'title-info');
  const title = first(ti, 'book-title')?.textContent?.trim() || '';
  const author = [...(ti?.getElementsByTagNameNS('*', 'author') || [])].map((a) => ['first-name', 'middle-name', 'last-name'].map((n) => first(a, n)?.textContent?.trim()).filter(Boolean).join(' ') || first(a, 'nickname')?.textContent).filter(Boolean).join(', ');
  const lang = first(ti, 'lang')?.textContent || '';
  const coverImg = first(first(ti, 'coverpage'), 'image');
  const cover = coverImg ? bins.get(hrefOf(coverImg).replace(/^#/, '')) : null;

  let chIdx = 0; const idMap = new Map();
  const conv = (node, depth, out) => {
    for (const c of node.childNodes) {
      if (c.nodeType === 3) { out.append(c.data); continue; }
      if (c.nodeType !== 1) continue;
      const tag = c.localName; let el;
      switch (tag) {
        case 'section': el = document.createElement('section'); conv(c, depth + 1, el); break;
        case 'title': el = document.createElement('h' + Math.min(6, depth + 1)); el.innerHTML = X(c, 'p').map((p) => esc(p.textContent)).join('<br>') || esc(c.textContent); break;
        case 'subtitle': el = document.createElement('p'); el.className = 'fb2-subtitle'; conv(c, depth, el); break;
        case 'p': el = document.createElement('p'); conv(c, depth, el); break;
        case 'empty-line': el = document.createElement('br'); break;
        case 'emphasis': el = document.createElement('em'); conv(c, depth, el); break;
        case 'strong': el = document.createElement('strong'); conv(c, depth, el); break;
        case 'strikethrough': el = document.createElement('s'); conv(c, depth, el); break;
        case 'sub': case 'sup': case 'code': el = document.createElement(tag); conv(c, depth, el); break;
        case 'poem': el = document.createElement('div'); el.className = 'fb2-poem'; conv(c, depth, el); break;
        case 'stanza': el = document.createElement('div'); el.style.marginBottom = '1em'; conv(c, depth, el); break;
        case 'v': el = document.createElement('p'); el.className = 'v'; conv(c, depth, el); break;
        case 'epigraph': el = document.createElement('div'); el.className = 'fb2-epigraph'; conv(c, depth, el); break;
        case 'cite': el = document.createElement('blockquote'); conv(c, depth, el); break;
        case 'text-author': el = document.createElement('p'); el.style.textAlign = 'right'; el.style.fontStyle = 'italic'; conv(c, depth, el); break;
        case 'table': case 'tr': case 'td': case 'th': el = document.createElement(tag); conv(c, depth, el); break;
        case 'image': { const u = bins.get(hrefOf(c).replace(/^#/, '')); if (u) { el = document.createElement('img'); el.src = u; el.alt = c.getAttribute('alt') || ''; } break; }
        case 'a': {
          el = document.createElement(c.getAttribute('type') === 'note' ? 'sup' : 'span');
          const a = document.createElement('a'); a.href = '#'; const hr = hrefOf(c);
          if (/^#/.test(hr)) a.setAttribute('data-fb2-ref', hr.slice(1)); else { a.href = hr; a.target = '_blank'; a.rel = 'noopener'; }
          conv(c, depth, a); el.append(a); break;
        }
        default: el = document.createElement('span'); conv(c, depth, el);
      }
      if (el) { const id = c.getAttribute?.('id'); if (id) { el.id = `c${chIdx}-${id}`; idMap.set(id, chIdx); } out.append(el); }
    }
  };
  const bodies = [...doc.getElementsByTagNameNS('*', 'body')];
  const chapters = [], toc = [];
  for (const body of bodies) {
    const isNotes = /notes|comments/i.test(body.getAttribute('name') || '');
    const secs = X(body, 'section');
    const groups = isNotes || !secs.length ? [body] : secs;
    let pre = null;
    if (!isNotes && secs.length) { // body-level title / epigraph before first section
      const tmp = document.createElement('div');
      for (const c of [...body.children].filter((c) => c.localName !== 'section')) conv({ childNodes: [c] }, 0, tmp);
      if (tmp.textContent.trim() || tmp.querySelector('img')) pre = tmp;
    }
    for (const g of groups) {
      const node = document.createElement('div');
      if (pre) { node.append(...pre.childNodes); pre = null; }
      conv(g === body ? body : { childNodes: [g] }, 0, node);
      const t = (isNotes ? 'Notes' : node.querySelector('h1,h2,h3')?.textContent?.trim()) || `Chapter ${chapters.length + 1}`;
      chapters.push({ title: t.replace(/\s+/g, ' ').slice(0, 120), node, text: node.textContent });
      toc.push({ title: chapters[chIdx].title, ch: chIdx, anchor: null, level: 0 });
      if (!isNotes) node.querySelectorAll('section section > :is(h2,h3,h4)').forEach((hd, j) => { if (!hd.id) hd.id = `c${chIdx}-s${j}`; toc.push({ title: hd.textContent.trim().replace(/\s+/g, ' ').slice(0, 100), ch: chIdx, anchor: hd.id, level: 1 }); });
      chIdx++;
    }
  }
  // fix note links
  chapters.forEach((c) => c.node.querySelectorAll('a[data-fb2-ref]').forEach((a) => {
    const id = a.getAttribute('data-fb2-ref'), ch = idMap.get(id);
    if (ch != null) { a.setAttribute('data-ch', ch); a.setAttribute('data-anchor', `c${ch}-${id}`); }
  }));
  if (!chapters.length) throw new Error('This FB2 file has no content.');
  return { title, author, lang, cover, chapters, toc, urls };
}

/* ======================= TXT / Markdown ======================= */
export async function parseTxt(buf, name = '') {
  const u8 = new Uint8Array(buf);
  let text;
  if (u8[0] === 0xff && u8[1] === 0xfe) text = new TextDecoder('utf-16le').decode(u8);
  else if (u8[0] === 0xfe && u8[1] === 0xff) text = new TextDecoder('utf-16be').decode(u8);
  else { try { text = new TextDecoder('utf-8', { fatal: true }).decode(u8); } catch { text = new TextDecoder('windows-1252').decode(u8); } }
  text = text.replace(/\r\n?/g, '\n').replace(/^﻿/, '');
  const isMd = /\.md$/i.test(name);
  const lines = text.split('\n');
  const headRe = isMd ? /^#{1,3}\s+\S/ : /^\s*(chapter|part|book|prologue|epilogue|section|act|глава|часть|capítulo|chapitre|kapitel|capitolo)\b[^\n]{0,80}$|^\s*(?:[IVXLC]+|\d{1,3})\.?\s*$/i;
  const heads = []; lines.forEach((l, i) => { if (headRe.test(l) && l.trim().length < 90) heads.push(i); });
  let sections = [];
  if (heads.length >= 2) {
    if (heads[0] > 0) sections.push({ title: 'Beginning', lines: lines.slice(0, heads[0]) });
    heads.forEach((s, k) => sections.push({ title: lines[s].replace(/^#+\s*/, '').trim(), lines: lines.slice(s + 1, heads[k + 1] ?? lines.length) }));
  } else {
    let cur = [], size = 0, n = 1;
    for (const l of lines) { cur.push(l); size += l.length; if (size > 40000 && !l.trim()) { sections.push({ title: `Part ${n++}`, lines: cur }); cur = []; size = 0; } }
    if (cur.length) sections.push({ title: sections.length ? `Part ${n}` : (name.replace(/\.\w+$/, '') || 'Text'), lines: cur });
  }
  sections = sections.filter((s) => s.lines.join('').trim() || s.title);
  const blank = /\n\s*\n/.test(text);
  const chapters = sections.map((s, i) => {
    const body = s.lines.join('\n');
    const paras = blank ? body.split(/\n\s*\n/).map((p) => p.replace(/\s*\n\s*/g, ' ')) : body.split('\n');
    const inline = (p) => isMd ? esc(p).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/\*(.+?)\*/g, '<em>$1</em>').replace(/`(.+?)`/g, '<code>$1</code>') : esc(p);
    const node = document.createElement('div');
    node.innerHTML = (heads.length >= 2 || i === 0 ? `<h2>${esc(s.title)}</h2>` : '') +
      paras.filter((p) => p.trim()).map((p) => isMd && /^#{1,6}\s/.test(p) ? `<h3>${inline(p.replace(/^#+\s*/, ''))}</h3>` : `<p>${inline(p.trim())}</p>`).join('');
    return { title: s.title, node, text: node.textContent };
  });
  return { title: name.replace(/\.\w+$/, ''), author: '', lang: '', cover: null, chapters, toc: chapters.map((c, i) => ({ title: c.title, ch: i, anchor: null, level: 0 })), urls: [] };
}
