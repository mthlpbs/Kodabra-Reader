import { filePreview } from './file-preview.js';
import { openInkwellDb, readLocalFolderByUrl, THUMBS } from '../shared/folders.js';
import { detectSupportedFormat, isSupportedDocumentName } from '../shared/folder-filter.js';
import { thumbCacheKey, pickComicCoverName, pickEpubCoverHref, extractMobiCoverBytes, extractCbrStoredCoverBytes } from './thumb-helpers.js';

const MAX_BYTES = 150 * 1024 * 1024;
const MAX_WIDTH = 220;
const MAX_CONCURRENT = 2;
const MAX_IDB_ENTRIES = 400;
const NO_THUMB_FORMATS = new Set(['md', 'txt']);

const memCache = new Map();
const inflight = new Map();

let activeCount = 0;
const waitQueue = [];

function runLimited(fn, signal) {
  if (signal?.aborted) return Promise.resolve(undefined);
  return new Promise((resolve, reject) => {
    const run = async () => {
      activeCount++;
      try {
        resolve(signal?.aborted ? undefined : await fn());
      } catch (e) {
        reject(e);
      } finally {
        activeCount--;
        const next = waitQueue.shift();
        if (next) queueMicrotask(next);
      }
    };
    if (activeCount < MAX_CONCURRENT) {
      void run();
    } else {
      waitQueue.push(run);
    }
  });
}

async function idbGetThumb(k) {
  try {
    const db = await openInkwellDb();
    return await new Promise((res) => {
      const t = db.transaction(THUMBS, 'readonly');
      const req = t.objectStore(THUMBS).get(k);
      req.onsuccess = () => res(req.result || null);
      req.onerror = () => res(null);
    });
  } catch {
    return null;
  }
}

async function idbPutThumb(k, cover) {
  try {
    const db = await openInkwellDb();
    await new Promise((res, rej) => {
      const t = db.transaction(THUMBS, 'readwrite');
      t.objectStore(THUMBS).put({ k, cover, at: Date.now() });
      t.oncomplete = () => res();
      t.onerror = () => rej(t.error);
    });
    const all = await new Promise((res) => {
      const t = db.transaction(THUMBS, 'readonly');
      const req = t.objectStore(THUMBS).getAll();
      req.onsuccess = () => res(req.result || []);
      req.onerror = () => res([]);
    });
    if (all.length > MAX_IDB_ENTRIES) {
      all.sort((a, b) => (b.at || 0) - (a.at || 0));
      const stale = all.slice(MAX_IDB_ENTRIES);
      await new Promise((res) => {
        const t = db.transaction(THUMBS, 'readwrite');
        const st = t.objectStore(THUMBS);
        for (const row of stale) st.delete(row.k);
        t.oncomplete = () => res();
        t.onerror = () => res();
      });
    }
  } catch { /* ignore cache write errors */ }
}

async function shrinkBlobToJpeg(blob, maxW = MAX_WIDTH) {
  if (!blob) return '';
  if (typeof createImageBitmap === 'function') {
    const bmp = await createImageBitmap(blob);
    try {
      const scale = bmp.width > maxW ? maxW / bmp.width : 1;
      const w = Math.max(1, Math.round(bmp.width * scale));
      const h = Math.max(1, Math.round(bmp.height * scale));
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(bmp, 0, 0, w, h);
      return c.toDataURL('image/jpeg', 0.82);
    } finally {
      bmp.close();
    }
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = img.naturalWidth > maxW ? maxW / img.naturalWidth : 1;
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    return c.toDataURL('image/jpeg', 0.82);
  } finally {
    URL.revokeObjectURL(url);
  }
}

let pdfJsPromise = null;
function loadPdfJs() {
  if (pdfJsPromise) return pdfJsPromise;
  pdfJsPromise = (async () => {
    const lib = await import('../lib/pdfjs/pdf.min.mjs');
    if (typeof chrome !== 'undefined' && chrome.runtime?.getURL) {
      lib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('lib/pdfjs/pdf.worker.min.mjs');
    }
    return lib;
  })();
  return pdfJsPromise;
}

async function extractEpubCover(file) {
  if (!window.JSZip) return '';
  const zip = await window.JSZip.loadAsync(file);
  const fileOf = (p) => zip.file(p)
    || zip.file(decodeURIComponent(p))
    || zip.file(Object.keys(zip.files).find((k) => k.toLowerCase() === p.toLowerCase()) || '\0');
  const containerEntry = fileOf('META-INF/container.xml');
  if (!containerEntry) return '';
  const containerXml = await containerEntry.async('string');
  const opfMatch = containerXml.match(/full-path\s*=\s*(?:"([^"]+)"|'([^']+)')/i);
  const opfPath = opfMatch ? (opfMatch[1] || opfMatch[2]) : '';
  if (!opfPath) return '';
  const opfEntry = fileOf(opfPath);
  if (!opfEntry) return '';
  const opfText = await opfEntry.async('string');
  const coverHref = pickEpubCoverHref(opfText, opfPath);
  if (!coverHref) return '';
  const imgEntry = fileOf(coverHref);
  if (!imgEntry) return '';
  const blob = await imgEntry.async('blob');
  return shrinkBlobToJpeg(blob);
}

async function extractCbzCover(file) {
  if (!window.JSZip) return '';
  const zip = await window.JSZip.loadAsync(file);
  const pick = pickComicCoverName(Object.keys(zip.files));
  if (!pick || !zip.file(pick)) return '';
  const blob = await zip.file(pick).async('blob');
  return shrinkBlobToJpeg(blob);
}

async function extractFb2Cover(file, fileName = '') {
  let xmlText = '';
  const lower = String(fileName || file?.name || '').toLowerCase();
  if ((lower.endsWith('.fb2.zip') || lower.endsWith('.fbz')) && window.JSZip) {
    const zip = await window.JSZip.loadAsync(file);
    const fb2Name = Object.keys(zip.files).find((k) => /\.fb2$/i.test(k));
    if (fb2Name && zip.file(fb2Name)) xmlText = await zip.file(fb2Name).async('string');
  } else {
    xmlText = await file.text();
  }
  if (!xmlText) return '';
  const decodeBin = (b64Text) => {
    const b64 = String(b64Text || '').replace(/\s+/g, '');
    const raw = atob(b64);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return shrinkBlobToJpeg(new Blob([bytes]));
  };
  const bins = [...xmlText.matchAll(/<binary\b([^>]*)>([\s\S]*?)<\/binary>/gi)];
  const coverBlock = xmlText.match(/<coverpage\b[^>]*>([\s\S]*?)<\/coverpage>/i)?.[1];
  const hrefMatch = coverBlock?.match(/href\s*=\s*(?:"([^"]+)"|'([^']+)')/i);
  const ref = (hrefMatch ? (hrefMatch[1] || hrefMatch[2]) : '').replace(/^#/, '');
  if (ref) {
    for (const m of bins) {
      const attrs = m[1] || '';
      const idMatch = attrs.match(/\bid\s*=\s*(?:"([^"]+)"|'([^']+)')/i);
      const binId = idMatch ? (idMatch[1] || idMatch[2]) : '';
      if (binId === ref) return decodeBin(m[2]);
    }
  }
  for (const m of bins) {
    try { return await decodeBin(m[2]); } catch { /* skip bad binary */ }
  }
  return '';
}

async function extractMobiCover(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const cov = extractMobiCoverBytes(bytes);
  return cov ? shrinkBlobToJpeg(new Blob([cov])) : '';
}

async function extractCbrCover(file) {
  const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  if (head[0] === 0x50 && head[1] === 0x4b) return extractCbzCover(file);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const cov = extractCbrStoredCoverBytes(bytes);
  return cov ? shrinkBlobToJpeg(new Blob([cov])) : '';
}

async function extractPdfCover(file) {
  const pdfjs = await loadPdfJs();
  const bytes = new Uint8Array(await file.arrayBuffer());
  const task = pdfjs.getDocument({ data: bytes, verbosity: 0, isEvalSupported: false });
  try {
    const doc = await task.promise;
    const page = await doc.getPage(1);
    const vp0 = page.getViewport({ scale: 1 });
    const scale = Math.min(1.5, MAX_WIDTH / Math.max(1, vp0.width));
    const vp = page.getViewport({ scale });
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(vp.width));
    c.height = Math.max(1, Math.round(vp.height));
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    return c.toDataURL('image/jpeg', 0.82);
  } catch (error) {
    if (error.name === 'PasswordException') return filePreview('pdf', true);
    throw error;
  } finally {
    await task.destroy().catch(() => {});
  }
}

export function getSyncThumb(entry, libraryItems = []) {
  const kind = entry.format || detectSupportedFormat(entry.name);
  if (filePreview(kind)) return filePreview(kind);
  const key = (kind === 'pdf' ? 'pdf2:' : kind === 'epub' ? 'epub2:' : '') + thumbCacheKey(entry);
  if (memCache.has(key)) return memCache.get(key);
  const match = (libraryItems || []).find((m) => m?.cover && m.name === entry?.name && (!entry?.size || m.size === entry.size));
  if (match?.cover) {
    memCache.set(key, match.cover);
    return match.cover;
  }
  return undefined;
}

async function readEntryBlob(entry, signal) {
  if (entry.fileUrl) {
    try {
      const res = await fetch(entry.fileUrl, { cache: 'no-store', signal });
      if (res.ok) return await res.blob();
    } catch {
      if (signal?.aborted) return null;
    }
  }
  if (!signal?.aborted && entry.handle) {
    return await entry.handle.getFile();
  }
  return null;
}

export async function getOrExtractThumb(entry, { libraryItems = [], signal, readFile } = {}) {
  if (!entry) return '';
  const kind = entry.format || detectSupportedFormat(entry.name);
  if (filePreview(kind)) return filePreview(kind);
  const key = (kind === 'pdf' ? 'pdf2:' : kind === 'epub' ? 'epub2:' : '') + thumbCacheKey(entry);
  if (memCache.has(key)) return memCache.get(key);

  const libMatch = (libraryItems || []).find((m) => m?.cover && m.name === entry.name && (!entry.size || m.size === entry.size));
  if (libMatch?.cover) {
    memCache.set(key, libMatch.cover);
    void idbPutThumb(key, libMatch.cover);
    return libMatch.cover;
  }

  const cached = await idbGetThumb(key);
  if (cached && typeof cached.cover === 'string') {
    memCache.set(key, cached.cover);
    return cached.cover;
  }

  const fmt = entry.format || detectSupportedFormat(entry.name);
  if (!fmt || NO_THUMB_FORMATS.has(fmt) || (entry.size && entry.size > MAX_BYTES) || (!entry.fileUrl && !entry.handle && !readFile)) {
    memCache.set(key, '');
    return '';
  }

  // A view or sort change aborts the old observer. Never reuse its cancelled job.
  const pending = inflight.get(key);
  if (pending && !pending.signal?.aborted) return pending.promise;

  const promise = runLimited(async () => {
    if (signal?.aborted) return undefined;
    const file = await (readFile ? readFile() : readEntryBlob(entry, signal));
    if (signal?.aborted || !file) return undefined;
    if (file.size > MAX_BYTES) {
      memCache.set(key, '');
      await idbPutThumb(key, '');
      return '';
    }
    let cover = '';
    try {
      if (fmt === 'epub') cover = await extractEpubCover(file);
      else if (fmt === 'cbz') cover = await extractCbzCover(file);
      else if (fmt === 'cbr') cover = await extractCbrCover(file);
      else if (fmt === 'mobi') cover = await extractMobiCover(file);
      else if (fmt === 'fb2') cover = await extractFb2Cover(file, entry.name);
      else if (fmt === 'pdf') cover = await extractPdfCover(file);
    } catch {
      cover = '';
    }
    memCache.set(key, cover || '');
    await idbPutThumb(key, cover || '');
    return cover || '';
  }, signal).finally(() => {
    if (inflight.get(key)?.promise === promise) inflight.delete(key);
  });

  inflight.set(key, { promise, signal });
  return (await promise) ?? '';
}

export async function peekSubfolderPreview(dirTarget, { libraryItems = [], signal } = {}) {
  if (!dirTarget || signal?.aborted) return null;
  const dirUrl = typeof dirTarget === 'string' ? '' : (dirTarget.fileUrl || '');
  const dirHandle = typeof dirTarget?.values === 'function' ? dirTarget : dirTarget?.handle;

  let fallbackDoc = null;
  const coverCandidates = [];

  if (dirUrl) {
    try {
      const entries = await readLocalFolderByUrl(dirUrl);
      for (const entry of entries.slice(0, 16)) {
        if (signal?.aborted) return null;
        if (entry.kind === 'file') {
          if (!fallbackDoc) fallbackDoc = { kind: 'doc', format: entry.format };
          if (!NO_THUMB_FORMATS.has(entry.format)) {
            coverCandidates.push(entry);
            if (coverCandidates.length >= 3) break;
          }
        }
      }
      for (const cand of coverCandidates) {
        if (signal?.aborted) return null;
        const cover = await getOrExtractThumb(cand, { libraryItems, signal });
        if (cover) return { kind: 'cover', src: cover, format: cand.format };
      }
      return fallbackDoc;
    } catch {
      if (signal?.aborted || !dirHandle) return null;
    }
  }

  if (!dirHandle || typeof dirHandle.values !== 'function') return null;
  let scanned = 0;

  try {
    for await (const entry of dirHandle.values()) {
      if (signal?.aborted) return null;
      if (!entry?.name || entry.name.startsWith('.')) continue;
      if (++scanned > 16) break;
      if (entry.kind === 'file' && isSupportedDocumentName(entry.name)) {
        const format = detectSupportedFormat(entry.name);
        if (!fallbackDoc) fallbackDoc = { kind: 'doc', format };
        if (!NO_THUMB_FORMATS.has(format)) {
          let size = 0;
          let lastModified = 0;
          try {
            const f = await entry.getFile();
            size = f.size || 0;
            lastModified = f.lastModified || 0;
          } catch { /* ignore */ }
          coverCandidates.push({ name: entry.name, kind: 'file', format, size, lastModified, handle: entry });
          if (coverCandidates.length >= 3) break;
        }
      }
    }
  } catch {
    return null;
  }

  for (const cand of coverCandidates) {
    if (signal?.aborted) return null;
    const cover = await getOrExtractThumb(cand, { libraryItems, signal });
    if (cover) return { kind: 'cover', src: cover, format: cand.format };
  }

  return fallbackDoc;
}
