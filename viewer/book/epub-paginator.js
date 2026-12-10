// Deterministic EPUB block paginator & off-thread session coordinator.
// Shared by paginator-worker.js (Web Worker in Chrome) and Node unit tests.

import { sanitizeZoom } from '../zoom/zoom-controller.js';
import { indexChapterBlocks } from './text-anchor.js';

export const RESIZE_DEBOUNCE_MS = 300;

export function defaultMeasureText(text, fontPx) {
  return (text ? text.length : 0) * fontPx * 0.52;
}

/**
 * Extract serializable block descriptors from a chapter DOM element for off-thread pagination.
 */
export function extractChapterBlocksFromDom(chEl) {
  const blocks = indexChapterBlocks(chEl);
  let chapterOff = 0;
  return blocks.map((el, idx) => {
    const tag = (el.tagName || 'P').toUpperCase();
    const isImage = tag === 'IMG' || (tag === 'FIGURE' && !!el.querySelector('img'));
    const text = el.textContent || '';
    const fontScale = tag === 'H1' ? 1.6 : tag === 'H2' ? 1.35 : tag === 'H3' ? 1.15 : 1;
    const marginBottomEm = /^H[1-6]$/.test(tag) ? 0.5 : 0.6;
    const marginTopEm = /^H[1-6]$/.test(tag) ? 0.8 : 0;
    const img = tag === 'IMG' ? el : el.querySelector?.('img');
    const imgW = img ? (Number(img.naturalWidth || img.width) || 300) : 0;
    const imgH = img ? (Number(img.naturalHeight || img.height) || 200) : 0;
    const blockStartOff = chapterOff;
    chapterOff += text.length;
    return {
      block: idx,
      tag,
      text,
      blockStartOff,
      fontScale,
      marginTopEm,
      marginBottomEm,
      isImage,
      imgW,
      imgH,
    };
  });
}

function wrapTextLines(text, maxWidth, fontPx, measureText) {
  if (!text) return [];
  const tokens = text.split(/(\s+)/);
  const lines = [];
  let lineWidth = 0;
  let pendingSpaceWidth = 0;
  let hasContent = false;
  let lineStart = 0;
  let cursor = 0;

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token) continue;
    const isSpace = /^\s+$/.test(token);
    const w = measureText(token, fontPx);

    if (isSpace) {
      if (!hasContent) {
        lineStart += token.length;
      } else {
        pendingSpaceWidth += w;
      }
      cursor += token.length;
      continue;
    }

    if (hasContent && lineWidth + pendingSpaceWidth + w > maxWidth) {
      lines.push({
        startOffset: lineStart,
        endOffset: cursor,
        text: text.slice(lineStart, cursor),
      });
      lineStart = cursor;
      lineWidth = w;
      pendingSpaceWidth = 0;
      hasContent = true;
    } else {
      lineWidth += pendingSpaceWidth + w;
      pendingSpaceWidth = 0;
      hasContent = true;
    }
    cursor += token.length;
  }

  if (hasContent || lines.length === 0) {
    lines.push({
      startOffset: lineStart,
      endOffset: cursor,
      text: text.slice(lineStart, cursor),
    });
  }
  return lines;
}

/**
 * Paginate block descriptors into discrete layout pages of size spec.colW x spec.colH.
 */
export function paginateBlocks(blocks, spec, measureText = defaultMeasureText) {
  const colW = Math.max(40, Number(spec?.colW) || 400);
  const colH = Math.max(40, Number(spec?.colH) || 600);
  const baseFont = Number(spec?.fontSize) || 19;
  const lineHeight = Number(spec?.lineHeight) || 1.65;
  const cols = spec?.cols === 2 ? 2 : 1;

  const pages = [];
  let curSlices = [];
  let usedH = 0;

  const flushPage = () => {
    const first = curSlices[0] || { block: 0, startOffset: 0, blockStartOff: 0 };
    const last = curSlices[curSlices.length - 1] || first;
    pages.push({
      pageIndex: pages.length,
      slices: curSlices,
      startAnchor: {
        block: first.block,
        offset: first.startOffset,
        off: (first.blockStartOff || 0) + first.startOffset,
      },
      endAnchor: {
        block: last.block,
        offset: last.endOffset,
        off: (last.blockStartOff || 0) + last.endOffset,
      },
    });
    curSlices = [];
    usedH = 0;
  };

  for (const b of blocks || []) {
    const fontPx = baseFont * (b.fontScale || 1);
    const lineH = fontPx * lineHeight;
    const topGap = usedH > 0 ? fontPx * (b.marginTopEm || 0) : 0;
    const bottomGap = fontPx * (b.marginBottomEm || 0);

    if (b.isImage && !b.text) {
      const scale = b.imgW > 0 ? Math.min(1, colW / b.imgW) : 1;
      const drawH = Math.min(colH, Math.max(lineH, (b.imgH || lineH * 4) * scale));
      if (usedH > 0 && usedH + topGap + drawH > colH) flushPage();
      curSlices.push({
        block: b.block,
        blockStartOff: b.blockStartOff || 0,
        startOffset: 0,
        endOffset: 0,
        text: '',
      });
      usedH += drawH + bottomGap;
      continue;
    }

    const lines = wrapTextLines(b.text || '', colW, fontPx, measureText);
    if (!lines.length) continue;

    let i = 0;
    while (i < lines.length) {
      const top = i === 0 ? topGap : 0;
      if (usedH > 0 && usedH + top + lineH > colH) {
        flushPage();
      }
      const availableLines = Math.max(1, Math.floor((colH - usedH - (usedH > 0 ? top : 0)) / lineH));
      const take = Math.min(availableLines, lines.length - i);
      const sliceStart = lines[i].startOffset;
      const sliceEnd = lines[i + take - 1].endOffset;
      const sliceText = (b.text || '').slice(sliceStart, sliceEnd);
      curSlices.push({
        block: b.block,
        blockStartOff: b.blockStartOff || 0,
        startOffset: sliceStart,
        endOffset: sliceEnd,
        text: sliceText,
      });
      usedH += (usedH > 0 ? top : 0) + take * lineH;
      i += take;
      if (i < lines.length) {
        flushPage();
      }
    }
    usedH += bottomGap;
  }

  if (curSlices.length || pages.length === 0) {
    flushPage();
  }

  const pageCount = pages.length;
  const spreadCount = Math.max(1, Math.ceil(pageCount / cols));
  return { pages, pageCount, spreadCount };
}

/**
 * Find the pageIndex and spreadIndex containing the given anchor.
 */
export function findPageForAnchor(pages, anchor, cols = 1) {
  if (!pages || !pages.length) return { pageIndex: 0, spreadIndex: 0 };
  const c = cols === 2 ? 2 : 1;
  let pageIndex = 0;

  if (anchor && Number.isFinite(anchor.block) && anchor.block >= 0) {
    const targetOff = Number.isFinite(anchor.offset) ? anchor.offset : 0;
    const match = pages.findIndex((p) =>
      p.slices.some((s) =>
        s.block === anchor.block && targetOff >= s.startOffset && targetOff <= Math.max(s.startOffset, s.endOffset),
      ),
    );
    if (match >= 0) {
      pageIndex = match;
    } else {
      // Closest slice in the same or earlier block
      for (let i = pages.length - 1; i >= 0; i--) {
        const s = pages[i].slices[0];
        if (!s) continue;
        if (s.block < anchor.block || (s.block === anchor.block && s.startOffset <= targetOff)) {
          pageIndex = i;
          break;
        }
      }
    }
  } else if (anchor && Number.isFinite(anchor.off)) {
    const off = anchor.off;
    for (let i = pages.length - 1; i >= 0; i--) {
      if (pages[i].startAnchor.off <= off) {
        pageIndex = i;
        break;
      }
    }
  }

  return {
    pageIndex,
    spreadIndex: Math.floor(pageIndex / c),
  };
}

export function pageText(page) {
  if (!page || !page.slices) return '';
  return page.slices.map((s) => s.text).join('');
}

/**
 * Fixed-layout EPUB / PDF model: zooming scales uniformly and never changes pageCount.
 */
export function paginateFixedDocument(pages, zoom) {
  const scale = sanitizeZoom(zoom);
  const count = Array.isArray(pages) ? pages.length : Math.max(1, Number(pages) || 1);
  return {
    scale,
    pageCount: count,
  };
}

/**
 * Coordinates debounced resize scheduling and off-thread async pagination with stale-job protection.
 * Keeps `activeLayout` visible until the newest async job completes, then atomically swaps.
 */
export class PaginationSession {
  constructor(options = {}) {
    this.runPagination = options.runPagination
      || (async ({ blocks, spec, anchor }) => {
        const res = paginateBlocks(blocks, spec);
        const anchorLocation = findPageForAnchor(res.pages, anchor, spec?.cols);
        return { ...res, anchorLocation };
      });
    this._scheduleTimeout = options.scheduleTimeout || ((fn, ms) => setTimeout(fn, ms));
    this._cancelTimeout = options.cancelTimeout || ((id) => clearTimeout(id));
    this.debounceMs = Number.isFinite(options.debounceMs) ? options.debounceMs : RESIZE_DEBOUNCE_MS;

    this.activeLayout = null;
    this.pendingJobId = 0;
    this._latestJobId = 0;
    this._resizeTimerId = 0;
  }

  setInitialLayout(layout) {
    this.activeLayout = layout;
    this.pendingJobId = 0;
  }

  /**
   * Request off-thread pagination. Keeps activeLayout untouched while pending;
   * only the latest job swaps activeLayout when it resolves.
   */
  async request(payload) {
    const jobId = ++this._latestJobId;
    this.pendingJobId = jobId;
    const result = await this.runPagination({ ...payload, jobId });
    if (jobId !== this._latestJobId) {
      return { stale: true, jobId, layout: this.activeLayout };
    }
    this.pendingJobId = 0;
    this.activeLayout = result;
    return { stale: false, jobId, layout: result };
  }

  /**
   * Debounce pane resizes (default 300 ms). Previous pending resize timers are cancelled.
   */
  scheduleResize(getPayload, onComplete) {
    if (this._resizeTimerId) {
      this._cancelTimeout(this._resizeTimerId);
      this._resizeTimerId = 0;
    }
    this._resizeTimerId = this._scheduleTimeout(async () => {
      this._resizeTimerId = 0;
      const payload = typeof getPayload === 'function' ? getPayload() : getPayload;
      if (!payload) return;
      const outcome = await this.request(payload);
      if (!outcome.stale && typeof onComplete === 'function') {
        onComplete(outcome.layout);
      }
    }, this.debounceMs);
  }

  cancelPendingResize() {
    if (this._resizeTimerId) {
      this._cancelTimeout(this._resizeTimerId);
      this._resizeTimerId = 0;
    }
  }

  destroy() {
    this.cancelPendingResize();
    this._latestJobId++;
    this.pendingJobId = 0;
  }
}
