// Module Web Worker for off-UI-thread EPUB chapter pagination.

import { paginateBlocks, findPageForAnchor, defaultMeasureText } from './epub-paginator.js';

let ctx2d = null;
try {
  if (typeof OffscreenCanvas !== 'undefined') {
    ctx2d = new OffscreenCanvas(1, 1).getContext('2d');
  }
} catch {
  ctx2d = null;
}

function makeMeasurer(fontFamily) {
  if (!ctx2d) return defaultMeasureText;
  let lastFontPx = -1;
  const caches = new Map();
  let widthCache = new Map();
  return (text, fontPx) => {
    if (!text) return 0;
    if (fontPx !== lastFontPx) {
      ctx2d.font = `${fontPx}px ${fontFamily || 'Georgia, serif'}`;
      lastFontPx = fontPx;
      widthCache = caches.get(fontPx);
      if (!widthCache) {
        widthCache = new Map();
        caches.set(fontPx, widthCache);
      }
    }
    let w = widthCache.get(text);
    if (w !== undefined) return w;
    w = ctx2d.measureText(text).width;
    if (widthCache.size < 8192) widthCache.set(text, w);
    return w;
  };
}

self.addEventListener('message', (event) => {
  const { jobId, blocks, spec, anchor } = event.data || {};
  try {
    const measure = makeMeasurer(spec?.font);
    const { pages, pageCount, spreadCount } = paginateBlocks(blocks, spec, measure);
    const anchorLocation = findPageForAnchor(pages, anchor, spec?.cols);
    self.postMessage({
      jobId,
      ok: true,
      pages,
      pageCount,
      spreadCount,
      anchorLocation,
    });
  } catch (error) {
    self.postMessage({
      jobId,
      ok: false,
      error: error?.message || String(error),
    });
  }
});
